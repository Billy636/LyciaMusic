use super::repository::{
    get_song_cache_path, get_source_for_remote_uri, remote_path_from_uri, update_song_cache_path,
};
use super::types::{RemoteCacheUsage, RemoteDownloadProgress, RemoteSourceCredentials};
use super::webdav;
use crate::database::DbState;
use rusqlite::OptionalExtension;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, Weak};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};
use tokio::sync::OnceCell;

pub(crate) const MAX_REMOTE_CACHE_BYTES: u64 = 5 * 1024 * 1024 * 1024;
const REMOTE_DOWNLOAD_PROGRESS_EVENT: &str = "remote-download-progress";
const REMOTE_DOWNLOAD_ATTEMPTS: usize = 3;

// The temporary filename already identifies the canonical URI and version. All
// callers, including the scanner, must share one writer for that file.
type Download = OnceCell<Result<String, String>>;
static DOWNLOADS: LazyLock<Mutex<HashMap<PathBuf, Weak<Download>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn join_download(temp_path: &Path) -> Arc<Download> {
    let mut downloads = DOWNLOADS.lock().unwrap_or_else(|err| err.into_inner());
    downloads.retain(|_, entry| entry.strong_count() != 0);
    if let Some(existing) = downloads.get(temp_path).and_then(Weak::upgrade) {
        return existing;
    }
    let download = Arc::new(Download::new());
    downloads.insert(temp_path.to_owned(), Arc::downgrade(&download));
    download
}

// Serialize removal with registration so neither eviction nor a manual
// clear can unlink a partial file between a range request and its append.
fn remove_if_idle(path: &Path) -> std::io::Result<bool> {
    let downloads = DOWNLOADS.lock().unwrap_or_else(|err| err.into_inner());
    if downloads
        .get(&path.with_extension("download"))
        .is_some_and(|entry| entry.strong_count() != 0)
    {
        return Ok(false);
    }
    fs::remove_file(path)?;
    Ok(true)
}

pub(crate) fn is_remote_uri(path: &str) -> bool {
    path.starts_with("remote://")
}

#[derive(Clone, Debug)]
pub(crate) struct RemoteStreamSource {
    pub remote_uri: String,
    pub url: String,
    pub username: Option<String>,
    pub password: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) enum RemotePlaybackSource {
    Cached { path: String },
    Stream(RemoteStreamSource),
}

fn cache_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = crate::data_storage::cache_dir(app).join("remote-audio");
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    Ok(root)
}

// Without an ETag the scanner compares size and mtime. Use that same
// identity for complete files, resumable downloads and cache-only reads.
pub(crate) fn cache_version(
    etag: Option<&str>,
    size: u64,
    modified_at: Option<&str>,
) -> Option<String> {
    if let Some(etag) = etag.filter(|tag| !tag.is_empty()) {
        return Some(etag.to_owned());
    }
    (size != 0 || modified_at.is_some())
        .then(|| format!("\0{size}:{}", modified_at.unwrap_or_default()))
}

fn indexed_version(conn: &rusqlite::Connection, uri: &str) -> Result<Option<String>, String> {
    let (id, path) = remote_path_from_uri(uri).ok_or("无效的远程音乐路径")?;
    conn.query_row(
        "SELECT etag, size, modified_at FROM remote_files WHERE source_id = ?1 AND remote_path = ?2",
        [id, path],
        |row| {
            Ok(cache_version(
                row.get::<_, Option<String>>(0)?.as_deref(),
                row.get::<_, i64>(1)?.max(0) as u64,
                row.get::<_, Option<String>>(2)?.as_deref(),
            ))
        },
    )
    .optional()
    .map(Option::flatten)
    .map_err(|error| error.to_string())
}

fn cache_file_name(remote_uri: &str, version: Option<&str>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(remote_uri.as_bytes());
    if let Some(version) = version {
        hasher.update(version.as_bytes());
    }
    let hash = hex::encode(hasher.finalize());
    let ext = remote_uri
        .rsplit('.')
        .next()
        .filter(|value| value.len() <= 8 && !value.contains('/'))
        .unwrap_or("audio");
    format!("{hash}.{ext}")
}

fn indexed_cache_entry(
    conn: &rusqlite::Connection,
    uri: &str,
    etag: Option<String>,
    path: Option<String>,
) -> Result<(Option<String>, Option<String>), String> {
    let etag = etag.filter(|tag| !tag.is_empty());
    let legacy = etag.is_none();
    let version = match etag {
        Some(tag) => Some(tag),
        None => indexed_version(conn, uri)?,
    };
    // Only honor the original URI-only cache name when explicitly linked
    // by an unchanged, untagged row. A refresh replaces that link.
    let path = path.filter(|path| {
        let path = Path::new(path);
        path.ends_with(cache_file_name(uri, version.as_deref()))
            || (legacy && path.ends_with(cache_file_name(uri, None)))
    });
    Ok((version, path))
}

// Call under the same DB lock as the subsequent write. The URI alone cannot
// identify the audio that a background image or tag reader just finished.
pub(crate) fn is_current_cached_audio(
    conn: &rusqlite::Connection,
    uri: &str,
    audio: &Path,
) -> Result<bool, String> {
    let (source_id, remote_path) = remote_path_from_uri(uri).ok_or("无效的远程音乐路径")?;
    let entry = conn
        .query_row(
            "SELECT rf.etag, s.cache_path
             FROM remote_files rf JOIN songs s ON s.path = rf.remote_uri
             WHERE rf.source_id = ?1 AND rf.remote_path = ?2 AND rf.remote_uri = ?3",
            rusqlite::params![source_id, remote_path, uri],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((etag, path)) = entry else {
        return Ok(false);
    };
    let (version, linked) = indexed_cache_entry(conn, uri, etag, path)?;
    // A completed download may already be readable before cache_path is set.
    // The old URI-only filename is valid only with an explicit matching link.
    Ok(linked.as_deref().map(Path::new) == Some(audio)
        || audio.ends_with(cache_file_name(uri, version.as_deref())))
}

// A cover lookup should not open the keyring, connect to WebDAV or enqueue
// an audio download. The thumbnail can outlive the larger audio cache.
pub(crate) fn cached_cover_sources(
    app: &AppHandle,
    db_state: &DbState,
    uri: &str,
) -> Result<(Option<PathBuf>, Option<PathBuf>), String> {
    let (version, cached_path, thumbnail) = {
        let conn = db_state.conn.lock().map_err(|error| error.to_string())?;
        let metadata = conn
            .query_row(
                "SELECT remote_etag, cache_path, cover_thumb_path FROM songs WHERE path = ?1",
                [uri],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?.map(PathBuf::from),
                    ))
                },
            )
            .optional()
            .map_err(|error| error.to_string())?;
        let Some((etag, cached_path, thumbnail)) = metadata else {
            return Ok((None, None));
        };
        let (version, path) = indexed_cache_entry(&conn, uri, etag, cached_path)?;
        (version, path.map(PathBuf::from), thumbnail)
    };
    // A refresh can leave a stale path for an older ETag. The file can also
    // finish downloading just before the path is committed to the database.
    let audio = cached_path.filter(|path| path.is_file()).or_else(|| {
        let path = crate::data_storage::cache_dir(app)
            .join("remote-audio")
            .join(cache_file_name(uri, version.as_deref()));
        path.is_file().then_some(path)
    });
    Ok((audio, thumbnail))
}

fn cleanup_cache(root: &PathBuf) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut files = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            let metadata = entry.metadata().ok()?;
            if !metadata.is_file() {
                return None;
            }
            let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            Some((path, metadata.len(), modified))
        })
        .collect::<Vec<_>>();
    let mut total = files.iter().map(|(_, size, _)| *size).sum::<u64>();
    if total <= MAX_REMOTE_CACHE_BYTES {
        return;
    }

    files.sort_by_key(|(_, _, modified)| *modified);
    for (path, size, _) in files {
        if total <= MAX_REMOTE_CACHE_BYTES {
            break;
        }
        if matches!(remove_if_idle(&path), Ok(true)) {
            total = total.saturating_sub(size);
        }
    }
}

pub(crate) fn cache_usage(app: &AppHandle) -> Result<RemoteCacheUsage, String> {
    let root = cache_root(app)?;
    let mut bytes = 0u64;
    let mut files = 0usize;
    for entry in fs::read_dir(root).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let metadata = entry.metadata().map_err(|error| error.to_string())?;
        if metadata.is_file() {
            files += 1;
            bytes = bytes.saturating_add(metadata.len());
        }
    }
    Ok(RemoteCacheUsage {
        bytes,
        files,
        limit_bytes: MAX_REMOTE_CACHE_BYTES,
    })
}

pub(crate) fn clear_cache(app: &AppHandle) -> Result<RemoteCacheUsage, String> {
    let root = cache_root(app)?;
    for entry in fs::read_dir(&root).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry
            .metadata()
            .map_err(|error| error.to_string())?
            .is_file()
        {
            remove_if_idle(&entry.path()).map_err(|error| error.to_string())?;
        }
    }
    cache_usage(app)
}

fn emit_download_progress(
    app: &AppHandle,
    remote_uri: &str,
    downloaded: u64,
    total: Option<u64>,
    done: bool,
    failed: bool,
    message: Option<String>,
) {
    let percent = total
        .filter(|value| *value > 0)
        .map(|value| ((downloaded as f64 / value as f64) * 100.0).clamp(0.0, 100.0));
    let _ = app.emit(
        REMOTE_DOWNLOAD_PROGRESS_EVENT,
        RemoteDownloadProgress {
            uri: remote_uri.to_string(),
            downloaded,
            total,
            percent,
            done,
            failed,
            message,
        },
    );
}

pub(crate) fn choose_remote_playback_source(
    remote_uri: &str,
    cached_path: Option<String>,
    source: RemoteSourceCredentials,
    remote_path: String,
) -> RemotePlaybackSource {
    if let Some(path) = cached_path.filter(|path| !path.trim().is_empty()) {
        if std::path::Path::new(&path).is_file() {
            return RemotePlaybackSource::Cached { path };
        }
        #[cfg(test)]
        return RemotePlaybackSource::Cached { path };
    }

    RemotePlaybackSource::Stream(RemoteStreamSource {
        remote_uri: remote_uri.to_string(),
        url: webdav::build_url(&source, &remote_path),
        username: source.username,
        password: source.password,
    })
}

pub(crate) fn remote_playback_source(
    db_state: &DbState,
    remote_uri: &str,
) -> Result<RemotePlaybackSource, String> {
    let (source, remote_path, normalized_uri, cached_path) = {
        let conn = db_state.conn.lock().map_err(|error| error.to_string())?;
        let (source, remote_path, etag, stored_remote_uri) =
            get_source_for_remote_uri(&conn, remote_uri)?;
        let uri = stored_remote_uri.unwrap_or_else(|| remote_uri.to_string());
        let path = get_song_cache_path(&conn, &uri)?;
        let (_, cached_path) = indexed_cache_entry(&conn, &uri, etag, path)?;
        (source, remote_path, uri, cached_path)
    };
    Ok(choose_remote_playback_source(
        &normalized_uri,
        cached_path,
        source,
        remote_path,
    ))
}

pub(crate) async fn cache_remote_file(
    app: &AppHandle,
    source: &RemoteSourceCredentials,
    remote_path: &str,
    remote_uri: &str,
    version: Option<&str>,
) -> Result<String, String> {
    let root = cache_root(app)?;
    let cache_path = root.join(cache_file_name(remote_uri, version));
    let temp_path = cache_path.with_extension("download");
    let download = join_download(&temp_path);
    // Cancellation releases the initializer to another waiter. The weak
    // registry retains neither successful paths nor errors after the last
    // caller leaves, so a later attempt can resume a partial download.
    download
        .get_or_init(|| async {
            if cache_path.is_file() {
                return Ok(cache_path.to_string_lossy().into_owned());
            }
            let result =
                download_remote_file(app, source, remote_path, remote_uri, &temp_path, version)
                    .await
                    .and_then(|()| fs::rename(&temp_path, &cache_path).map_err(|e| e.to_string()));
            if let Err(error) = result {
                emit_download_progress(app, remote_uri, 0, None, true, true, Some(error.clone()));
                return Err(error);
            }
            cleanup_cache(&root);
            emit_download_progress(app, remote_uri, 1, Some(1), true, false, None);
            Ok(cache_path.to_string_lossy().into_owned())
        })
        .await
        .clone()
}

async fn download_remote_file(
    app: &AppHandle,
    source: &RemoteSourceCredentials,
    remote_path: &str,
    remote_uri: &str,
    temp_path: &Path,
    version: Option<&str>,
) -> Result<(), String> {
    let mut last_error = None;
    for attempt in 1..=REMOTE_DOWNLOAD_ATTEMPTS {
        let result = webdav::download_file_to_path(
            source,
            remote_path,
            temp_path,
            version,
            |downloaded, total| {
                emit_download_progress(app, remote_uri, downloaded, total, false, false, None);
            },
        )
        .await;

        match result {
            Ok(()) => return Ok(()),
            Err(error) => last_error = Some(error),
        }
        if attempt < REMOTE_DOWNLOAD_ATTEMPTS {
            tokio::time::sleep(Duration::from_millis(250 * attempt as u64)).await;
        }
    }
    Err(last_error.unwrap_or_else(|| "远程文件下载失败".to_string()))
}

pub(crate) async fn ensure_cached_path(
    app: &AppHandle,
    db_state: &DbState,
    remote_uri: &str,
) -> Result<String, String> {
    let (source, remote_path, version, normalized_uri, cached_path) = {
        let conn = db_state.conn.lock().map_err(|error| error.to_string())?;
        let (source, remote_path, etag, stored_uri) = get_source_for_remote_uri(&conn, remote_uri)?;
        let uri = stored_uri.unwrap_or_else(|| remote_uri.to_string());
        let path = get_song_cache_path(&conn, &uri)?;
        let (version, cached_path) = indexed_cache_entry(&conn, &uri, etag, path)?;
        (source, remote_path, version, uri, cached_path)
    };
    if let Some(path) = cached_path.filter(|path| Path::new(path).is_file()) {
        return Ok(path);
    }
    let cache_path_str = cache_remote_file(
        app,
        &source,
        &remote_path,
        &normalized_uri,
        version.as_deref(),
    )
    .await?;
    if let Ok(conn) = db_state.conn.lock() {
        // A sync may have published a newer version during this download.
        if indexed_version(&conn, &normalized_uri)? != version {
            return Err("远程文件版本已变更，请重试".to_string());
        }
        update_song_cache_path(&conn, &normalized_uri, &cache_path_str)?;
    }

    Ok(cache_path_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::types::RemoteSourceCredentials;

    fn remote_source() -> RemoteSourceCredentials {
        RemoteSourceCredentials {
            id: "source".to_string(),
            name: "Source".to_string(),
            provider: "webdav".to_string(),
            base_url: "https://dav.example.com".to_string(),
            username: Some("user".to_string()),
            password: Some("pass".to_string()),
            root_path: "/music".to_string(),
            enabled: true,
            last_sync_at: None,
            last_sync_error: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn playback_plan_uses_existing_cache_path_before_remote_stream() {
        let plan = choose_remote_playback_source(
            "remote://source/song.flac",
            Some("C:\\cache\\song.flac".to_string()),
            remote_source(),
            "/song.flac".to_string(),
        );

        assert!(matches!(
            plan,
            RemotePlaybackSource::Cached { path } if path == "C:\\cache\\song.flac"
        ));
    }

    #[test]
    fn playback_plan_streams_remote_when_cache_missing() {
        let plan = choose_remote_playback_source(
            "remote://source/song.flac",
            None,
            remote_source(),
            "/song.flac".to_string(),
        );

        match plan {
            RemotePlaybackSource::Stream(stream) => {
                assert_eq!(stream.remote_uri, "remote://source/song.flac");
                assert_eq!(stream.url, "https://dav.example.com/music/song.flac");
                assert_eq!(stream.username.as_deref(), Some("user"));
                assert_eq!(stream.password.as_deref(), Some("pass"));
            }
            RemotePlaybackSource::Cached { .. } => panic!("missing cache must stream remote file"),
        }
    }
}
