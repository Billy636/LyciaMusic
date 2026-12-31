// music/mod.rs - 模块入口，统一导出

pub mod artist_rules;
pub mod covers;
pub mod cue;
pub mod files;
pub mod folder_moves;
pub mod library;
pub mod scanner;
pub mod scan_settings;
pub mod search;
pub mod sidebar;
pub(crate) mod sorting;
pub mod tags;
pub mod types;
pub mod utils;

// Re-export types
pub use types::*;

// Re-export commands for lib.rs registration
pub use folder_moves::move_folder_to_folder;
pub use covers::{clear_cover_cache, get_song_cover, get_song_cover_thumbnail, run_cache_cleanup};
pub use files::{
    batch_move_music_files, create_folder, delete_folder, delete_music_file, get_song_detail,
    get_song_lyrics, get_song_lyrics_for_edit, get_song_lyrics_source,
    get_song_runtime_metadata, is_directory, move_file_to_folder, move_music_file, save_artist_avatar,
    refresh_song_metadata, save_song_info, save_song_lyrics, show_in_folder,
};
pub use library::{
    add_library_folder, get_folder_children, get_library_album_catalog,
    get_library_album_catalog_by_artist, get_library_artist_catalog, get_library_folders,
    get_library_genre_catalog, get_library_genre_groups,
    get_library_hierarchy, get_library_song_artist_index_keys, get_library_song_labels_for_all_view,
    get_library_song_page,
    get_library_song_path_page_for_all_view, get_library_song_paths_by_album,
    get_library_song_paths_by_artist, get_library_song_paths_by_genre, get_library_song_paths_cached,
    get_library_song_paths_for_all_view, get_library_song_paths_for_folder_view,
    get_library_songs_by_paths, get_library_songs_cached, has_pending_artist_credit_reindex,
    remove_library_folder, scan_library,
};
pub use scanner::{
    get_folder_first_song, parse_audio_files, scan_folder_as_playlists, scan_music_folder,
    scan_music_folder_paths, set_song_artist_credits,
};
pub use artist_rules::preview_artist_rules;
pub use scan_settings::{get_library_scan_settings, set_library_scan_settings};
pub use search::{get_search_index_batch, get_search_index_status, upsert_search_index_batch};
// Deprecated compatibility exports. Keep registered for legacy data/tools only.
pub use sidebar::{
    add_sidebar_folder, get_sidebar_folders, get_sidebar_hierarchy, remove_sidebar_folder,
};
