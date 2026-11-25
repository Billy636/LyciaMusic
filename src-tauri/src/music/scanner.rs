// music/scanner.rs - scan module entrypoint

use super::tags::extract_text_metadata;
use super::types::Song;
use regex::Regex;
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

#[path = "scanner/diff.rs"]
mod diff;
#[path = "scanner/orchestrator.rs"]
mod orchestrator;
#[path = "scanner/parser.rs"]
mod parser;
#[path = "scanner/progress.rs"]
mod progress;
#[path = "scanner/repository.rs"]
mod repository;

pub use orchestrator::{
    get_folder_first_song, parse_audio_files, scan_folder_as_playlists, scan_folder_recursive,
    scan_music_folder, scan_music_folder_paths, scan_single_directory_internal, set_song_artist_credits,
};
pub(crate) use orchestrator::{persist_local_song_edit, scan_single_directory_summary_internal};
pub(crate) use parser::parse_song_from_file;
pub(crate) use parser::parse_audio_files_internal;
pub(crate) use repository::apply_scan_changes;

pub(super) static LOCAL_METADATA_WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(super) const VARIOUS_ARTISTS: &str = "Various Artists";
pub(super) const VARIOUS_ARTISTS_THRESHOLD: usize = 5;
pub(super) const PROGRESS_EMIT_INTERVAL_MS: u64 = 200;
pub(super) const DB_PROGRESS_BATCH: usize = 100;
pub(super) const LIBRARY_SCAN_PROGRESS_EVENT: &str = "library-scan-progress";
pub(super) const LIBRARY_SCAN_BATCH_EVENT: &str = "library-scan-batch";

pub(super) const UNKNOWN_ARTIST: &str = "未知歌手";
pub(super) const UNKNOWN_ALBUM: &str = "未知专辑";

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct ScanOptions {
    pub(crate) minimum_duration_seconds: u32,
    pub(crate) force_metadata_refresh: bool,
    pub(crate) artist_credits_only: bool,
}

impl ScanOptions {
    pub(crate) fn from_minimum_duration_seconds(value: Option<u32>) -> Self {
        Self {
            minimum_duration_seconds: value.unwrap_or(0),
            ..Self::default()
        }
    }
}

pub(super) fn clamp_i64_to_u32(v: i64) -> u32 {
    if v <= 0 {
        0
    } else if v > u32::MAX as i64 {
        u32::MAX
    } else {
        v as u32
    }
}

pub(super) fn i64_to_u64_opt(v: Option<i64>) -> Option<u64> {
    v.filter(|value| *value >= 0).map(|value| value as u64)
}

pub(super) fn i64_to_u8_opt(v: Option<i64>) -> Option<u8> {
    v.filter(|value| *value >= 0 && *value <= u8::MAX as i64)
        .map(|value| value as u8)
}

pub(super) fn u64_to_i64_saturated(v: u64) -> i64 {
    if v > i64::MAX as u64 {
        i64::MAX
    } else {
        v as i64
    }
}

pub(super) fn u64_opt_to_i64_saturated(v: Option<u64>) -> Option<i64> {
    v.map(u64_to_i64_saturated)
}

pub(super) fn deserialize_string_list(raw: Option<String>) -> Vec<String> {
    raw.and_then(|value| serde_json::from_str::<Vec<String>>(&value).ok())
        .unwrap_or_default()
}

pub(super) fn serialize_string_list(values: &[String]) -> Result<String, String> {
    serde_json::to_string(values).map_err(|error| error.to_string())
}

pub(super) fn i64_to_bool(v: Option<i64>) -> bool {
    v.unwrap_or(0) != 0
}

pub(super) fn is_missing_text(value: &str, placeholder: &str) -> bool {
    let trimmed = value.trim();
    trimmed.is_empty() || trimmed == placeholder
}

fn pick_tag_value(current: &str, candidate: Option<&str>, placeholder: &str) -> Option<String> {
    if !is_missing_text(current, placeholder) {
        return None;
    }

    candidate
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
}

fn pick_optional_tag_value(current: &str, candidate: Option<&str>) -> Option<String> {
    if !current.trim().is_empty() {
        return None;
    }

    candidate
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
}

fn artist_split_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"(?i)[;；、]|\s+/\s+|\s+(?:feat|ft)\.?\s+").expect("artist split regex")
    })
}

pub(super) fn split_artist_names(artist: &str) -> Vec<String> {
    split_artist_credit(artist, false)
}

fn split_artist_credit(artist: &str, split_unspaced_slash: bool) -> Vec<String> {
    let parts = artist_split_regex().split(artist);
    let mut names = if split_unspaced_slash {
        normalize_artist_names(parts.flat_map(|part| part.split('/')))
    } else {
        normalize_artist_names(parts)
    };
    if names.is_empty() && !artist.trim().is_empty() {
        names.push(artist.trim().to_owned());
    }
    names
}

pub(super) fn normalize_artist_names<'a>(parts: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    parts
        .into_iter()
        .map(str::trim)
        .filter(|name| !name.is_empty() && seen.insert(name.to_lowercase()))
        .map(ToOwned::to_owned)
        .collect()
}

pub(super) fn resolve_song_artist_names(song: &Song, split_unspaced_slash: bool) -> Vec<String> {
    song.artist_credit_override
        .as_ref()
        .or_else(|| {
            song.tagged_artist_names
                .as_ref()
                .filter(|names| !names.is_empty())
        })
        .cloned()
        .unwrap_or_else(|| split_artist_credit(&song.artist, split_unspaced_slash))
}

pub(super) fn primary_artist_name(song: &Song) -> String {
    song.artist_names
        .first()
        .cloned()
        .unwrap_or_else(|| song.artist.clone())
}

pub(crate) fn get_song_single_valid_artist(song: &Song) -> Option<String> {
    let names = if song.artist_names.is_empty() {
        vec![UNKNOWN_ARTIST.to_string()]
    } else {
        song.artist_names.clone()
    };

    if names.len() != 1 {
        return None;
    }

    let artist_name = names[0].trim();
    if artist_name.is_empty()
        || artist_name.eq_ignore_ascii_case(UNKNOWN_ARTIST)
        || artist_name.eq_ignore_ascii_case("Unknown Artist")
        || artist_name.eq_ignore_ascii_case("Unknown")
        || artist_name.eq_ignore_ascii_case(VARIOUS_ARTISTS)
    {
        return None;
    }

    Some(artist_name.to_string())
}

pub(super) fn normalize_album_key_part(value: &str, fallback: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        fallback.to_ascii_lowercase()
    } else {
        trimmed.to_ascii_lowercase()
    }
}

pub(super) fn build_album_key(album: &str, album_artist: &str) -> String {
    format!(
        "{}::{}",
        normalize_album_key_part(album, UNKNOWN_ALBUM),
        normalize_album_key_part(album_artist, VARIOUS_ARTISTS)
    )
}

pub(super) fn fill_text_fields_from_tags(
    tagged_file: &impl lofty::file::TaggedFileExt,
    artist: &mut String,
    album: &mut String,
    title: &mut String,
    album_artist: &mut String,
) -> Vec<String> {
    let metadata = extract_text_metadata(tagged_file);

    if let Some(value) = pick_tag_value(artist, metadata.artist.as_deref(), UNKNOWN_ARTIST) {
        *artist = value;
    }

    if let Some(value) = pick_tag_value(album, metadata.album.as_deref(), UNKNOWN_ALBUM) {
        *album = value;
    }

    if let Some(value) = pick_optional_tag_value(title, metadata.title.as_deref()) {
        *title = value;
    }

    if let Some(value) = pick_optional_tag_value(album_artist, metadata.album_artist.as_deref()) {
        *album_artist = value;
    }
    normalize_artist_names(metadata.artist_names.iter().map(String::as_str))
}

#[cfg(test)]
mod tests {
    use super::diff::{collect_scan_diff, DbSongSnapshot};
    use super::orchestrator::scan_single_directory_summary_internal;
    use super::parser::{
        preferred_parse_workers_for_available, song_identity_missing, song_metadata_incomplete,
    };
    use super::repository::{apply_scan_changes, scan_change_chunk_size};
    use super::ScanOptions;
    use crate::music::types::Song;
    use crate::music::utils::normalize_path;
    use rusqlite::{params, Connection};
    use std::collections::HashMap;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_song(path: &str) -> Song {
        Song {
            id: None,
            artist_avatar_bytes: None,
            name: PathBuf::from(path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.to_string()),
            title: "Demo".to_string(),
            path: path.to_string(),
            artist: "Artist".to_string(),
            artist_names: vec!["Artist".to_string()],
            effective_artist_names: vec!["Artist".to_string()],
            tagged_artist_names: Some(Vec::new()),
            tagged_album_artist: None,
            artist_credit_override: None,
            album: "Album".to_string(),
            album_artist: "Artist".to_string(),
            album_key: "album::artist".to_string(),
            is_various_artists_album: false,
            collapse_artist_credits: false,
            duration: 180,
            cover_thumb_path: Some("C:/covers/demo_thumb_150.jpg".to_string()),
            bitrate: 320,
            sample_rate: 48_000,
            bit_depth: Some(24),
            format: "flac".to_string(),
            container: Some("flac".to_string()),
            codec: Some("flac".to_string()),
            file_size: 1024,
            track_number: None,
            disc_number: None,
            added_at: Some(1),
            file_modified_at: Some(10),
            cue_source_path: None,
            cue_start_offset: None,
            cue_end_offset: None,
            comment: None,
            genre: Some(String::new()),
            artist_avatar_path: None,
        }
    }

    fn setup_test_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.pragma_update(None, "foreign_keys", "ON")
            .expect("enable foreign keys");
        conn.execute_batch(
            "
            CREATE TABLE songs (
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
                cue_source_path TEXT,
                cue_start_offset INTEGER,
                cue_end_offset INTEGER,
                comment TEXT,
                genre TEXT
            );
            CREATE TABLE artists (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                avatar_path TEXT
            );
            CREATE TABLE song_artists (
                song_id INTEGER NOT NULL,
                artist_id INTEGER NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (song_id, artist_id),
                FOREIGN KEY(song_id) REFERENCES songs(id) ON DELETE CASCADE,
                FOREIGN KEY(artist_id) REFERENCES artists(id) ON DELETE CASCADE
            );
            CREATE INDEX idx_song_artists_artist_id ON song_artists(artist_id);
            ",
        )
        .expect("create scanner test schema");
        conn
    }

    fn create_empty_temp_dir() -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("lycia_scanner_test_{unique}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn parse_workers_return_one_for_single_task() {
        assert_eq!(preferred_parse_workers_for_available(1, 32), 1);
    }

    #[test]
    fn parse_workers_use_at_most_half_of_smaller_cpus() {
        assert_eq!(preferred_parse_workers_for_available(10, 8), 4);
        assert_eq!(preferred_parse_workers_for_available(10, 4), 2);
        assert_eq!(preferred_parse_workers_for_available(10, 2), 1);
    }

    #[test]
    fn parse_workers_cap_large_cpu_scans_to_eight_workers() {
        assert_eq!(preferred_parse_workers_for_available(32, 16), 8);
        assert_eq!(preferred_parse_workers_for_available(32, 24), 8);
    }

    #[test]
    fn parse_workers_never_exceed_task_count() {
        assert_eq!(preferred_parse_workers_for_available(3, 16), 3);
    }

    #[test]
    fn summary_scan_returns_count_without_a_song_result_vector() {
        let temp_dir = create_empty_temp_dir();
        let count = scan_single_directory_summary_internal(
            temp_dir.to_string_lossy().into_owned(),
            Arc::new(Mutex::new(setup_test_db())),
            None,
            1,
            1,
            ScanOptions::default(),
        )
        .expect("scan summary");

        assert_eq!(count, 0);
        fs::remove_dir_all(temp_dir).expect("remove temp dir");
    }

    #[test]
    fn flags_incomplete_or_identity_less_songs_for_rescan() {
        let mut song = make_song("/music/demo.flac");
        assert!(!song_metadata_incomplete(&song));
        assert!(!song_identity_missing(&song));

        song.title.clear();
        assert!(song_metadata_incomplete(&song));

        song = make_song("/music/demo.flac");
        song.format.clear();
        song.container = None;
        assert!(song_identity_missing(&song));
    }

    #[test]
    fn collect_scan_diff_marks_missing_disk_songs_for_deletion() {
        let temp_dir = create_empty_temp_dir();
        let stale_path = temp_dir.join("stale.flac");
        let normalized_folder = temp_dir.to_string_lossy().replace('\\', "/");
        let normalized_song_path = stale_path.to_string_lossy().replace('\\', "/");
        let mut db_snapshot = HashMap::new();
        db_snapshot.insert(
            normalized_song_path.clone(),
            DbSongSnapshot {
                song: make_song(&normalized_song_path),
                file_modified_at: Some(10),
                file_size: 1024,
            },
        );

        let diff = collect_scan_diff(
            &normalized_folder,
            db_snapshot,
            None,
            ScanOptions::default(),
        )
        .expect("collect diff");

        assert_eq!(diff.songs.len(), 0);
        assert_eq!(diff.to_add.len(), 0);
        assert_eq!(diff.to_update.len(), 0);
        assert_eq!(diff.to_delete, vec![normalized_song_path]);
        assert!(!diff.has_disk_songs);

        fs::remove_dir_all(temp_dir).expect("remove temp dir");
    }

    #[test]
    fn collect_scan_diff_deletes_existing_songs_below_minimum_duration() {
        let temp_dir = create_empty_temp_dir();
        let short_path = temp_dir.join("short.flac");
        fs::write(&short_path, b"fake flac").expect("write short audio placeholder");

        let normalized_folder = normalize_path(&temp_dir.to_string_lossy());
        let normalized_song_path = normalize_path(&short_path.to_string_lossy());
        let metadata = fs::metadata(&short_path).expect("read placeholder metadata");
        let disk_mtime = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs() as i64);

        let mut short_song = make_song(&normalized_song_path);
        short_song.duration = 4;
        short_song.file_size = metadata.len();
        short_song.file_modified_at = disk_mtime.map(|value| value as u64);

        let mut db_snapshot = HashMap::new();
        db_snapshot.insert(
            normalized_song_path.clone(),
            DbSongSnapshot {
                song: short_song,
                file_modified_at: disk_mtime,
                file_size: metadata.len() as i64,
            },
        );

        let diff = collect_scan_diff(
            &normalized_folder,
            db_snapshot,
            None,
            ScanOptions {
                minimum_duration_seconds: 10,
                ..ScanOptions::default()
            },
        )
        .expect("collect diff");

        assert!(diff.songs.is_empty());
        assert!(diff.to_add.is_empty());
        assert!(diff.to_update.is_empty());
        assert_eq!(diff.to_delete, vec![normalized_song_path]);
        assert!(diff.has_disk_songs);

        fs::remove_dir_all(temp_dir).expect("remove temp dir");
    }

    #[test]
    fn collect_scan_diff_handles_cue_tracks_after_filtering_referenced_audio() {
        let temp_dir = create_empty_temp_dir();
        let audio_path = temp_dir.join("album.flac");
        let cue_path = temp_dir.join("album.cue");
        let normalized_folder = temp_dir.to_string_lossy().to_string();

        fs::write(&audio_path, b"fake flac").expect("write referenced audio");
        fs::write(
            &cue_path,
            concat!(
                "TITLE \"Cue Album\"\n",
                "PERFORMER \"Cue Artist\"\n",
                "FILE \"album.flac\" WAVE\n",
                "  TRACK 01 AUDIO\n",
                "    TITLE \"First\"\n",
                "    INDEX 01 00:00:00\n",
                "  TRACK 02 AUDIO\n",
                "    TITLE \"Second\"\n",
                "    INDEX 01 03:00:00\n",
            ),
        )
        .expect("write cue");

        let diff = collect_scan_diff(
            &normalized_folder,
            HashMap::new(),
            None,
            ScanOptions::default(),
        )
        .expect("collect diff");

        assert_eq!(diff.songs.len(), 2);
        assert_eq!(diff.to_add.len(), 2);
        assert!(diff.songs.iter().all(|song| song.path.contains("::track")));

        fs::remove_dir_all(temp_dir).expect("remove temp dir");
    }

    #[test]
    fn apply_scan_changes_writes_and_syncs_artist_relations() {
        let mut conn = setup_test_db();
        let added_song = make_song("/music/first.flac");

        apply_scan_changes(&mut conn, &[added_song.clone()], &[], &[], None).expect("insert batch");

        let inserted_title: String = conn
            .query_row(
                "SELECT title FROM songs WHERE path = ?1",
                params![added_song.path],
                |row| row.get(0),
            )
            .expect("read inserted song");
        let inserted_artist_links: i64 = conn
            .query_row("SELECT COUNT(*) FROM song_artists", [], |row| row.get(0))
            .expect("count artist links after insert");
        assert_eq!(inserted_title, "Demo");
        assert_eq!(inserted_artist_links, 1);

        let mut updated_song = added_song.clone();
        updated_song.title = "Updated Demo".to_string();
        updated_song.artist = "Updated Artist".to_string();
        updated_song.artist_names = vec!["Updated Artist".to_string(), "Guest".to_string()];
        updated_song.effective_artist_names = updated_song.artist_names.clone();
        updated_song.album_artist = "Updated Artist".to_string();
        updated_song.album_key = "album::updated artist".to_string();

        apply_scan_changes(&mut conn, &[], &[updated_song.clone()], &[], None)
            .expect("update batch");

        let updated_title: String = conn
            .query_row(
                "SELECT title FROM songs WHERE path = ?1",
                params![updated_song.path],
                |row| row.get(0),
            )
            .expect("read updated song");
        let linked_artist_names: Vec<String> = conn
            .prepare(
                "SELECT artists.name
                 FROM song_artists
                 JOIN artists ON artists.id = song_artists.artist_id
                 ORDER BY song_artists.sort_order ASC",
            )
            .expect("prepare artist query")
            .query_map([], |row| row.get::<_, String>(0))
            .expect("query artist links")
            .filter_map(Result::ok)
            .collect();
        assert_eq!(updated_title, "Updated Demo");
        assert_eq!(
            linked_artist_names,
            vec!["Updated Artist".to_string(), "Guest".to_string()]
        );

        apply_scan_changes(
            &mut conn,
            &[],
            &[],
            std::slice::from_ref(&updated_song.path),
            None,
        )
        .expect("delete batch");

        let remaining_songs: i64 = conn
            .query_row("SELECT COUNT(*) FROM songs", [], |row| row.get(0))
            .expect("count songs after delete");
        let remaining_artists: i64 = conn
            .query_row("SELECT COUNT(*) FROM artists", [], |row| row.get(0))
            .expect("count artists after delete");
        let remaining_links: i64 = conn
            .query_row("SELECT COUNT(*) FROM song_artists", [], |row| row.get(0))
            .expect("count links after delete");
        assert_eq!(remaining_songs, 0);
        assert_eq!(remaining_artists, 0);
        assert_eq!(remaining_links, 0);
    }

    #[test]
    fn large_import_chunk_size_stays_under_sqlite_variable_limit() {
        assert!(scan_change_chunk_size(0, 6000) <= 999);
    }

    #[test]
    fn split_artist_names_chinese_enumeration_comma() {
        let names = super::split_artist_names("周杰伦、林俊杰、王力宏");
        assert_eq!(names, vec!["周杰伦", "林俊杰", "王力宏"]);
    }

    #[test]
    fn split_artist_names_mixed_separators_with_chinese_comma() {
        let names = super::split_artist_names("歌手A、歌手B & 歌手C");
        assert_eq!(names, vec!["歌手A", "歌手B & 歌手C"]);
    }

    #[test]
    fn split_artist_names_chinese_comma_with_spaces() {
        let names = super::split_artist_names("アーティスト1 、 アーティスト2");
        assert_eq!(names, vec!["アーティスト1", "アーティスト2"]);
    }

    #[test]
    fn split_artist_names_only_uses_unambiguous_separators() {
        let names = super::split_artist_names("Artist A, Artist B & Artist C");
        assert_eq!(names, vec!["Artist A, Artist B & Artist C"]);

        let names = super::split_artist_names("Artist A; Artist B");
        assert_eq!(names, vec!["Artist A", "Artist B"]);

        let names = super::split_artist_names("Artist A / Artist B");
        assert_eq!(names, vec!["Artist A", "Artist B"]);

        let names = super::split_artist_names("Artist A feat. Artist B");
        assert_eq!(names, vec!["Artist A", "Artist B"]);

        let names = super::split_artist_names("Artist A with Artist B");
        assert_eq!(names, vec!["Artist A with Artist B"]);
    }

    #[test]
    fn split_artist_names_deduplicates_chinese_comma_separated() {
        let names = super::split_artist_names("周杰伦、周杰伦、林俊杰");
        assert_eq!(names, vec!["周杰伦", "林俊杰"]);
    }

    #[test]
    fn split_artist_names_single_artist_without_separator() {
        let names = super::split_artist_names("周杰伦");
        assert_eq!(names, vec!["周杰伦"]);
    }

    // 最小真实可解码的 1x1 透明 PNG 图片数据 (真实为 68 字节)
    const MINIMAL_PNG: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0B, 0x49, 0x44, 0x41, 0x54, 0x78, 0xDA, 0x63, 0x60,
        0x00, 0x02, 0x00, 0x00, 0x05, 0x00, 0x01, 0xE7, 0x2A, 0x24, 0x8C, 0x00, 0x00, 0x00, 0x00,
        0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn test_single_and_multi_artist_filtering() {
        // 复用 make_song
        let mut song_single = make_song("/music/test.flac");
        song_single.artist_names = vec!["周杰伦".to_string()];
        assert_eq!(
            super::get_song_single_valid_artist(&song_single),
            Some("周杰伦".to_string())
        );

        let mut song_multi = make_song("/music/test.flac");
        song_multi.artist_names = vec!["周杰伦".to_string(), "方文山".to_string()];
        assert!(super::get_song_single_valid_artist(&song_multi).is_none());

        let mut song_unknown = make_song("/music/test.flac");
        song_unknown.artist_names = vec!["未知歌手".to_string()];
        assert!(super::get_song_single_valid_artist(&song_unknown).is_none());
    }

    #[test]
    fn test_avatar_format_validation() {
        // 复用 create_empty_temp_dir
        let temp_dir = create_empty_temp_dir();

        // 真实 PNG 格式保存
        let path = crate::music::covers::save_artist_avatar_auto(MINIMAL_PNG, &temp_dir);
        assert!(path.is_some());
        assert!(path.unwrap().ends_with(".png"));

        // 未知格式跳过
        let raw_bytes = vec![0x11, 0x22, 0x33, 0x44];
        let path = crate::music::covers::save_artist_avatar_auto(&raw_bytes, &temp_dir);
        assert!(path.is_none());

        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_db_avatar_no_override() {
        // 复用 setup_test_db
        let mut conn = setup_test_db();
        let mut song = make_song("/music/test.flac");
        song.artist_names = vec!["周杰伦".to_string()];
        song.artist_avatar_path = Some("/cache/avatar.jpg".to_string());

        // 首次写入
        super::apply_scan_changes(&mut conn, &[song.clone()], &[], &[], None).unwrap();
        let db_path: Option<String> = conn
            .query_row(
                "SELECT avatar_path FROM artists WHERE name = '周杰伦'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(db_path, Some("/cache/avatar.jpg".to_string()));

        // 已有头像不覆盖验证
        let mut song_new = song.clone();
        song_new.artist_avatar_path = Some("/cache/new_avatar.jpg".to_string());
        super::apply_scan_changes(&mut conn, &[], &[song_new], &[], None).unwrap();

        let db_path_after: Option<String> = conn
            .query_row(
                "SELECT avatar_path FROM artists WHERE name = '周杰伦'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(db_path_after, Some("/cache/avatar.jpg".to_string()));
    }

    #[test]
    fn collect_scan_diff_ignores_dot_prefixed_directories() {
        let temp_dir = create_empty_temp_dir();
        let normalized_folder = temp_dir.to_string_lossy().replace('\\', "/");

        let song_dir = temp_dir.join("normal_dir");
        fs::create_dir_all(&song_dir).unwrap();
        fs::write(song_dir.join("album.flac"), b"fake flac content").unwrap();
        fs::write(
            song_dir.join("album.cue"),
            concat!(
                "TITLE \"Visible Album\"\n",
                "PERFORMER \"Visible Artist\"\n",
                "FILE \"album.flac\" WAVE\n",
                "  TRACK 01 AUDIO\n",
                "    TITLE \"Visible Track\"\n",
                "    INDEX 01 00:00:00\n",
            ),
        )
        .unwrap();

        let dot_dir = temp_dir.join(".fnsync_temp_dir");
        fs::create_dir_all(&dot_dir).unwrap();
        fs::write(dot_dir.join("ignored.flac"), b"fake flac content").unwrap();
        fs::write(
            dot_dir.join("ignored.cue"),
            concat!(
                "TITLE \"Hidden Album\"\n",
                "PERFORMER \"Hidden Artist\"\n",
                "FILE \"ignored.flac\" WAVE\n",
                "  TRACK 01 AUDIO\n",
                "    TITLE \"Hidden Track\"\n",
                "    INDEX 01 00:00:00\n",
            ),
        )
        .unwrap();

        let diff = collect_scan_diff(
            &normalized_folder,
            HashMap::new(),
            None,
            ScanOptions::default(),
        )
        .expect("collect diff");

        assert!(diff.has_disk_songs);
        assert_eq!(diff.songs.len(), 1);
        assert_eq!(diff.to_add.len(), 1);
        assert!(diff
            .to_add
            .iter()
            .all(|song| !song.path.contains(".fnsync_temp_dir")));
        assert!(diff.to_add[0].path.contains("normal_dir"));
        assert!(diff.to_add[0].path.contains("album.cue::track01"));

        fs::remove_dir_all(temp_dir).expect("remove temp dir");
    }

    #[test]
    fn scan_inaccessible_directory_retains_db_songs_without_deleting() {
        let mut conn = setup_test_db();
        let inaccessible_folder = normalize_path("Z:/LockedBitLockerDrive/Music");

        let mut existing_song = make_song(&normalize_path("Z:/LockedBitLockerDrive/Music/song.flac"));
        existing_song.id = None;
        apply_scan_changes(&mut conn, &[existing_song], &[], &[], None).expect("insert existing song");

        let song_count_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM songs", [], |row| row.get(0))
            .expect("count songs before scan");
        assert_eq!(song_count_before, 1);

        let scanned_count = scan_single_directory_summary_internal(
            inaccessible_folder,
            Arc::new(Mutex::new(conn)),
            None,
            1,
            1,
            ScanOptions::default(),
        )
        .expect("inaccessible scan should return Ok with retained count");

        assert_eq!(scanned_count, 1);
    }

    #[test]
    fn scan_folder_recursive_retains_inaccessible_root_node() {
        let mut conn = setup_test_db();
        let inaccessible_path = PathBuf::from(normalize_path("Z:/LockedBitLockerDrive/Music"));

        let mut song = make_song(&normalize_path("Z:/LockedBitLockerDrive/Music/test.flac"));
        song.id = None;
        apply_scan_changes(&mut conn, &[song], &[], &[], None).expect("insert song");

        let root_node = super::orchestrator::scan_folder_recursive(inaccessible_path, 0, 1, &conn);
        assert!(root_node.is_some());
        let node = root_node.unwrap();
        assert_eq!(node.song_count, 1);
        assert_eq!(node.child_count, 0);
        assert!(node.children.is_empty());
    }
}
