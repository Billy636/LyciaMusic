use super::super::types::FolderNode;
use super::super::utils::{descendant_like_patterns, is_dot_prefixed_path, normalize_path};
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

fn subdirectories(path: &Path) -> std::io::Result<impl Iterator<Item = PathBuf>> {
    Ok(fs::read_dir(path)?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| !is_dot_prefixed_path(path) && path.is_dir()))
}

fn sorted_directories(dirs: impl Iterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut paths: Vec<_> = dirs.collect();
    paths.sort_by_cached_key(|path| {
        path.file_name()
            .unwrap_or_else(|| path.as_os_str())
            .to_string_lossy()
            .into_owned()
    });
    paths
}

fn enumerate_folder(path: PathBuf, depth: u32, max_depth: u32) -> Option<FolderNode> {
    if depth > max_depth {
        return None;
    }
    let normalized = normalize_path(&path.to_string_lossy());
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| normalized.clone());
    let (child_count, children) = match subdirectories(&path) {
        Ok(dirs) if depth < max_depth => {
            let dirs = sorted_directories(dirs);
            let count = dirs.len();
            let children = dirs
                .into_iter()
                .filter_map(|child| enumerate_folder(child, depth + 1, max_depth))
                .collect();
            (count, children)
        }
        Ok(dirs) => (dirs.count(), Vec::new()),
        // Keep offline roots, including their cached song counts and covers.
        Err(_) if depth == 0 => (0, Vec::new()),
        Err(_) => return None,
    };
    Some(FolderNode {
        name,
        path: normalized,
        children,
        child_count,
        children_loaded: depth < max_depth || child_count == 0,
        song_count: 0,
        cover_song_path: None,
        is_expanded: false,
    })
}

// Borrow only the fields we populate so descendants can be updated in the same pass.
struct FolderTarget<'a> {
    path: &'a str,
    count: &'a mut usize,
    first: &'a mut Option<String>,
}

fn collect_targets<'a>(nodes: &'a mut [FolderNode], targets: &mut Vec<FolderTarget<'a>>) {
    for node in nodes {
        targets.push(FolderTarget {
            path: &node.path,
            count: &mut node.song_count,
            first: &mut node.cover_song_path,
        });
        collect_targets(&mut node.children, targets);
    }
}

fn load_small_tree(conn: &Connection, targets: &mut [FolderTarget<'_>]) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(
        "SELECT COUNT(*), MIN(path) FROM songs
         WHERE path = ?1 OR path LIKE ?2 ESCAPE '^' OR path LIKE ?3 ESCAPE '^'",
    )?;
    for target in targets {
        let (forward, backward) = descendant_like_patterns(target.path);
        (*target.count, *target.first) = stmt
            .query_row(params![target.path, forward, backward], |row| {
                Ok((row.get::<_, i64>(0)? as usize, row.get(1)?))
            })?;
    }
    Ok(())
}

fn index_folders(targets: &[FolderTarget<'_>]) -> HashMap<String, Vec<usize>> {
    let mut index: HashMap<String, Vec<usize>> = HashMap::new();
    for (id, target) in targets.iter().enumerate() {
        // Match SQLite's exact path = ? and ASCII-insensitive descendant LIKE.
        // Keep existing separators literal, including a drive root's final separator.
        let folded = target.path.to_ascii_lowercase();
        if folded.ends_with(['/', '\\']) {
            index.entry(folded).or_default().push(id);
        } else {
            index.entry(target.path.to_owned()).or_default().push(id);
            index.entry(format!("{folded}/")).or_default().push(id);
            index.entry(format!("{folded}\\")).or_default().push(id);
        }
    }
    index
}

fn load_wide_tree(
    conn: &Connection,
    targets: &mut [FolderTarget<'_>],
    index: &HashMap<String, Vec<usize>>,
) -> Result<(), String> {
    // Stream the ordered path index once, without materializing all library paths.
    let mut stmt = conn
        .prepare("SELECT path FROM songs ORDER BY path ASC")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut folded = String::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let path = row
            .get_ref(0)
            .map_err(|e| e.to_string())?
            .as_str()
            .map_err(|e| e.to_string())?;
        folded.clear();
        folded.push_str(path);
        folded.make_ascii_lowercase();
        let prefixes = folded
            .match_indices(['/', '\\'])
            .map(|(i, _)| &folded[..=i]);
        let exact = (!path.ends_with(['/', '\\'])).then_some(path);
        for key in prefixes.chain(exact) {
            if let Some(ids) = index.get(key) {
                for &id in ids {
                    let target = &mut targets[id];
                    *target.count += 1;
                    target.first.get_or_insert_with(|| path.to_owned());
                }
            }
        }
    }
    Ok(())
}

fn load_tree(
    db: &Mutex<Connection>,
    roots: Vec<PathBuf>,
    max_depth: u32,
) -> Result<Vec<FolderNode>, String> {
    let mut tree: Vec<_> = roots
        .into_iter()
        .filter_map(|path| enumerate_folder(path, 0, max_depth))
        .collect();
    let mut targets = Vec::new();
    collect_targets(&mut tree, &mut targets);
    if !targets.is_empty() {
        // Small requests stay in SQLite. Do all filesystem work and build any
        // prefix index before taking the shared database lock.
        let index = (targets.len() > 4).then(|| index_folders(&targets));
        let conn = db.lock().map_err(|e| e.to_string())?;
        match &index {
            Some(index) => load_wide_tree(&conn, &mut targets, index)?,
            None => load_small_tree(&conn, &mut targets).map_err(|e| e.to_string())?,
        }
    }
    Ok(tree)
}

pub(crate) fn load_folder_hierarchy(
    db: &Mutex<Connection>,
    roots_sql: &str,
) -> Result<Vec<FolderNode>, String> {
    let roots = {
        let conn = db.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(roots_sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.filter_map(Result::ok).map(PathBuf::from).collect()
    };
    load_tree(db, roots, 1)
}

pub(crate) fn load_folder_children(
    db: &Mutex<Connection>,
    folder: &str,
) -> Result<Vec<FolderNode>, String> {
    let path = normalize_path(folder);
    let Ok(dirs) = subdirectories(Path::new(&path)) else {
        return Ok(Vec::new());
    };
    load_tree(db, sorted_directories(dirs), 0)
}

#[cfg(test)]
pub(super) fn scan_folder_recursive(
    path: PathBuf,
    depth: u32,
    max_depth: u32,
    conn: &Connection,
) -> Option<FolderNode> {
    let mut node = enumerate_folder(path, depth, max_depth)?;
    let mut targets = Vec::new();
    collect_targets(std::slice::from_mut(&mut node), &mut targets);
    load_small_tree(conn, &mut targets).ok()?;
    Some(node)
}
