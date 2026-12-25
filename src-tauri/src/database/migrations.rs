use rusqlite::Connection;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

fn get_table_columns(conn: &Connection, table_name: &str) -> Result<Vec<String>, String> {
    let query = format!("PRAGMA table_info({table_name})");
    conn.prepare(&query)
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(|result| result.ok())
        .collect::<Vec<_>>()
        .pipe(Ok)
}

fn migrate_library_folders(conn: &Connection) -> Result<(), String> {
    let lib_columns = get_table_columns(conn, "library_folders")?;

    if !lib_columns.iter().any(|column| column == "path") {
        conn.execute("DROP TABLE IF EXISTS library_folders", [])
            .ok();
        conn.execute(
            "CREATE TABLE library_folders (
                path TEXT PRIMARY KEY,
                added_at INTEGER
            )",
            [],
        )
        .ok();
    }

    Ok(())
}

fn migrate_song_columns(conn: &Connection) -> Result<(), String> {
    let columns = get_table_columns(conn, "songs")?;
    for column in [
        "tagged_artist_names",
        "tagged_album_artist",
        "artist_credit_override",
    ] {
        if !columns.iter().any(|existing| existing == column) {
            conn.execute(&format!("ALTER TABLE songs ADD COLUMN {column} TEXT"), [])
                .map_err(|error| error.to_string())?;
        }
    }

    if !columns.iter().any(|column| column == "bitrate") {
        conn.execute("ALTER TABLE songs ADD COLUMN bitrate INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "cover_thumb_path") {
        conn.execute("ALTER TABLE songs ADD COLUMN cover_thumb_path TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "artist_names") {
        conn.execute("ALTER TABLE songs ADD COLUMN artist_names TEXT", [])
            .ok();
    }
    if !columns
        .iter()
        .any(|column| column == "effective_artist_names")
    {
        conn.execute(
            "ALTER TABLE songs ADD COLUMN effective_artist_names TEXT",
            [],
        )
        .ok();
    }
    if !columns.iter().any(|column| column == "album_artist") {
        conn.execute("ALTER TABLE songs ADD COLUMN album_artist TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "album_key") {
        conn.execute("ALTER TABLE songs ADD COLUMN album_key TEXT", [])
            .ok();
    }
    if !columns
        .iter()
        .any(|column| column == "is_various_artists_album")
    {
        conn.execute(
            "ALTER TABLE songs ADD COLUMN is_various_artists_album INTEGER DEFAULT 0",
            [],
        )
        .ok();
    }
    if !columns
        .iter()
        .any(|column| column == "collapse_artist_credits")
    {
        conn.execute(
            "ALTER TABLE songs ADD COLUMN collapse_artist_credits INTEGER DEFAULT 0",
            [],
        )
        .ok();
    }
    if !columns.iter().any(|column| column == "sample_rate") {
        conn.execute("ALTER TABLE songs ADD COLUMN sample_rate INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "bit_depth") {
        conn.execute("ALTER TABLE songs ADD COLUMN bit_depth INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "format") {
        conn.execute("ALTER TABLE songs ADD COLUMN format TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "container") {
        conn.execute("ALTER TABLE songs ADD COLUMN container TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "codec") {
        conn.execute("ALTER TABLE songs ADD COLUMN codec TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "file_size") {
        conn.execute("ALTER TABLE songs ADD COLUMN file_size INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "track_number") {
        conn.execute("ALTER TABLE songs ADD COLUMN track_number TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "disc_number") {
        conn.execute("ALTER TABLE songs ADD COLUMN disc_number TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "added_at") {
        conn.execute("ALTER TABLE songs ADD COLUMN added_at INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "file_modified_at") {
        conn.execute("ALTER TABLE songs ADD COLUMN file_modified_at INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "source_type") {
        conn.execute(
            "ALTER TABLE songs ADD COLUMN source_type TEXT NOT NULL DEFAULT 'local'",
            [],
        )
        .ok();
    }
    if !columns.iter().any(|column| column == "remote_source_id") {
        conn.execute("ALTER TABLE songs ADD COLUMN remote_source_id TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "remote_uri") {
        conn.execute("ALTER TABLE songs ADD COLUMN remote_uri TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "remote_etag") {
        conn.execute("ALTER TABLE songs ADD COLUMN remote_etag TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "cache_path") {
        conn.execute("ALTER TABLE songs ADD COLUMN cache_path TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "cue_source_path") {
        conn.execute("ALTER TABLE songs ADD COLUMN cue_source_path TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "cue_start_offset") {
        conn.execute("ALTER TABLE songs ADD COLUMN cue_start_offset INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "cue_end_offset") {
        conn.execute("ALTER TABLE songs ADD COLUMN cue_end_offset INTEGER", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "comment") {
        conn.execute("ALTER TABLE songs ADD COLUMN comment TEXT", [])
            .ok();
    }
    if !columns.iter().any(|column| column == "genre") {
        conn.execute("ALTER TABLE songs ADD COLUMN genre TEXT", [])
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn migrate_remote_library_tables(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS remote_sources (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL,
            base_url TEXT NOT NULL,
            username TEXT,
            password TEXT,
            root_path TEXT NOT NULL DEFAULT '/',
            enabled INTEGER NOT NULL DEFAULT 1,
            last_sync_at INTEGER,
            last_sync_error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS remote_files (
            source_id TEXT NOT NULL,
            remote_path TEXT NOT NULL,
            remote_uri TEXT NOT NULL,
            name TEXT NOT NULL,
            size INTEGER NOT NULL DEFAULT 0,
            etag TEXT,
            modified_at TEXT,
            is_audio INTEGER NOT NULL DEFAULT 0,
            indexed_at INTEGER NOT NULL,
            PRIMARY KEY (source_id, remote_path),
            FOREIGN KEY(source_id) REFERENCES remote_sources(id) ON DELETE CASCADE
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_songs_remote_source_id ON songs(remote_source_id)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_remote_files_source_id ON remote_files(source_id)",
        [],
    )
    .ok();

    Ok(())
}

fn timestamp_from_path(path: &str) -> Option<i64> {
    let metadata = fs::metadata(Path::new(path)).ok()?;
    let created = metadata
        .created()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs() as i64);
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs() as i64);

    created.or(modified)
}

fn normalize_song_added_at(conn: &Connection) -> Result<(), String> {
    let mut select_stmt = conn
        .prepare("SELECT path FROM songs")
        .map_err(|error| error.to_string())?;
    let rows = select_stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    let song_paths: Vec<String> = rows.filter_map(|row| row.ok()).collect();
    drop(select_stmt);

    let mut update_stmt = conn
        .prepare("UPDATE songs SET added_at = ?1 WHERE path = ?2")
        .map_err(|error| error.to_string())?;

    for path in song_paths {
        let Some(timestamp) = timestamp_from_path(&path) else {
            continue;
        };

        update_stmt
            .execute(rusqlite::params![timestamp, path])
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn migrate_play_history(conn: &Connection) -> Result<(), String> {
    let columns = get_table_columns(conn, "play_history")?;

    // Older events have no reliable playlist provenance. Leave them unassigned.
    if !columns.iter().any(|column| column == "source_playlist_id") {
        conn.execute(
            "ALTER TABLE play_history ADD COLUMN source_playlist_id TEXT",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_recent_playlist
         ON play_history(source_playlist_id, played_at DESC, id DESC)
         WHERE event = 'recent' AND source_playlist_id IS NOT NULL",
        [],
    )
    .map_err(|e| e.to_string())?;

    if !columns.iter().any(|column| column == "played_seconds") {
        conn.execute(
            "ALTER TABLE play_history ADD COLUMN played_seconds INTEGER DEFAULT 0",
            [],
        )
        .ok();
    }

    if !columns.iter().any(|column| column == "song_id") {
        conn.execute("ALTER TABLE play_history ADD COLUMN song_id INTEGER", [])
            .ok();
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_play_history_song_id ON play_history(song_id)",
            [],
        )
        .ok();
    }

    Ok(())
}

fn merge_legacy_sidebar_roots(conn: &Connection) {
    conn.execute(
        "INSERT OR IGNORE INTO library_folders (path, added_at)
         SELECT path, added_at FROM sidebar_folders",
        [],
    )
    .ok();
}

fn migrate_song_loudness(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS song_loudness (
            song_id INTEGER PRIMARY KEY,
            song_path TEXT NOT NULL,
            loudness_lufs REAL,
            estimated_loudness_lufs REAL,
            sample_peak REAL,
            true_peak REAL,
            tag_track_gain_db REAL,
            tag_track_peak REAL,
            tag_album_gain_db REAL,
            tag_album_peak REAL,
            tag_r128_track_gain_db REAL,
            tag_r128_album_gain_db REAL,
            file_size INTEGER NOT NULL,
            file_modified_at INTEGER NOT NULL,
            file_hash TEXT,
            scan_source TEXT NOT NULL DEFAULT 'none',
            analyzer_name TEXT,
            analyzer_version INTEGER NOT NULL DEFAULT 1,
            scan_status TEXT NOT NULL DEFAULT 'pending',
            scanned_at INTEGER,
            error_message TEXT,
            FOREIGN KEY(song_id) REFERENCES songs(id) ON DELETE CASCADE,
            CONSTRAINT check_scan_source CHECK (scan_source IN ('none', 'tag_replaygain', 'tag_r128', 'file_analysis')),
            CONSTRAINT check_scan_status CHECK (scan_status IN ('pending', 'scanning', 'scanned', 'failed'))
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_song_loudness_song_id ON song_loudness(song_id)",
        [],
    )
    .ok();

    Ok(())
}

fn migrate_artists_columns(conn: &Connection) -> Result<(), String> {
    let columns = get_table_columns(conn, "artists")?;

    if !columns.iter().any(|column| column == "avatar_path") {
        conn.execute("ALTER TABLE artists ADD COLUMN avatar_path TEXT", [])
            .map_err(|e| format!("Failed to add avatar_path to artists: {}", e))?;
    }

    Ok(())
}

fn migrate_song_highlights(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS song_highlight_identities (
            content_hash TEXT PRIMARY KEY,
            file_size INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS song_highlight_paths (
            path TEXT PRIMARY KEY,
            content_hash TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            file_modified_at INTEGER NOT NULL,
            FOREIGN KEY(content_hash) REFERENCES song_highlight_identities(content_hash) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_song_highlight_paths_hash
            ON song_highlight_paths(content_hash);
        CREATE TABLE IF NOT EXISTS song_highlight_markers (
            id TEXT PRIMARY KEY,
            content_hash TEXT NOT NULL,
            position_ms INTEGER NOT NULL,
            is_primary INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            FOREIGN KEY(content_hash) REFERENCES song_highlight_identities(content_hash) ON DELETE CASCADE,
            CONSTRAINT check_song_highlight_position CHECK (position_ms >= 0),
            CONSTRAINT check_song_highlight_primary CHECK (is_primary IN (0, 1))
        );
        CREATE INDEX IF NOT EXISTS idx_song_highlight_markers_hash_position
            ON song_highlight_markers(content_hash, position_ms);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_song_highlight_one_primary
            ON song_highlight_markers(content_hash) WHERE is_primary = 1;",
    )
    .map_err(|error| error.to_string())
}

pub(crate) fn run_migrations(conn: &Connection) -> Result<(), String> {
    migrate_library_folders(conn)?;
    merge_legacy_sidebar_roots(conn);
    migrate_song_columns(conn)?;
    migrate_remote_library_tables(conn)?;
    normalize_song_added_at(conn)?;
    migrate_play_history(conn)?;
    migrate_song_loudness(conn)?;
    migrate_artists_columns(conn)?;
    migrate_song_highlights(conn)?;
    Ok(())
}

trait Pipe: Sized {
    fn pipe<T>(self, f: impl FnOnce(Self) -> T) -> T {
        f(self)
    }
}

impl<T> Pipe for T {}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn test_fresh_database_migration() {
        let conn = Connection::open_in_memory().unwrap();
        // 初始化基线 Schema (包含所有表)
        crate::database::schema::ensure_base_schema(&conn).unwrap();

        // 运行迁移逻辑
        run_migrations(&conn).unwrap();

        // 验证 avatar_path 字段存在
        let columns = get_table_columns(&conn, "artists").unwrap();
        assert!(columns.iter().any(|c| c == "avatar_path"));

        let marker_columns = get_table_columns(&conn, "song_highlight_markers").unwrap();
        assert!(marker_columns.iter().any(|c| c == "position_ms"));
    }

    #[test]
    fn test_upgrade_database_migration_retains_data() {
        let conn = Connection::open_in_memory().unwrap();
        // 初始化基线 Schema
        crate::database::schema::ensure_base_schema(&conn).unwrap();

        // 模拟旧版本库：重建 artists 表并去掉 avatar_path 列
        conn.execute("DROP TABLE artists", []).unwrap();
        conn.execute(
            "CREATE TABLE artists (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL COLLATE NOCASE UNIQUE
            )",
            [],
        )
        .unwrap();

        // 插入测试数据，确保迁移时老数据不丢失
        conn.execute("INSERT INTO artists (name) VALUES ('测试歌手')", [])
            .unwrap();

        // 运行迁移逻辑
        run_migrations(&conn).unwrap();

        // 验证新列已成功添加
        let columns = get_table_columns(&conn, "artists").unwrap();
        assert!(columns.iter().any(|c| c == "avatar_path"));

        // 验证旧数据依然完好
        let artist_name: String = conn
            .query_row("SELECT name FROM artists WHERE id = 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(artist_name, "测试歌手");

        // 验证新列初始值为 NULL
        let avatar_path: Option<String> = conn
            .query_row("SELECT avatar_path FROM artists WHERE id = 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(avatar_path.is_none());
    }
}
