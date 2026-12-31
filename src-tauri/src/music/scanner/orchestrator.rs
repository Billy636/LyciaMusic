use super::super::types::{GeneratedFolder, Song};
use super::super::utils::{descendant_like_patterns, describe_scan_io_error, normalize_path};
use super::diff::{collect_scan_diff_with_rules, load_db_snapshot_for_folder, DbSongSnapshot};
#[cfg(test)]
pub(super) use super::folders::scan_folder_recursive;
use super::parser::{album_group_key, enrich_album_groups, parse_audio_files_internal};
use super::progress::ScanProgressReporter;
use super::repository::{
    apply_artist_credit_edit, apply_scan_changes, load_cue_stamps, save_cue_stamps,
};
use super::{normalize_artist_names, ScanOptions, LOCAL_METADATA_WRITE_LOCK};
use crate::database::DbState;
use crate::music::scan_settings::load_local_rules;
use rusqlite::{params, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};

struct ScanDirectoryOutcome {
    songs: Option<Vec<Song>>,
    paths: Option<Vec<String>>,
    song_count: usize,
}

#[derive(Clone, Copy, PartialEq)]
enum ScanResultMode {
    Songs,
    Paths,
    Summary,
}

pub fn scan_single_directory_internal(
    folder_path: String,
    db_conn: Arc<Mutex<rusqlite::Connection>>,
    app: Option<AppHandle>,
    folder_index: usize,
    folder_total: usize,
    options: ScanOptions,
) -> Result<Vec<Song>, String> {
    scan_single_directory_with_mode(
        folder_path,
        db_conn,
        app,
        folder_index,
        folder_total,
        options,
        ScanResultMode::Songs,
    )
    .map(|outcome| outcome.songs.unwrap_or_default())
}

pub(crate) fn scan_single_directory_summary_internal(
    folder_path: String,
    db_conn: Arc<Mutex<rusqlite::Connection>>,
    app: Option<AppHandle>,
    folder_index: usize,
    folder_total: usize,
    options: ScanOptions,
) -> Result<usize, String> {
    scan_single_directory_with_mode(
        folder_path,
        db_conn,
        app,
        folder_index,
        folder_total,
        options,
        ScanResultMode::Summary,
    )
    .map(|outcome| outcome.song_count)
}

fn scan_single_directory_with_mode(
    folder_path: String,
    db_conn: Arc<Mutex<rusqlite::Connection>>,
    app: Option<AppHandle>,
    folder_index: usize,
    folder_total: usize,
    options: ScanOptions,
    result_mode: ScanResultMode,
) -> Result<ScanDirectoryOutcome, String> {
    let _metadata_write = LOCAL_METADATA_WRITE_LOCK
        .lock()
        .map_err(|error| error.to_string())?;
    #[cfg(debug_assertions)]
    let start_time = std::time::Instant::now();

    let normalized_folder = normalize_path(&folder_path);
    let reporter = app.as_ref().map(|app| {
        ScanProgressReporter::new(
            app.clone(),
            normalized_folder.clone(),
            folder_index,
            folder_total,
        )
    });

    let retain_existing = |message: String| -> Result<ScanDirectoryOutcome, String> {
        let message = format!("{message}；本次扫描未完成，保留已有记录，请恢复访问后重新扫描");
        eprintln!("[扫描] {message}");
        if let Some(reporter) = reporter.as_ref() {
            reporter.emit_error(message.clone());
        }
        // Interactive scans must report failure to the caller as well as to
        // progress listeners. The database is untouched in either case.
        if reporter.is_some() || options.force_metadata_refresh {
            return Err(message);
        }
        let conn = db_conn.lock().map_err(|error| error.to_string())?;
        let snapshot = load_db_snapshot_for_folder(&conn, &normalized_folder)?;
        let song_count = snapshot.len();
        let paths =
            (result_mode == ScanResultMode::Paths).then(|| snapshot.keys().cloned().collect());
        let songs = (result_mode == ScanResultMode::Songs)
            .then(|| snapshot.into_values().map(|entry| entry.song).collect());
        Ok(ScanDirectoryOutcome {
            songs,
            paths,
            song_count,
        })
    };

    // Check before traversing, and once more before writing. No failure should
    // turn a temporarily unavailable share (or child directory) into deletions.
    if let Err(error) = fs::read_dir(&normalized_folder) {
        return retain_existing(describe_scan_io_error(
            Path::new(&normalized_folder),
            "访问文件夹",
            &error,
        ));
    }

    let (db_snapshot, rules, cue_stamps) = {
        let conn = db_conn.lock().map_err(|error| error.to_string())?;
        let snapshot = load_db_snapshot_for_folder(&conn, &normalized_folder)?;
        let rules = load_local_rules(&conn, &normalized_folder)?;
        let stamps = if rules.settings.read_cue
            && snapshot
                .values()
                .any(|item| item.song.cue_source_path.is_some())
        {
            load_cue_stamps(&conn, &normalized_folder)?
        } else {
            HashMap::new()
        };
        (snapshot, rules, stamps)
    };

    let mut scan_diff = match collect_scan_diff_with_rules(
        &normalized_folder,
        db_snapshot,
        reporter.as_ref(),
        options,
        &rules,
        &cue_stamps,
    ) {
        Ok(diff) => diff,
        Err(error) => return retain_existing(error),
    };
    let song_count = scan_diff.songs.len();
    if let Some(reporter) = reporter.as_ref() {
        reporter.set_excluded_paths(&scan_diff.excluded_paths);
    }
    let paths = (result_mode == ScanResultMode::Paths).then(|| {
        scan_diff
            .songs
            .iter()
            .map(|song| song.path.clone())
            .collect()
    });
    if result_mode != ScanResultMode::Songs {
        scan_diff.songs = Vec::new();
    }

    if let Err(error) = fs::read_dir(&normalized_folder) {
        return retain_existing(describe_scan_io_error(
            Path::new(&normalized_folder),
            "扫描结束时访问文件夹",
            &error,
        ));
    }

    let covers_dir = app
        .as_ref()
        .map(|a| crate::music::covers::get_cover_cache_dir(a));

    if options.force_metadata_refresh {
        if let Some(app) = app.as_ref() {
            let mut refreshed_sources = HashSet::new();
            for song in scan_diff.to_add.iter().chain(scan_diff.to_update.iter()) {
                let source_path = song.cue_source_path.as_deref().unwrap_or(&song.path);
                if refreshed_sources.insert(source_path) {
                    if let Err(error) = crate::music::covers::invalidate_song_cover_cache(
                        Path::new(source_path),
                        app,
                    ) {
                        return retain_existing(error);
                    }
                }
            }
        }
    }

    // 按歌曲规范化路径进行稳定排序，保证入库及头像更新时序的唯一性
    scan_diff.to_add.sort_by(|a, b| a.path.cmp(&b.path));
    scan_diff.to_update.sort_by(|a, b| a.path.cmp(&b.path));

    // 缓存写盘并在结束后无条件释放字节内存
    for song in scan_diff
        .to_add
        .iter_mut()
        .chain(scan_diff.to_update.iter_mut())
    {
        if let Some(ref bytes) = song.artist_avatar_bytes {
            if let Some(ref dir) = covers_dir {
                if super::get_song_single_valid_artist(song).is_some() {
                    song.artist_avatar_path =
                        crate::music::covers::save_artist_avatar_auto(bytes, dir);
                }
            }
        }
        let _ = song.artist_avatar_bytes.take();
    }

    {
        let mut conn = db_conn.lock().map_err(|error| error.to_string())?;
        apply_scan_changes(
            &mut conn,
            &scan_diff.to_add,
            &scan_diff.to_update,
            &scan_diff.to_delete,
            reporter.as_ref(),
        )?;
        save_cue_stamps(&mut conn, &scan_diff.cue_stamps)?;
    }

    if !scan_diff.to_add.is_empty()
        || !scan_diff.to_update.is_empty()
        || !scan_diff.to_delete.is_empty()
    {
        println!(
            "[刷新] 新增: {} 首, 更新: {} 首, 删除: {} 首",
            scan_diff.to_add.len(),
            scan_diff.to_update.len(),
            scan_diff.to_delete.len()
        );
    }

    if let Some(reporter) = reporter.as_ref() {
        reporter.emit_complete(song_count, &scan_diff.warnings);
    }
    for warning in &scan_diff.warnings {
        eprintln!("[扫描警告] {warning}");
    }

    #[cfg(debug_assertions)]
    {
        let duration = start_time.elapsed();
        println!(
            "[Profiling] scan_single_directory_internal took {:?} (to_add: {}, to_update: {}, to_delete: {})",
            duration,
            scan_diff.to_add.len(),
            scan_diff.to_update.len(),
            scan_diff.to_delete.len()
        );
    }

    Ok(ScanDirectoryOutcome {
        songs: if result_mode == ScanResultMode::Songs {
            Some(scan_diff.songs)
        } else {
            None
        },
        paths,
        song_count,
    })
}

#[tauri::command]
pub async fn set_song_artist_credits(
    path: String,
    names: Option<Vec<String>>,
    db_state: State<'_, DbState>,
) -> Result<Vec<Song>, String> {
    let db_conn = db_state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if crate::remote::cache::is_remote_uri(&path) {
            return Err("仅支持调整本地曲库中的歌曲".to_string());
        }
        let path = normalize_path(&path);
        let folder = Path::new(&path)
            .parent()
            .and_then(Path::to_str)
            .filter(|folder| !folder.is_empty())
            .ok_or("歌曲位置无效")?;
        let names = names.map(|names| normalize_artist_names(names.iter().map(String::as_str)));
        if names.as_ref().is_some_and(Vec::is_empty) {
            return Err("请至少填写一个歌手名".to_string());
        }

        let _metadata_write = LOCAL_METADATA_WRITE_LOCK
            .lock()
            .map_err(|error| error.to_string())?;
        let mut conn = db_conn.lock().map_err(|error| error.to_string())?;
        let mut snapshot = load_db_snapshot_for_folder(&conn, folder)?;
        let mut edited = snapshot
            .remove(&path)
            .ok_or("请先将歌曲加入本地音乐库")?
            .song;
        let rules = load_local_rules(&conn, folder)?;
        edited.artist_credit_override = names;
        edited.artist_names = rules.settings.artist_rules.compile()?.resolve(&edited);
        save_edited_album_groups(&mut conn, snapshot, edited, None)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn persist_local_song_edit(
    conn: &mut rusqlite::Connection,
    song: &mut Song,
) -> Result<Vec<Song>, String> {
    let folder = Path::new(&song.path)
        .parent()
        .and_then(Path::to_str)
        .filter(|folder| !folder.is_empty())
        .ok_or("歌曲位置无效")?;
    let rules = load_local_rules(conn, folder)?;
    let splitter = rules.settings.artist_rules.compile()?;
    if song.id.is_none() {
        song.artist_names = splitter.resolve(song);
        enrich_album_groups(std::slice::from_mut(song));
        return Ok(Vec::new());
    }
    let mut snapshot = load_db_snapshot_for_folder(conn, folder)?;
    let previous = snapshot
        .remove(&song.path)
        .filter(|record| record.song.id == song.id)
        .ok_or("歌曲位置已变化，请重新打开歌曲信息")?
        .song;
    if song.artist == previous.artist {
        song.artist_credit_override
            .clone_from(&previous.artist_credit_override);
    }
    song.artist_names = splitter.resolve(song);
    let mut updates = save_edited_album_groups(conn, snapshot, song.clone(), Some(&previous))?;
    if let Some(index) = updates.iter().position(|edited| edited.path == song.path) {
        *song = updates.swap_remove(index);
    }
    Ok(updates)
}

fn save_edited_album_groups(
    conn: &mut rusqlite::Connection,
    snapshot: HashMap<String, DbSongSnapshot>,
    edited: Song,
    previous: Option<&Song>,
) -> Result<Vec<Song>, String> {
    let group = album_group_key(&edited);
    let previous_group = previous.map(album_group_key);
    let edited_path = edited.path.clone();
    let mut songs = snapshot
        .into_values()
        .map(|entry| entry.song)
        .filter(|song| {
            let key = album_group_key(song);
            key == group || previous_group.as_ref() == Some(&key)
        })
        .collect::<Vec<_>>();
    songs.push(edited);
    songs.sort_by(|left, right| left.path.cmp(&right.path));
    let changed = enrich_album_groups(&mut songs);
    let updates = songs
        .into_iter()
        .zip(changed)
        .filter_map(|(song, changed)| (changed || song.path == edited_path).then_some(song))
        .collect::<Vec<_>>();
    apply_artist_credit_edit(conn, &updates)?;
    Ok(updates)
}

#[tauri::command]
pub async fn scan_music_folder(
    folder_path: String,
    minimum_duration_seconds: Option<u32>,
    force_metadata_refresh: Option<bool>,
    app: AppHandle,
    db_state: State<'_, DbState>,
) -> Result<Vec<Song>, String> {
    let db_conn = db_state.conn.clone();
    // A user-requested folder refresh must reread tags even when an external
    // editor preserves the audio file's size and modification timestamp.
    let options = ScanOptions {
        force_metadata_refresh: force_metadata_refresh.unwrap_or(false),
        ..ScanOptions::from_minimum_duration_seconds(minimum_duration_seconds)
    };

    tauri::async_runtime::spawn_blocking(move || {
        scan_single_directory_internal(folder_path, db_conn, Some(app), 1, 1, options)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Folder refreshes only need membership; metadata stays in the database and is
/// fetched separately for records that are already materialized by the UI.
#[tauri::command]
pub async fn scan_music_folder_paths(
    folder_path: String,
    minimum_duration_seconds: Option<u32>,
    force_metadata_refresh: Option<bool>,
    app: AppHandle,
    db_state: State<'_, DbState>,
) -> Result<Vec<String>, String> {
    let db_conn = db_state.conn.clone();
    let options = ScanOptions {
        force_metadata_refresh: force_metadata_refresh.unwrap_or(false),
        ..ScanOptions::from_minimum_duration_seconds(minimum_duration_seconds)
    };
    tauri::async_runtime::spawn_blocking(move || {
        scan_single_directory_with_mode(
            folder_path,
            db_conn,
            Some(app),
            1,
            1,
            options,
            ScanResultMode::Paths,
        )
        .map(|outcome| outcome.paths.unwrap_or_default())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn parse_audio_files(
    paths: Vec<String>,
    minimum_duration_seconds: Option<u32>,
) -> Result<Vec<Song>, String> {
    let options = ScanOptions::from_minimum_duration_seconds(minimum_duration_seconds);
    let result =
        tauri::async_runtime::spawn_blocking(move || parse_audio_files_internal(paths, options))
            .await
            .map_err(|error| error.to_string())?;

    Ok(result)
}

#[tauri::command]
pub async fn scan_folder_as_playlists(
    root_path: String,
    minimum_duration_seconds: Option<u32>,
    app: AppHandle,
    db_state: State<'_, DbState>,
) -> Result<Vec<GeneratedFolder>, String> {
    let songs = scan_music_folder(
        root_path.clone(),
        minimum_duration_seconds,
        None,
        app,
        db_state,
    )
    .await?;

    let mut grouped: HashMap<PathBuf, Vec<Song>> = HashMap::new();
    for song in songs {
        let path = PathBuf::from(&song.path);
        if let Some(parent) = path.parent() {
            grouped.entry(parent.to_path_buf()).or_default().push(song);
        }
    }

    let mut result = Vec::new();
    for (folder_path, folder_songs) in grouped {
        if folder_songs.is_empty() {
            continue;
        }

        let folder_name = folder_path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "未知文件夹".to_string());
        result.push(GeneratedFolder {
            name: folder_name,
            path: folder_path.to_string_lossy().into_owned(),
            songs: folder_songs,
        });
    }
    result.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(result)
}

fn find_first_song_recursive(path: &str, conn: &rusqlite::Connection) -> Option<String> {
    let (pattern_forward, pattern_back) = descendant_like_patterns(path);

    let mut stmt = conn
        .prepare(
            "SELECT path
             FROM songs
             WHERE path = ?1
                OR path LIKE ?2 ESCAPE '^'
                OR path LIKE ?3 ESCAPE '^'
             ORDER BY path ASC
             LIMIT 1",
        )
        .ok()?;

    stmt.query_row(params![path, pattern_forward, pattern_back], |row| {
        row.get(0)
    })
    .optional()
    .ok()?
}

#[tauri::command]
pub async fn get_folder_first_song(
    folder_path: String,
    db_state: State<'_, DbState>,
) -> Result<Option<String>, String> {
    let db_conn = db_state.conn.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let path = normalize_path(&folder_path);
        let conn = db_conn.lock().map_err(|error| error.to_string())?;
        Ok(find_first_song_recursive(&path, &conn))
    })
    .await
    .map_err(|error| error.to_string())?
}
