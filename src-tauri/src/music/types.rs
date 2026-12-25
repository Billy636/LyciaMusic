// music/types.rs - 数据结构定义

use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

pub const THUMBNAIL_IMAGE_CONCURRENCY_LIMIT: usize = 2;
pub const FULL_COVER_IMAGE_CONCURRENCY_LIMIT: usize = 2;

/// 缩略图并发控制状态
pub struct ThumbnailImageConcurrencyLimit(pub Semaphore);

/// 高清封面并发控制状态
pub struct FullCoverImageConcurrencyLimit(pub Semaphore);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cover_image_concurrency_is_split_between_thumbnail_and_full_cover() {
        assert_eq!(THUMBNAIL_IMAGE_CONCURRENCY_LIMIT, 2);
        assert_eq!(FULL_COVER_IMAGE_CONCURRENCY_LIMIT, 2);

        let _thumbnail_limit =
            ThumbnailImageConcurrencyLimit(Semaphore::new(THUMBNAIL_IMAGE_CONCURRENCY_LIMIT));
        let _full_cover_limit =
            FullCoverImageConcurrencyLimit(Semaphore::new(FULL_COVER_IMAGE_CONCURRENCY_LIMIT));
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Song {
    pub id: Option<i64>, // 数据库主键 (新增用于行为统计关联)
    #[serde(skip)]
    pub artist_avatar_bytes: Option<Vec<u8>>,
    #[serde(skip)]
    pub artist_avatar_path: Option<String>,
    pub name: String,
    pub title: String,
    pub path: String,
    pub artist: String,
    pub artist_names: Vec<String>,
    pub effective_artist_names: Vec<String>,
    /// None identifies a stored record that predates native multi-value artist parsing.
    #[serde(skip)]
    pub tagged_artist_names: Option<Vec<String>>,
    #[serde(skip)]
    pub tagged_album_artist: Option<String>,
    #[serde(skip)]
    pub artist_credit_override: Option<Vec<String>>,
    pub album: String,
    pub album_artist: String,
    pub album_key: String,
    pub is_various_artists_album: bool,
    pub collapse_artist_credits: bool,
    pub duration: u32,
    pub cover_thumb_path: Option<String>,
    pub bitrate: u32,
    pub sample_rate: u32,
    pub bit_depth: Option<u8>,
    pub format: String,
    pub container: Option<String>,
    pub codec: Option<String>,
    pub file_size: u64,
    pub track_number: Option<String>,
    pub disc_number: Option<String>,
    pub added_at: Option<u64>,
    pub file_modified_at: Option<u64>,
    pub cue_source_path: Option<String>,
    pub cue_start_offset: Option<u32>,
    pub cue_end_offset: Option<u32>,
    pub comment: Option<String>,
    // None 表示尚未随扫描回填（数据库中为 NULL）；Some("") 表示确认无流派标签。
    pub genre: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SongInfoEditPayload {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub track_number: Option<String>,
    pub disc_number: Option<String>,
    pub year: Option<String>,
    pub cover_path: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SaveSongInfoResponse {
    pub song: Song,
    pub detail: SongDetail,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub related_songs: Vec<Song>,
}

#[derive(Serialize, Clone, Debug)]
pub struct LibrarySong {
    pub name: String,
    pub title: String,
    pub path: String,
    pub artist: String,
    pub artist_names: Vec<String>,
    pub effective_artist_names: Vec<String>,
    pub album: String,
    pub album_artist: String,
    pub album_key: String,
    pub is_various_artists_album: bool,
    pub collapse_artist_credits: bool,
    pub duration: u32,
    pub cover_thumb_path: Option<String>,
    pub bitrate: u32,
    pub sample_rate: u32,
    pub bit_depth: Option<u8>,
    pub format: String,
    pub track_number: Option<String>,
    pub disc_number: Option<String>,
    pub added_at: Option<u64>,
    pub file_modified_at: Option<u64>,
    pub source_type: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct LibrarySongPage {
    pub total: u64,
    pub offset: u32,
    pub rows: Vec<LibrarySong>,
}

#[derive(Serialize, Clone, Debug)]
pub struct LibrarySongPathPage {
    pub total: u64,
    pub offset: u32,
    pub paths: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct LibrarySongLabel {
    pub path: String,
    pub label: String,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct SongRuntimeMetadata {
    pub id: Option<i64>,
    pub remote_source_id: Option<String>,
    pub cue_source_path: Option<String>,
    pub cue_start_offset: Option<u32>,
    pub cue_end_offset: Option<u32>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct SongDetail {
    pub path: String,
    pub genre: Option<String>,
    pub year: Option<String>,
    pub track_number: Option<String>,
    pub disc_number: Option<String>,
    pub comment: Option<String>,
    pub container: Option<String>,
    pub codec: Option<String>,
    pub file_size: Option<u64>,
    pub bitrate: Option<u32>,
    pub sample_rate: Option<u32>,
    pub bit_depth: Option<u8>,
    pub format: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LyricsStorageSource {
    Embedded,
    Sidecar,
    Empty,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SongLyricsForEdit {
    pub lyrics: String,
    pub source: LyricsStorageSource,
    pub source_path: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ArtistCatalogItem {
    pub id: i64,
    pub name: String,
    pub count: u32,
    pub first_song_path: String,
    pub avatar_path: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SaveArtistAvatarResponse {
    pub artist_id: i64,
    pub avatar_path: String,
    pub task_id: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteTagsProgressPayload {
    pub task_id: String,
    pub artist_id: i64,
    pub current: usize,
    pub total: usize,
    pub success_count: usize,
    pub failure_count: usize,
    pub skipped_count: usize,
    pub skipped_multi_artist: usize,
    pub skipped_remote: usize,
    pub skipped_cue: usize,
    pub skipped_readonly: usize,
    pub skipped_missing: usize,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AlbumCatalogItem {
    pub key: String,
    pub name: String,
    pub count: u32,
    pub artist: String,
    pub first_song_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_path: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GenreCatalogItem {
    pub name: String,
    pub song_count: u32,
    pub artist_count: u32,
    pub album_count: u32,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GenreArtistItem {
    pub name: String,
    pub count: u32,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GenreGroups {
    pub albums: Vec<AlbumCatalogItem>,
    pub artists: Vec<GenreArtistItem>,
}

#[derive(Serialize)]
pub struct GeneratedFolder {
    pub name: String,
    pub path: String,
    pub songs: Vec<Song>,
}

#[derive(Serialize, Clone, Debug)]
pub struct FolderNode {
    pub name: String,
    pub path: String,
    pub children: Vec<FolderNode>,
    pub child_count: usize,
    pub children_loaded: bool,
    pub song_count: usize,
    pub cover_song_path: Option<String>,
    pub is_expanded: bool,
}

#[derive(Serialize)]
pub struct LibraryFolder {
    pub path: String,
    pub song_count: usize,
    pub locked: bool,
}
