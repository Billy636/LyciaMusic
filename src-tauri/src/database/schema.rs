use rusqlite::Connection;

pub(crate) fn configure_connection(conn: &Connection) -> Result<(), String> {
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "temp_store", "MEMORY")
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn ensure_base_schema(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS library_scan_settings (
            source_key TEXT PRIMARY KEY,
            settings_json TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS songs (
            id INTEGER PRIMARY KEY,
            path TEXT NOT NULL UNIQUE,
            title TEXT,
            artist TEXT,
            artist_names TEXT,
            effective_artist_names TEXT,
            tagged_artist_names TEXT,
            tagged_album_artist TEXT,
            artist_credit_override TEXT,
            album TEXT,
            album_artist TEXT,
            album_key TEXT,
            is_various_artists_album INTEGER DEFAULT 0,
            collapse_artist_credits INTEGER DEFAULT 0,
            duration INTEGER,
            cover_path TEXT,
            cover_thumb_path TEXT,
            bitrate INTEGER,
            sample_rate INTEGER,
            bit_depth INTEGER,
            format TEXT,
            container TEXT,
            codec TEXT,
            file_size INTEGER,
            track_number TEXT,
            disc_number TEXT,
            added_at INTEGER,
            file_modified_at INTEGER,
            source_type TEXT NOT NULL DEFAULT 'local',
            remote_source_id TEXT,
            remote_uri TEXT,
            remote_etag TEXT,
            cache_path TEXT,
            cue_source_path TEXT,
            cue_start_offset INTEGER,
            cue_end_offset INTEGER,
            comment TEXT,
            genre TEXT
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS cue_scan_cache (
            song_id INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
            stamp TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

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
        "CREATE TABLE IF NOT EXISTS artists (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL COLLATE NOCASE UNIQUE,
            avatar_path TEXT
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    // Matches the default all-songs ORDER BY exactly, avoiding a temporary sort B-tree
    // for the most common first-page query without changing title ordering semantics.
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_songs_all_view_title
         ON songs (
           COALESCE(NULLIF(TRIM(title), ''), path) COLLATE NOCASE,
           path COLLATE NOCASE
         )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS song_artists (
            song_id INTEGER NOT NULL,
            artist_id INTEGER NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (song_id, artist_id),
            FOREIGN KEY(song_id) REFERENCES songs(id) ON DELETE CASCADE,
            FOREIGN KEY(artist_id) REFERENCES artists(id) ON DELETE CASCADE
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS song_search_index (
            song_id INTEGER PRIMARY KEY,
            title_full TEXT NOT NULL DEFAULT '',
            title_initials TEXT NOT NULL DEFAULT '',
            artist_full TEXT NOT NULL DEFAULT '',
            artist_initials TEXT NOT NULL DEFAULT '',
            album_full TEXT NOT NULL DEFAULT '',
            album_initials TEXT NOT NULL DEFAULT '',
            album_artist_full TEXT NOT NULL DEFAULT '',
            album_artist_initials TEXT NOT NULL DEFAULT '',
            literal_text TEXT NOT NULL DEFAULT '',
            title_sort_key TEXT NOT NULL DEFAULT '',
            index_version INTEGER NOT NULL DEFAULT 1,
            FOREIGN KEY(song_id) REFERENCES songs(id) ON DELETE CASCADE
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS song_search_fts USING fts5(
            title_full,
            title_initials,
            artist_full,
            artist_initials,
            album_full,
            album_initials,
            album_artist_full,
            album_artist_initials,
            content='song_search_index',
            content_rowid='song_id',
            tokenize='unicode61 remove_diacritics 2'
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS song_search_literal_fts USING fts5(
            literal_text,
            content='song_search_index',
            content_rowid='song_id',
            tokenize='trigram'
        );
        CREATE TABLE IF NOT EXISTS song_search_meta (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            index_version INTEGER NOT NULL DEFAULT 1,
            complete INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO song_search_meta(id, index_version, complete) VALUES (1, 1, 0);
        CREATE TRIGGER IF NOT EXISTS song_search_index_ai AFTER INSERT ON song_search_index BEGIN
            INSERT INTO song_search_fts(
                rowid, title_full, title_initials, artist_full, artist_initials,
                album_full, album_initials, album_artist_full, album_artist_initials
            ) VALUES (
                new.song_id, new.title_full, new.title_initials, new.artist_full, new.artist_initials,
                new.album_full, new.album_initials, new.album_artist_full, new.album_artist_initials
            );
            INSERT INTO song_search_literal_fts(rowid, literal_text)
            VALUES (new.song_id, new.literal_text);
        END;
        CREATE TRIGGER IF NOT EXISTS song_search_index_ad AFTER DELETE ON song_search_index BEGIN
            INSERT INTO song_search_fts(
                song_search_fts, rowid, title_full, title_initials, artist_full, artist_initials,
                album_full, album_initials, album_artist_full, album_artist_initials
            ) VALUES (
                'delete', old.song_id, old.title_full, old.title_initials, old.artist_full,
                old.artist_initials, old.album_full, old.album_initials,
                old.album_artist_full, old.album_artist_initials
            );
            INSERT INTO song_search_literal_fts(song_search_literal_fts, rowid, literal_text)
            VALUES ('delete', old.song_id, old.literal_text);
        END;
        CREATE TRIGGER IF NOT EXISTS song_search_index_au AFTER UPDATE ON song_search_index BEGIN
            INSERT INTO song_search_fts(
                song_search_fts, rowid, title_full, title_initials, artist_full, artist_initials,
                album_full, album_initials, album_artist_full, album_artist_initials
            ) VALUES (
                'delete', old.song_id, old.title_full, old.title_initials, old.artist_full,
                old.artist_initials, old.album_full, old.album_initials,
                old.album_artist_full, old.album_artist_initials
            );
            INSERT INTO song_search_literal_fts(song_search_literal_fts, rowid, literal_text)
            VALUES ('delete', old.song_id, old.literal_text);
            INSERT INTO song_search_fts(
                rowid, title_full, title_initials, artist_full, artist_initials,
                album_full, album_initials, album_artist_full, album_artist_initials
            ) VALUES (
                new.song_id, new.title_full, new.title_initials, new.artist_full, new.artist_initials,
                new.album_full, new.album_initials, new.album_artist_full, new.album_artist_initials
            );
            INSERT INTO song_search_literal_fts(rowid, literal_text)
            VALUES (new.song_id, new.literal_text);
        END;
        CREATE TRIGGER IF NOT EXISTS songs_search_fields_au
        AFTER UPDATE OF path, title, artist, artist_names, effective_artist_names, album, album_artist ON songs
        BEGIN
            DELETE FROM song_search_index WHERE song_id = new.id;
            UPDATE song_search_meta SET complete = 0 WHERE id = 1;
        END;
        CREATE TRIGGER IF NOT EXISTS songs_search_ai AFTER INSERT ON songs
        BEGIN
            UPDATE song_search_meta SET complete = 0 WHERE id = 1;
        END;",
    )
    .map_err(|error| error.to_string())?;

    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_song_artists_artist_id ON song_artists(artist_id)",
        [],
    )
    .ok();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS library_folders (
            path TEXT PRIMARY KEY,
            added_at INTEGER
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS sidebar_folders (
            path TEXT PRIMARY KEY,
            added_at INTEGER
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS play_history (
            id INTEGER PRIMARY KEY,
            song_path TEXT NOT NULL,
            played_at INTEGER NOT NULL,
            event TEXT DEFAULT 'play'
        )",
        [],
    )
    .ok();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS statistics_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS global_stats (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            total_play_count INTEGER NOT NULL DEFAULT 0,
            total_play_time_ms INTEGER NOT NULL DEFAULT 0,
            first_played_at TEXT,
            last_played_at TEXT
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS song_stats (
            id INTEGER PRIMARY KEY,
            strict_identity_key TEXT NOT NULL UNIQUE,
            title TEXT,
            artist TEXT,
            album TEXT,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            track_number INTEGER,
            play_count INTEGER NOT NULL DEFAULT 0,
            play_time_ms INTEGER NOT NULL DEFAULT 0,
            full_play_count INTEGER NOT NULL DEFAULT 0,
            skip_count INTEGER NOT NULL DEFAULT 0,
            first_played_at TEXT,
            last_played_at TEXT
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS daily_stats (
            date TEXT PRIMARY KEY,
            play_count INTEGER NOT NULL DEFAULT 0,
            play_time_ms INTEGER NOT NULL DEFAULT 0,
            unique_songs INTEGER NOT NULL DEFAULT 0,
            unique_artists INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS hourly_stats (
            hour INTEGER PRIMARY KEY,
            play_count INTEGER NOT NULL DEFAULT 0,
            play_time_ms INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS daily_unique_song_entries (
            date TEXT NOT NULL,
            song_identity_key TEXT NOT NULL,
            PRIMARY KEY (date, song_identity_key)
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS daily_unique_artist_entries (
            date TEXT NOT NULL,
            artist_key TEXT NOT NULL,
            PRIMARY KEY (date, artist_key)
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS recent_plays (
            id INTEGER PRIMARY KEY,
            recent_dedupe_key TEXT NOT NULL UNIQUE,
            played_at TEXT NOT NULL,
            title TEXT,
            artist TEXT,
            album TEXT,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            listened_ms INTEGER NOT NULL DEFAULT 0,
            is_full_play INTEGER NOT NULL DEFAULT 0,
            is_skip INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS imported_exports_log (
            export_id TEXT PRIMARY KEY,
            imported_at TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_songs_added_at ON songs(added_at)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_songs_album_key ON songs(album_key)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_songs_album_artist ON songs(album_artist)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_play_history_played_at ON play_history(played_at)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_song_stats_play_count ON song_stats(play_count DESC)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_song_stats_play_time_ms ON song_stats(play_time_ms DESC)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_recent_plays_played_at ON recent_plays(played_at DESC)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_songs_remote_source_id ON songs(remote_source_id)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_songs_cue_source_path ON songs(cue_source_path)",
        [],
    )
    .ok();
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_remote_files_source_id ON remote_files(source_id)",
        [],
    )
    .ok();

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
    .map_err(|error| error.to_string())?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_all_view_order_uses_covering_expression_index() {
        let conn = Connection::open_in_memory().expect("open in-memory database");
        ensure_base_schema(&conn).expect("create schema");
        let mut statement = conn
            .prepare(
                "EXPLAIN QUERY PLAN
                 SELECT path FROM songs
                 ORDER BY COALESCE(NULLIF(TRIM(title), ''), path) COLLATE NOCASE ASC,
                          path COLLATE NOCASE ASC
                 LIMIT 128",
            )
            .expect("prepare query plan");
        let plan = statement
            .query_map([], |row| row.get::<_, String>(3))
            .expect("load query plan")
            .filter_map(Result::ok)
            .collect::<Vec<_>>();

        assert!(
            plan.iter()
                .any(|detail| detail.contains("idx_songs_all_view_title")),
            "title index missing from query plan: {plan:?}"
        );
        assert!(
            plan.iter()
                .all(|detail| !detail.contains("USE TEMP B-TREE")),
            "default title order still allocates a temp sort: {plan:?}"
        );
    }
}
