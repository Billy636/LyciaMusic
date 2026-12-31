use super::{RenameApplyResult, RenameFailure, RenameOperation, RenamedPath};
use crate::duplicates::reject_adjacent_cue_reference;
use crate::music::files::{
    lock_local_metadata, move_file_without_replacing, require_regular_move_file,
    sync_moved_song_paths, SIDECAR_LYRIC_EXTENSIONS,
};
use crate::music::utils::{is_supported_library_extension, normalize_path};
use rusqlite::{Connection, TransactionBehavior};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use uuid::Uuid;

pub(super) struct RenameBatch {
    pub operations: Vec<RenameOperation>,
    pub db: Option<Arc<Mutex<Connection>>>,
    pub undo_token: Option<String>,
    pub expected: Option<Arc<HashMap<PathBuf, Stamp>>>,
}

impl From<Vec<RenameOperation>> for RenameBatch {
    fn from(operations: Vec<RenameOperation>) -> Self {
        Self {
            operations,
            db: None,
            undo_token: None,
            expected: None,
        }
    }
}

// Keep the actual paths and the post-rename file identity in the backend. An
// undo request only supplies a token and cannot change the operation's scope.
struct UndoRecord {
    token: String,
    files: Vec<Change>,
    song_count: usize,
}

static LAST_RENAME: Mutex<Option<UndoRecord>> = Mutex::new(None);

#[derive(PartialEq, Eq)]
pub(super) struct Stamp {
    size: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    #[cfg(unix)]
    inode: u64,
}

impl Stamp {
    pub(super) fn from_metadata(info: &fs::Metadata) -> Result<Self, String> {
        Ok(Self {
            size: info.len(),
            modified: info.modified().map_err(|e| e.to_string())?,
            created: info.created().ok(),
            #[cfg(unix)]
            inode: std::os::unix::fs::MetadataExt::ino(info),
        })
    }
}

fn stamp(path: &Path) -> Result<Stamp, String> {
    require_regular_move_file(path)?;
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    Stamp::from_metadata(&info)
}

struct Change {
    source: PathBuf,
    destination: PathBuf,
    temporary: PathBuf,
    stamp: Stamp,
}

impl Change {
    fn new(source: PathBuf, destination: PathBuf) -> Result<Self, String> {
        let stamp = stamp(&source)?;
        let temporary = source.with_file_name(format!(".lycia-{}.tmp", Uuid::new_v4()));
        Ok(Self {
            source,
            destination,
            temporary,
            stamp,
        })
    }
}

fn key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

fn extension(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

pub(super) fn validate_name(source: &Path, name: &str) -> Result<(), String> {
    let target = Path::new(name);
    let reserved = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if name.is_empty()
        || name.trim() != name
        || name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        || name.encode_utf16().count() > 255
        || matches!(reserved.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (reserved.len() == 4
            && (reserved.starts_with("COM") || reserved.starts_with("LPT"))
            && reserved.as_bytes()[3].is_ascii_digit())
        || target.file_stem().is_none_or(|s| s.is_empty())
        || extension(source) != extension(target)
    {
        return Err(format!(
            "目标文件名无效，请保留原扩展名并避开保留字及非法字符：{name}"
        ));
    }
    Ok(())
}

fn plan_songs(
    operations: Vec<RenameOperation>,
    expected: Option<&HashMap<PathBuf, Stamp>>,
    failures: &mut Vec<RenameFailure>,
) -> Vec<Change> {
    let mut songs = Vec::new();
    let mut sources = HashSet::new();
    let mut destinations = HashSet::new();
    for op in operations {
        let prepare = || -> Result<Change, String> {
            let path = Path::new(&op.original_path);
            validate_name(path, &op.new_name)?;
            // Windows 规范化可能添加长路径前缀，快照以预览时的原始路径为键。
            let expected_stamp = match expected {
                Some(stamps) => Some(stamps.get(path).ok_or("缺少源文件预览信息，请重新扫描")?),
                None => None,
            };
            if !path.is_file() {
                return Err("源文件不存在或已被移动，请重新扫描".into());
            }
            require_regular_move_file(path)?;
            let source = fs::canonicalize(path).map_err(|e| e.to_string())?;
            let destination = source.with_file_name(&op.new_name);
            if source == destination || sources.contains(&key(&source)) {
                return Err("源文件重复或名称未变化".into());
            }
            if destinations.contains(&key(&destination)) {
                return Err("批内重名，请更改目标文件名".into());
            }
            let change = Change::new(source, destination)?;
            if expected_stamp.is_some_and(|previous| previous != &change.stamp) {
                return Err("源文件在预览后已更改，请重新扫描".into());
            }
            Ok(change)
        };
        match prepare() {
            Ok(song) => {
                sources.insert(key(&song.source));
                destinations.insert(key(&song.destination));
                songs.push((song, op));
            }
            Err(error) => failures.push(RenameFailure {
                original_path: op.original_path,
                new_name: op.new_name,
                error,
            }),
        }
    }

    // Revalidate the selected subset, including chains whose last move was
    // deselected or failed preflight. Never rely on the preview's free names.
    let mut blocked = HashSet::new();
    let mut predecessors = HashMap::new();
    for (song, _) in &songs {
        let destination = key(&song.destination);
        if sources.contains(&destination) {
            predecessors.insert(destination, key(&song.source));
        } else if song.destination.try_exists().unwrap_or(true) {
            blocked.insert(key(&song.source));
        }
    }
    for mut path in blocked.clone() {
        while let Some(previous) = predecessors.remove(&path) {
            blocked.insert(previous.clone());
            path = previous;
        }
    }
    songs
        .into_iter()
        .filter_map(|(song, op)| {
            if !blocked.contains(&key(&song.source)) {
                return Some(song);
            }
            failures.push(RenameFailure {
                original_path: op.original_path,
                new_name: op.new_name,
                error: "目标文件名已被占用，或依赖的文件未改名".into(),
            });
            None
        })
        .collect()
}

fn stem(path: &Path) -> String {
    key(&path.with_extension(""))
}

// Every audio file sharing lyrics must keep sharing those lyrics after the
// rename. Do not split one sidecar between two stems or attach it to unrelated
// audio already in the destination directory.
fn plan_sidecars(songs: &[Change], undo: Option<&UndoRecord>) -> Result<Vec<Change>, String> {
    let mut directories = HashSet::new();
    let mut renames = HashMap::new();
    let mut affected = HashSet::new();
    for song in songs {
        if !is_supported_library_extension(&extension(&song.source)) {
            continue;
        }
        directories.insert(song.source.parent().ok_or("源文件没有父目录")?);
        renames.insert(key(&song.source), &song.destination);
        affected.insert(stem(&song.source));
        affected.insert(stem(&song.destination));
    }
    let mut cue_dirs = HashSet::new();
    let mut audio = HashMap::<String, Vec<PathBuf>>::new();
    let mut lyrics = Vec::new();
    for dir in directories {
        for entry in fs::read_dir(dir).map_err(|e| format!("检查配套歌词失败：{e}"))? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
                continue;
            }
            let ext = extension(&path);
            if ext == "cue" {
                cue_dirs.insert(dir);
            } else if affected.contains(&stem(&path)) {
                if is_supported_library_extension(&ext) {
                    audio.entry(stem(&path)).or_default().push(path);
                } else if SIDECAR_LYRIC_EXTENSIONS.contains(&ext.as_str()) {
                    lyrics.push(path);
                }
            }
        }
    }
    for song in songs {
        if song
            .source
            .parent()
            .is_some_and(|dir| cue_dirs.contains(dir))
        {
            reject_adjacent_cue_reference(&song.source)?;
        }
    }
    let destination = |path: &PathBuf| {
        renames
            .get(&key(path))
            .copied()
            .cloned()
            .unwrap_or_else(|| path.clone())
    };
    let mut owners = HashMap::<String, HashSet<String>>::new();
    for (old_stem, paths) in &audio {
        for path in paths {
            owners
                .entry(stem(&destination(path)))
                .or_default()
                .insert(old_stem.clone());
        }
    }
    // A.mp3 may originally have had a.lrc. Restore the lyric's own spelling
    // on undo, while still requiring the same owners and matching stem.
    let restore_names: HashMap<_, _> = undo
        .into_iter()
        .flat_map(|record| &record.files[record.song_count..])
        .map(|file| (&file.destination, &file.source))
        .collect();
    let mut changes = Vec::new();
    for file in lyrics {
        let old_stem = stem(&file);
        let Some(paths) = audio.get(&old_stem) else {
            return Err(format!(
                "目标位置已有同名歌词，请检查后再改名：{}",
                file.display()
            ));
        };
        let first = destination(&paths[0]);
        let new_stem = stem(&first);
        if paths
            .iter()
            .any(|path| stem(&destination(path)) != new_stem)
            || owners[&new_stem].len() != 1
        {
            return Err(format!(
                "同名歌词由多个版本共享，请统一命名后再操作：{}",
                file.display()
            ));
        }
        let mut target = first.with_extension(file.extension().ok_or("歌词文件缺少扩展名")?);
        if undo.is_some() {
            let original = restore_names.get(&file).copied().unwrap_or(&file);
            if key(original) == key(&target) {
                target = original.clone();
            }
        }
        if target != file {
            changes.push(Change::new(file, target)?);
        }
    }
    Ok(changes)
}

// Stage every source in its own directory before claiming any final name. SQL
// paths use the same two phases, keeping song IDs even when names are swapped.
fn execute(
    files: &mut [Change],
    song_count: usize,
    db: Option<&Arc<Mutex<Connection>>>,
) -> Result<Vec<RenamedPath>, String> {
    let mut paths = Vec::with_capacity(song_count);
    let mut first = Vec::with_capacity(song_count);
    let mut second = Vec::with_capacity(song_count);
    for song in &files[..song_count] {
        let old_path = normalize_path(&song.source.to_string_lossy());
        let parent = Path::new(&old_path).parent().ok_or("源文件没有父目录")?;
        let new_path = parent
            .join(song.destination.file_name().ok_or("目标名称无效")?)
            .to_string_lossy()
            .into_owned();
        let temporary = parent
            .join(song.temporary.file_name().ok_or("临时名称无效")?)
            .to_string_lossy()
            .into_owned();
        first.push((old_path.clone(), temporary.clone()));
        second.push((temporary, new_path.clone()));
        paths.push(RenamedPath { old_path, new_path });
    }

    let mut connection = db
        .map(|conn| conn.lock().map_err(|e| e.to_string()))
        .transpose()?;
    let tx = connection
        .as_mut()
        .map(|conn| conn.transaction_with_behavior(TransactionBehavior::Immediate))
        .transpose()
        .map_err(|e| e.to_string())?;
    if let Some(tx) = &tx {
        let mut cue = tx
            .prepare("SELECT path, cue_source_path FROM songs WHERE cue_source_path IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let sources: HashSet<_> = paths.iter().map(|p| p.old_path.to_lowercase()).collect();
        let mut rows = cue.query([]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            for i in 0..=1 {
                let path: String = row.get(i).map_err(|e| e.to_string())?;
                if sources.contains(&path.to_lowercase()) {
                    return Err(format!("音频被 CUE 分轨引用，不可单独改名：{path}"));
                }
            }
        }
        sync_moved_song_paths(tx, &first)?;
        sync_moved_song_paths(tx, &second)?;
    }

    let mut completed = Vec::with_capacity(files.len() * 2);
    let apply = || -> Result<(), String> {
        for stage in [true, false] {
            for file in files.iter_mut() {
                let (from, to) = if stage {
                    (&file.source, &file.temporary)
                } else {
                    (&file.temporary, &file.destination)
                };
                if stamp(from)? != file.stamp {
                    return Err(format!("文件已变化，请重新扫描：{}", from.display()));
                }
                move_file_without_replacing(from, to)
                    .map_err(|e| format!("无法将 {} 改为 {}：{e}", from.display(), to.display()))?;
                completed.push((from.clone(), to.clone()));
                if !stage {
                    file.stamp = stamp(to)?;
                }
            }
        }
        if let Some(tx) = tx {
            tx.commit()
                .map_err(|e| format!("保存歌曲关联路径失败：{e}"))?;
        }
        Ok(())
    };
    if let Err(error) = apply() {
        let mut issues = Vec::new();
        for (original, current) in completed.into_iter().rev() {
            if let Err(reason) = move_file_without_replacing(&current, &original) {
                issues.push(format!(
                    "{} → {}（{reason}）",
                    current.display(),
                    original.display()
                ));
            }
        }
        if !issues.is_empty() {
            return Err(format!(
                "{error}。部分文件未能恢复，请检查：{}",
                issues.join("；")
            ));
        }
        return Err(format!("{error}。已回滚本批操作。"));
    }
    Ok(paths)
}

pub(super) fn apply_rename(batch: impl Into<RenameBatch>) -> Result<RenameApplyResult, String> {
    let RenameBatch {
        mut operations,
        db,
        undo_token,
        expected,
    } = batch.into();
    let _writes = lock_local_metadata()?;
    let mut last = LAST_RENAME.lock().map_err(|e| e.to_string())?;
    let undo = if let Some(token) = &undo_token {
        let record = last
            .as_ref()
            .filter(|record| record.token == *token)
            .ok_or("撤销记录已失效，请重新扫描")?;
        for file in &record.files[..record.song_count] {
            operations.push(RenameOperation {
                original_path: file.destination.to_string_lossy().into_owned(),
                new_name: file
                    .source
                    .file_name()
                    .ok_or("原文件名无效")?
                    .to_string_lossy()
                    .into_owned(),
            });
        }
        Some(record)
    } else {
        None
    };

    let mut result = RenameApplyResult::default();
    let mut files = plan_songs(operations, expected.as_deref(), &mut result.failures);
    let song_count = files.len();
    if undo.is_some() && !result.failures.is_empty() {
        return Err(format!(
            "原名被占用或文件已变化，未撤销：{}",
            result.failures[0].original_path
        ));
    }
    if song_count == 0 {
        return Ok(result);
    }
    let lyrics = plan_sidecars(&files, undo)?;
    result.sidecar_count = lyrics.len();
    files.extend(lyrics);
    if let Some(record) = undo {
        let expected: HashMap<_, _> = record
            .files
            .iter()
            .map(|file| (&file.destination, (&file.source, &file.stamp)))
            .collect();
        if files.len() != expected.len()
            || files
                .iter()
                .any(|file| expected.get(&file.source) != Some(&(&file.destination, &file.stamp)))
        {
            return Err("歌曲或配套歌词已变化，未撤销本批操作。请重新扫描并核对文件。".into());
        }
    }
    result.moved_paths = execute(&mut files, song_count, db.as_ref())?;
    result.success_count = song_count as u32;
    if undo_token.is_some() {
        *last = None;
    } else {
        let token = Uuid::new_v4().to_string();
        result.undo_token = Some(token.clone());
        *last = Some(UndoRecord {
            token,
            files,
            song_count,
        });
    }
    Ok(result)
}
