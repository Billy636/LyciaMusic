use super::cache;
use super::repository::{apply_remote_file_changes, update_sync_status};
use super::types::{
    RemoteFileEntry, RemoteSourceCredentials, RemoteSyncProgress, RemoteSyncResult,
};
use super::webdav;
use crate::music::scan_settings::{load_settings, LibraryScanSource};
use crate::music::scanner::{apply_scan_changes, parse_song_from_file};
use crate::music::types::Song;
use rusqlite::params;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const REMOTE_SYNC_PROGRESS_EVENT: &str = "remote-sync-progress";

static SYNCING_SOURCES: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

struct SyncGuard<'a>(&'a str);

impl Drop for SyncGuard<'_> {
    fn drop(&mut self) {
        SYNCING_SOURCES
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(self.0);
    }
}

struct RemoteSongSnapshot {
    etag: Option<String>,
    size: u64,
    modified_at: Option<String>,
    song: Option<Song>,
}

impl RemoteSongSnapshot {
    fn attributes_changed(&self, file: &RemoteFileEntry) -> bool {
        self.etag != file.etag || self.size != file.size || self.modified_at != file.modified_at
    }
}

fn extension_from_path(path: &str) -> String {
    path.rsplit('.')
        .next()
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default()
}

fn title_from_name(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(stem, _)| stem.to_string())
        .unwrap_or_else(|| name.to_string())
}

fn album_from_remote_path(path: &str) -> String {
    let mut segments = path
        .trim_matches('/')
        .split('/')
        .filter(|segment| !segment.trim().is_empty())
        .collect::<Vec<_>>();
    if segments.len() >= 2 {
        segments.pop();
        segments
            .pop()
            .map(|segment| segment.to_string())
            .unwrap_or_else(|| "未知专辑".to_string())
    } else {
        "未知专辑".to_string()
    }
}

fn is_unknown_text(value: &str, unknown: &str) -> bool {
    let trimmed = value.trim();
    trimmed.is_empty() || trimmed == unknown
}

fn split_filename_title_artist(name: &str) -> Option<(String, String)> {
    let stem = title_from_name(name);
    let separators = [" - ", "-", " – ", "–", " — ", "—"];
    for separator in separators {
        let Some((left, right)) = stem.rsplit_once(separator) else {
            continue;
        };
        let title = left.trim();
        let artist = right.trim();
        if !title.is_empty() && !artist.is_empty() {
            return Some((title.to_string(), artist.to_string()));
        }
    }
    None
}

fn refresh_artist_fields(song: &mut Song, artist: String) {
    song.artist = artist.clone();
    song.artist_names = vec![artist.clone()];
    song.effective_artist_names = vec![artist.clone()];
    song.album_artist = artist;
    song.album_key = format!(
        "{}::{}",
        song.album.to_lowercase(),
        song.album_artist.to_lowercase()
    );
}

fn apply_filename_metadata_fallback(song: &mut Song, file: &RemoteFileEntry) {
    let needs_artist = is_unknown_text(&song.artist, "未知歌手");
    let needs_title = song.title.trim().is_empty() || song.title == title_from_name(&file.name);

    if !(needs_artist || needs_title) {
        return;
    }

    let Some((title, artist)) = split_filename_title_artist(&file.name) else {
        return;
    };

    if needs_title {
        song.title = title;
    }
    if needs_artist {
        refresh_artist_fields(song, artist);
    }
}

fn song_from_remote_file(source: &RemoteSourceCredentials, file: &RemoteFileEntry) -> Song {
    let remote_uri = file.remote_uri(&source.id);
    let title = title_from_name(&file.name);
    let artist = "未知歌手".to_string();
    let album = album_from_remote_path(&file.remote_path);

    let mut song = Song {
        id: None,
        artist_avatar_bytes: None,
        name: file.name.clone(),
        title,
        path: remote_uri,
        artist: artist.clone(),
        artist_names: vec![artist.clone()],
        effective_artist_names: vec![artist.clone()],
        tagged_artist_names: None,
        tagged_album_artist: None,
        artist_credit_override: None,
        album: album.clone(),
        album_artist: artist.clone(),
        album_key: format!("{}::{}", album.to_lowercase(), artist.to_lowercase()),
        is_various_artists_album: false,
        collapse_artist_credits: false,
        duration: 0,
        cover_thumb_path: None,
        bitrate: 0,
        sample_rate: 0,
        bit_depth: None,
        format: extension_from_path(&file.remote_path),
        container: None,
        codec: None,
        file_size: file.size,
        track_number: None,
        disc_number: None,
        added_at: None,
        file_modified_at: None,
        cue_source_path: None,
        cue_start_offset: None,
        cue_end_offset: None,
        comment: None,
        genre: Some(String::new()),
        artist_avatar_path: None,
    };
    apply_filename_metadata_fallback(&mut song, file);
    song
}

fn song_for_remote_index(source: &RemoteSourceCredentials, file: &RemoteFileEntry) -> Song {
    song_from_remote_file(source, file)
}

pub(crate) fn song_from_cached_remote_file(
    source: &RemoteSourceCredentials,
    file: &RemoteFileEntry,
    cache_path: &Path,
) -> Option<Song> {
    let remote_uri = file.remote_uri(&source.id);
    let format = extension_from_path(&file.remote_path);
    let mut parsed = parse_song_from_file(cache_path, &remote_uri, &format)?;
    let fallback = song_from_remote_file(source, file);

    parsed.name = file.name.clone();
    parsed.format = if parsed.format.trim().is_empty() {
        fallback.format
    } else {
        parsed.format
    };
    parsed.file_size = if file.size > 0 {
        file.size
    } else {
        parsed.file_size
    };
    parsed.added_at = None;
    parsed.file_modified_at = None;

    let cache_stem = cache_path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    if parsed.title.trim().is_empty() || (!cache_stem.is_empty() && parsed.title == cache_stem) {
        parsed.title = fallback.title;
    }
    if is_unknown_text(&parsed.artist, "未知歌手") {
        parsed.artist = fallback.artist;
    }
    if parsed.artist_names.is_empty() {
        parsed.artist_names = fallback.artist_names;
    }
    if parsed.effective_artist_names.is_empty() {
        parsed.effective_artist_names = parsed.artist_names.clone();
    }
    if is_unknown_text(&parsed.album, "未知专辑") {
        parsed.album = fallback.album;
    }
    if parsed.album_artist.trim().is_empty() {
        parsed.album_artist = parsed.artist.clone();
    }
    if parsed.album_key.trim().is_empty() {
        parsed.album_key = format!(
            "{}::{}",
            parsed.album.to_lowercase(),
            parsed.album_artist.to_lowercase()
        );
    }
    apply_filename_metadata_fallback(&mut parsed, file);

    Some(parsed)
}

async fn cache_and_parse_remote_song(
    app: &AppHandle,
    source: &RemoteSourceCredentials,
    file: &RemoteFileEntry,
) -> (Option<Song>, Option<String>) {
    let remote_uri = file.remote_uri(&source.id);
    let version =
        cache::cache_version(file.etag.as_deref(), file.size, file.modified_at.as_deref());
    let cache_path = cache::cache_remote_file(
        app,
        source,
        &file.remote_path,
        &remote_uri,
        version.as_deref(),
    )
    .await;

    match cache_path {
        Ok(cache_path) => (
            song_from_cached_remote_file(source, file, Path::new(&cache_path)),
            Some(cache_path),
        ),
        Err(_) => (None, None),
    }
}

fn deserialize_string_list(raw: Option<String>) -> Vec<String> {
    raw.and_then(|value| serde_json::from_str::<Vec<String>>(&value).ok())
        .unwrap_or_default()
}

fn i64_to_u64_opt(value: Option<i64>) -> Option<u64> {
    value.filter(|value| *value >= 0).map(|value| value as u64)
}

fn i64_to_u32(value: Option<i64>) -> u32 {
    value.unwrap_or(0).clamp(0, u32::MAX as i64) as u32
}

fn i64_to_u8_opt(value: Option<i64>) -> Option<u8> {
    value
        .filter(|value| *value >= 0 && *value <= u8::MAX as i64)
        .map(|value| value as u8)
}

fn i64_to_bool(value: Option<i64>) -> bool {
    value.unwrap_or(0) != 0
}

fn remote_file_needs_refresh(
    snapshot: Option<&RemoteSongSnapshot>,
    file: &RemoteFileEntry,
) -> bool {
    let Some(snapshot) = snapshot else {
        return true;
    };
    if snapshot
        .song
        .as_ref()
        .map(|song| song.duration == 0 || song.bitrate == 0 || song.sample_rate == 0)
        .unwrap_or(true)
    {
        return true;
    }

    match (snapshot.etag.as_deref(), file.etag.as_deref()) {
        (Some(previous), Some(current)) if !previous.is_empty() && !current.is_empty() => {
            previous != current
        }
        _ => snapshot.attributes_changed(file),
    }
}

fn load_remote_song_snapshots(
    conn: &rusqlite::Connection,
    source_id: &str,
) -> Result<HashMap<String, RemoteSongSnapshot>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT
                rf.remote_uri,
                rf.etag,
                rf.size,
                rf.modified_at,
                s.id,
                s.path,
                s.title,
                s.artist,
                s.artist_names,
                s.effective_artist_names,
                s.album,
                s.album_artist,
                s.album_key,
                s.is_various_artists_album,
                s.collapse_artist_credits,
                s.duration,
                s.cover_thumb_path,
                s.bitrate,
                s.sample_rate,
                s.bit_depth,
                s.format,
                s.container,
                s.codec,
                s.file_size,
                s.track_number,
                s.disc_number,
                s.added_at,
                s.file_modified_at,
                s.comment,
                s.tagged_artist_names,
                s.tagged_album_artist,
                s.artist_credit_override,
                s.genre
             FROM remote_files rf
             LEFT JOIN songs s ON s.path = rf.remote_uri
             WHERE rf.source_id = ?1 AND rf.is_audio = 1",
        )
        .map_err(|error| error.to_string())?;

    let rows = stmt
        .query_map([source_id], |row| {
            let remote_uri: String = row.get(0)?;
            let song_path: Option<String> = row.get(5)?;
            let song = match song_path {
                Some(path) => {
                    let artist_names = deserialize_string_list(row.get::<_, Option<String>>(8)?);
                    let effective_artist_names =
                        deserialize_string_list(row.get::<_, Option<String>>(9)?);
                    let name = Path::new(&path)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_else(|| path.clone());

                    Some(Song {
                        id: row.get::<_, Option<i64>>(4)?,
                        artist_avatar_bytes: None,
                        name,
                        path,
                        title: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
                        artist: row.get::<_, Option<String>>(7)?.unwrap_or_default(),
                        artist_names,
                        effective_artist_names,
                        tagged_artist_names: row
                            .get::<_, Option<String>>(29)?
                            .and_then(|raw| serde_json::from_str(&raw).ok()),
                        tagged_album_artist: row.get(30)?,
                        artist_credit_override: row
                            .get::<_, Option<String>>(31)?
                            .and_then(|raw| serde_json::from_str(&raw).ok()),
                        album: row.get::<_, Option<String>>(10)?.unwrap_or_default(),
                        album_artist: row.get::<_, Option<String>>(11)?.unwrap_or_default(),
                        album_key: row.get::<_, Option<String>>(12)?.unwrap_or_default(),
                        is_various_artists_album: i64_to_bool(row.get::<_, Option<i64>>(13)?),
                        collapse_artist_credits: i64_to_bool(row.get::<_, Option<i64>>(14)?),
                        duration: i64_to_u32(row.get::<_, Option<i64>>(15)?),
                        cover_thumb_path: row.get::<_, Option<String>>(16)?,
                        bitrate: i64_to_u32(row.get::<_, Option<i64>>(17)?),
                        sample_rate: i64_to_u32(row.get::<_, Option<i64>>(18)?),
                        bit_depth: i64_to_u8_opt(row.get::<_, Option<i64>>(19)?),
                        format: row.get::<_, Option<String>>(20)?.unwrap_or_default(),
                        container: row.get::<_, Option<String>>(21)?,
                        codec: row.get::<_, Option<String>>(22)?,
                        file_size: row.get::<_, Option<i64>>(23)?.unwrap_or(0).max(0) as u64,
                        track_number: row.get::<_, Option<String>>(24)?,
                        disc_number: row.get::<_, Option<String>>(25)?,
                        added_at: i64_to_u64_opt(row.get::<_, Option<i64>>(26)?),
                        file_modified_at: i64_to_u64_opt(row.get::<_, Option<i64>>(27)?),
                        cue_source_path: None,
                        cue_start_offset: None,
                        cue_end_offset: None,
                        comment: row.get::<_, Option<String>>(28)?,
                        genre: row.get(32)?,
                        artist_avatar_path: None,
                    })
                }
                None => None,
            };

            Ok((
                remote_uri,
                RemoteSongSnapshot {
                    etag: row.get::<_, Option<String>>(1)?,
                    size: row.get::<_, i64>(2)?.max(0) as u64,
                    modified_at: row.get::<_, Option<String>>(3)?,
                    song,
                },
            ))
        })
        .map_err(|error| error.to_string())?;

    let mut snapshots = HashMap::new();
    for row in rows {
        let (remote_uri, snapshot) = row.map_err(|error| error.to_string())?;
        snapshots.insert(remote_uri, snapshot);
    }
    Ok(snapshots)
}

fn emit_sync_progress(
    app: &AppHandle,
    source_id: &str,
    phase: &str,
    current: usize,
    total: usize,
    message: impl Into<String>,
    done: bool,
    failed: bool,
) {
    let _ = app.emit(
        REMOTE_SYNC_PROGRESS_EVENT,
        RemoteSyncProgress {
            source_id: source_id.to_string(),
            phase: phase.to_string(),
            current,
            total,
            message: message.into(),
            done,
            failed,
        },
    );
}

fn mark_remote_songs(
    conn: &rusqlite::Connection,
    source: &RemoteSourceCredentials,
    files: &[(&RemoteFileEntry, Option<String>)],
    changed_uris: &mut HashSet<String>,
) -> Result<(), String> {
    if files.is_empty() {
        return Ok(());
    }
    let mut stmt = conn
        .prepare(
            "UPDATE songs
             SET source_type = 'remote',
                 remote_source_id = ?1,
                 remote_uri = ?2,
                 remote_etag = ?3,
                 cache_path = ?4
             WHERE path = ?2 AND (
                source_type != 'remote' OR remote_source_id IS NOT ?1 OR remote_uri IS NOT ?2
                OR remote_etag IS NOT ?3 OR cache_path IS NOT ?4
             )",
        )
        .map_err(|error| error.to_string())?;

    for (file, cache_path) in files {
        let remote_uri = file.remote_uri(&source.id);
        if stmt
            .execute(params![&source.id, remote_uri, &file.etag, cache_path])
            .map_err(|error| error.to_string())?
            > 0
        {
            changed_uris.insert(remote_uri);
        }
    }

    Ok(())
}

pub(crate) async fn sync_source(
    app: AppHandle,
    db_conn: Arc<Mutex<rusqlite::Connection>>,
    source: RemoteSourceCredentials,
) -> Result<RemoteSyncResult, String> {
    if !SYNCING_SOURCES
        .lock()
        .map_err(|error| error.to_string())?
        .insert(source.id.clone())
    {
        return Err("此远程音乐库正在同步".to_string());
    }
    let _guard = SyncGuard(&source.id);
    let scan_source = LibraryScanSource::Remote {
        source_id: source.id.clone(),
    };
    let settings = {
        let conn = db_conn.lock().map_err(|error| error.to_string())?;
        load_settings(&conn, &scan_source)?
    };
    let settings_snapshot = serde_json::to_value(&settings).map_err(|error| error.to_string())?;
    emit_sync_progress(
        &app,
        &source.id,
        "scanning",
        0,
        0,
        "正在读取远程目录",
        false,
        false,
    );
    let files = match webdav::collect_audio_files(&source, &settings).await {
        Ok(files) => files,
        Err(error) => {
            if let Ok(conn) = db_conn.lock() {
                let _ = update_sync_status(&conn, &source.id, Some(&error));
            }
            emit_sync_progress(&app, &source.id, "error", 0, 0, error.clone(), true, true);
            return Err(error);
        }
    };
    let mut snapshots = {
        let conn = db_conn.lock().map_err(|error| error.to_string())?;
        match load_remote_song_snapshots(&conn, &source.id) {
            Ok(snapshots) => snapshots,
            Err(error) => {
                let _ = update_sync_status(&conn, &source.id, Some(&error));
                emit_sync_progress(&app, &source.id, "error", 0, 0, error.clone(), true, true);
                return Err(error);
            }
        }
    };

    let mut to_add = Vec::new();
    let mut to_update = Vec::new();
    let mut file_changes = Vec::new();
    let mut cache_updates = Vec::new();
    let mut changed_uris = HashSet::new();
    let splitter = settings.artist_rules.compile()?;
    let total = files.len();
    let mut parsed_songs = 0;
    let mut failed_refreshes = 0;
    let mut last_progress = Instant::now();
    for (index, file) in files.iter().enumerate() {
        let current = index + 1;
        if current == 1 || current == total || last_progress.elapsed() >= Duration::from_millis(100)
        {
            emit_sync_progress(
                &app,
                &source.id,
                "parsing",
                current,
                total,
                format!("正在解析 {}", file.name),
                false,
                false,
            );
            last_progress = Instant::now();
        }
        let remote_uri = file.remote_uri(&source.id);
        let snapshot = snapshots.remove(&remote_uri);
        let refresh = remote_file_needs_refresh(snapshot.as_ref(), file);
        let changed = snapshot
            .as_ref()
            .is_none_or(|old| old.attributes_changed(file));
        let previous = snapshot.and_then(|old| old.song);
        if refresh {
            let (parsed, cache_path) = cache_and_parse_remote_song(&app, &source, file).await;
            failed_refreshes += usize::from(
                cache_path.is_none() || (changed && previous.is_some() && parsed.is_none()),
            );
            parsed_songs += usize::from(parsed.is_some());
            // A failed refresh must not replace good metadata with a filename
            // or advance the fingerprint that triggers the next retry.
            if changed && previous.is_some() && parsed.is_none() {
                continue;
            }
            cache_updates.push((file, cache_path));
            if changed {
                file_changes.push(file);
            }
            if let Some(old) = &previous {
                // Some formats never supply every technical field. Retrying
                // the same incomplete record must not rebuild its relations.
                if let Some(mut song) = parsed.filter(|song| {
                    changed
                        || song.duration != old.duration
                        || song.bitrate != old.bitrate
                        || song.sample_rate != old.sample_rate
                }) {
                    song.artist_credit_override
                        .clone_from(&old.artist_credit_override);
                    song.added_at = old.added_at;
                    splitter.apply_remote(&mut song);
                    to_update.push(song);
                    continue;
                }
            } else {
                let mut song = parsed.unwrap_or_else(|| song_for_remote_index(&source, file));
                splitter.apply_remote(&mut song);
                to_add.push(song);
                continue;
            }
        } else if changed {
            // A stable ETag avoids parsing, even if ancillary attributes changed.
            file_changes.push(file);
            changed_uris.insert(remote_uri);
        }
        if let Some(mut song) = previous {
            let names = splitter.resolve(&song);
            if song.artist_names != names
                || (!song.collapse_artist_credits && song.effective_artist_names != names)
            {
                song.artist_names = names;
                if !song.collapse_artist_credits {
                    song.effective_artist_names.clone_from(&song.artist_names);
                }
                to_update.push(song);
            }
        }
    }
    let warning = (failed_refreshes > 0)
        .then(|| format!("有 {failed_refreshes} 个远程文件未能更新，已暂缓删除旧记录"));
    let to_delete = if warning.is_none() {
        snapshots.into_keys().collect::<Vec<_>>()
    } else {
        Vec::new()
    };

    emit_sync_progress(
        &app,
        &source.id,
        "writing",
        total,
        total,
        "正在写入音乐库",
        false,
        false,
    );
    let write_result = (|| -> Result<(), String> {
        let mut conn = db_conn.lock().map_err(|error| error.to_string())?;
        let tx = conn.transaction().map_err(|error| error.to_string())?;
        let same_source: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM remote_sources
                 WHERE id = ?1 AND base_url = ?2 AND root_path = ?3
                   AND username IS ?4 AND updated_at = ?5)",
                params![
                    &source.id,
                    &source.base_url,
                    &source.root_path,
                    &source.username,
                    source.updated_at
                ],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if !same_source {
            return Err("同步期间远程音乐库已变更，请重新同步".to_string());
        }
        // An exclusion or extension change invalidates inferred deletions.
        // Compare all normalized rules, including artist splitting, before writing.
        let current_settings = load_settings(&tx, &scan_source)?;
        if serde_json::to_value(&current_settings).map_err(|error| error.to_string())?
            != settings_snapshot
        {
            return Err("同步期间扫描设置已变更，请重新同步".to_string());
        }
        apply_scan_changes(&tx, &to_add, &to_update, &to_delete, None)?;
        apply_remote_file_changes(&tx, &source.id, &file_changes, &to_delete)?;
        mark_remote_songs(&tx, &source, &cache_updates, &mut changed_uris)?;
        update_sync_status(&tx, &source.id, warning.as_deref())?;
        tx.commit().map_err(|error| error.to_string())
    })();

    if let Err(error) = write_result {
        if let Ok(conn) = db_conn.lock() {
            let _ = update_sync_status(&conn, &source.id, Some(&error));
        }
        emit_sync_progress(
            &app,
            &source.id,
            "error",
            total,
            total,
            error.clone(),
            true,
            true,
        );
        return Err(error);
    }

    emit_sync_progress(
        &app,
        &source.id,
        "complete",
        total,
        total,
        warning.as_deref().unwrap_or("同步完成"),
        true,
        false,
    );
    changed_uris.extend(to_delete);
    changed_uris.extend(to_add.into_iter().chain(to_update).map(|song| song.path));
    Ok(RemoteSyncResult {
        source_id: source.id.clone(),
        indexed_files: files.len(),
        audio_files: files.len(),
        parsed_songs,
        warning,
        changed_uris: changed_uris.into_iter().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use id3::TagLike;
    use id3::Version;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn remote_file(etag: Option<&str>, size: u64, modified_at: Option<&str>) -> RemoteFileEntry {
        RemoteFileEntry {
            remote_path: "/demo.flac".to_string(),
            name: "demo.flac".to_string(),
            size,
            etag: etag.map(ToOwned::to_owned),
            modified_at: modified_at.map(ToOwned::to_owned),
            is_dir: false,
        }
    }

    fn remote_source() -> RemoteSourceCredentials {
        RemoteSourceCredentials {
            id: "source".to_string(),
            name: "Source".to_string(),
            provider: "webdav".to_string(),
            base_url: "https://example.com".to_string(),
            username: None,
            password: None,
            root_path: "/".to_string(),
            enabled: true,
            last_sync_at: None,
            last_sync_error: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn complete_remote_song() -> Song {
        let mut song = song_from_remote_file(
            &remote_source(),
            &remote_file(Some("etag-a"), 1024, Some("Mon, 04 May 2026 10:00:00 GMT")),
        );
        song.duration = 180;
        song.bitrate = 320;
        song.sample_rate = 44_100;
        song
    }

    fn temp_audio_path(ext: &str) -> std::path::PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("lycia_remote_scan_{unique}.{ext}"))
    }

    fn write_tagged_mp3(path: &std::path::Path) {
        let mut tag = id3::Tag::new();
        tag.set_title("Remote Title");
        tag.set_artist("Remote Artist");
        tag.set_album("Remote Album");
        tag.set_album_artist("Remote Album Artist");

        let mut bytes = Vec::new();
        tag.write_to(&mut bytes, Version::Id3v23)
            .expect("id3 tag should serialize");
        bytes.extend_from_slice(&[0xFF, 0xFB, 0x90, 0x64]);
        bytes.extend(std::iter::repeat(0).take(413));

        fs::write(path, bytes).expect("temp mp3 should be written");
    }

    #[test]
    fn unchanged_remote_file_with_existing_song_does_not_need_refresh() {
        let snapshot = RemoteSongSnapshot {
            etag: Some("etag-a".to_string()),
            size: 1024,
            modified_at: Some("Mon, 04 May 2026 10:00:00 GMT".to_string()),
            song: Some(complete_remote_song()),
        };

        assert!(!remote_file_needs_refresh(
            Some(&snapshot),
            &remote_file(Some("etag-a"), 2048, Some("changed"))
        ));
    }

    #[test]
    fn first_index_song_uses_remote_file_without_requiring_metadata_download() {
        let source = remote_source();
        let file = remote_file(
            Some("etag-a"),
            12_345,
            Some("Mon, 04 May 2026 10:00:00 GMT"),
        );

        let song = song_for_remote_index(&source, &file);

        assert_eq!(song.path, "remote://source/demo.flac");
        assert_eq!(song.title, "demo");
        assert_eq!(song.file_size, 12_345);
        assert_eq!(song.duration, 0);
        assert_eq!(song.bitrate, 0);
        assert_eq!(song.sample_rate, 0);
    }

    #[test]
    fn first_index_song_uses_parent_folder_as_album_fallback() {
        let source = remote_source();
        let mut file = remote_file(Some("etag-a"), 12_345, None);
        file.remote_path = "/Artist/Album/demo.flac".to_string();

        let song = song_for_remote_index(&source, &file);

        assert_eq!(song.album, "Album");
        assert_eq!(song.album_key, "album::未知歌手");
    }

    #[test]
    fn filename_metadata_fallback_splits_title_and_artist() {
        let source = remote_source();
        let mut file = remote_file(Some("etag-a"), 12_345, None);
        file.remote_path = "/Album/爱琴海-周杰伦.mp3".to_string();
        file.name = "爱琴海-周杰伦.mp3".to_string();
        let mut song = song_from_remote_file(&source, &file);

        apply_filename_metadata_fallback(&mut song, &file);

        assert_eq!(song.title, "爱琴海");
        assert_eq!(song.artist, "周杰伦");
        assert_eq!(song.artist_names, vec!["周杰伦".to_string()]);
        assert_eq!(song.album, "Album");
        assert_eq!(song.album_artist, "周杰伦");
        assert_eq!(song.album_key, "album::周杰伦");
    }

    #[test]
    fn cached_remote_file_uses_embedded_metadata_for_index_song() {
        let source = remote_source();
        let mut file = remote_file(Some("etag-a"), 12_345, None);
        file.remote_path = "/remote/demo.mp3".to_string();
        file.name = "demo.mp3".to_string();
        let temp_path = temp_audio_path("mp3");
        write_tagged_mp3(&temp_path);

        let song = song_from_cached_remote_file(&source, &file, &temp_path)
            .expect("cached file should parse");

        assert_eq!(song.path, "remote://source/remote/demo.mp3");
        assert_eq!(song.title, "Remote Title");
        assert_eq!(song.artist, "Remote Artist");
        assert_eq!(song.artist_names, vec!["Remote Artist".to_string()]);
        assert_eq!(song.album, "Remote Album");
        assert_eq!(song.album_artist, "Remote Album Artist");
        assert_eq!(song.album_key, "remote album::remote album artist");
        assert_eq!(song.format, "mp3");
        assert!(song.file_size > 0);

        let _ = fs::remove_file(temp_path);
    }

    #[test]
    fn incomplete_remote_song_needs_refresh_even_when_etag_matches() {
        let snapshot = RemoteSongSnapshot {
            etag: Some("etag-a".to_string()),
            size: 1024,
            modified_at: Some("Mon, 04 May 2026 10:00:00 GMT".to_string()),
            song: Some(song_from_remote_file(
                &remote_source(),
                &remote_file(Some("etag-a"), 1024, Some("Mon, 04 May 2026 10:00:00 GMT")),
            )),
        };

        assert!(remote_file_needs_refresh(
            Some(&snapshot),
            &remote_file(Some("etag-a"), 1024, Some("Mon, 04 May 2026 10:00:00 GMT"))
        ));
    }

    #[test]
    fn changed_remote_file_needs_refresh() {
        let snapshot = RemoteSongSnapshot {
            etag: Some("etag-a".to_string()),
            size: 1024,
            modified_at: Some("Mon, 04 May 2026 10:00:00 GMT".to_string()),
            song: None,
        };

        assert!(remote_file_needs_refresh(
            Some(&snapshot),
            &remote_file(Some("etag-b"), 1024, Some("Mon, 04 May 2026 10:00:00 GMT"))
        ));
    }

    #[test]
    fn remote_file_without_existing_song_needs_refresh() {
        let snapshot = RemoteSongSnapshot {
            etag: Some("etag-a".to_string()),
            size: 1024,
            modified_at: Some("Mon, 04 May 2026 10:00:00 GMT".to_string()),
            song: None,
        };

        assert!(remote_file_needs_refresh(
            Some(&snapshot),
            &remote_file(Some("etag-a"), 1024, Some("Mon, 04 May 2026 10:00:00 GMT"))
        ));
    }
}
