import type { Channel } from '@tauri-apps/api/core';
import type {
  AlbumCatalogItem,
  ArtistCatalogItem,
  FolderNode,
  GenreCatalogItem,
  GenreGroups,
  LibraryFolder,
  ArtistRules,
  LibraryScanSettings,
  LibraryScanSource,
  LibrarySong,
  LibrarySongLabel,
  LibrarySongPage,
  LibrarySongPathPage,
  SearchIndexEntry,
  SearchIndexSource,
  SearchIndexStatus,
  RecentAlbumCatalogItem,
  RecentPlaylistCatalogItem,
  RemoteConnectionResult,
  RemoteCacheUsage,
  RemoteFileEntry,
  RemoteSource,
  RemoteSourceInput,
  RemoteSyncResult,
  Song,
  SongDetail,
  SongRuntimeMetadata,
  SaveArtistAvatarResponse,
} from '../../types';
import type { AudioOutputMode } from '../../types';
import type { SourceInput, SourceDocument, SourceTrack, TrackMatch, FileBinding, MatchFields } from '../../features/playlistImport/types';
import type { LocalSortMode } from '../storage/playerStorage';
import type {
  DuplicateDeleteGroup,
  DuplicateDeleteResult,
  DuplicateScanResult,
} from '../../features/duplicates/types';

export interface DataStorageInfo {
  path: string;
  webviewPath: string;
  portable: boolean;
  pendingPath: string | null;
  warning: string | null;
  pathMappings: [string, string][];
}

export interface AudioDevice {
  id: string;
  name: string;
}

export interface AudioOutputStatus {
  selected_device_id: string | null;
  active_device_name: string | null;
  follows_system_default: boolean;
  requested_output_mode: AudioOutputMode;
  active_output_mode: AudioOutputMode;
  fallback_reason: string | null;
}

export interface MovedMusicFilePath {
  old_path: string;
  new_path: string;
}

export interface BatchMoveMusicFilesResult {
  moved_paths: MovedMusicFilePath[];
}

export interface ToolboxPreviewConfig {
  template: string;
  recursive?: boolean;
  manual_names?: Record<string, string>;
  remove_track_prefix: boolean;
  remove_source_prefix: boolean;
  replace_underscore: boolean;
  collapse_spaces: boolean;
  /** 重名/占用冲突时自动追加 (2)、(3) 序号后缀 */
  resolve_conflicts: boolean;
}

export type ToolboxConflictReason = 'duplicate' | 'occupied';

export interface ToolboxPreviewItem {
  original_path: string;
  original_name: string;
  cleaned_name: string;
  tag_name: string | null;
  missing_fields: string[];
  final_name: string;
  will_change: boolean;
  conflict: boolean;
  conflict_reason: ToolboxConflictReason | null;
}

export interface RenameOperation {
  original_path: string;
  new_name: string;
}

export interface RenameFailure {
  original_path: string;
  new_name: string;
  error: string;
}

export interface RenameApplyResult {
  success_count: number;
  failures: RenameFailure[];
  undo_token?: string | null;
  sidecar_count?: number;
  moved_paths?: MovedMusicFilePath[];
}

export type LyricsStorageSource = 'embedded' | 'sidecar' | 'empty';

export interface SongLyricsSource {
  rawLyrics: string;
  sourceFormat: 'ttml' | 'yrc' | 'qrc' | 'lys' | 'lrc' | 'txt' | null;
  sourcePath: string | null;
}

export interface SongLyricsForEdit {
  lyrics: string;
  source: LyricsStorageSource;
  sourcePath: string | null;
}

export interface SongInfoEditPayload {
  title: string;
  artist: string;
  album: string;
  trackNumber: string | null;
  discNumber: string | null;
  year: string | null;
  coverPath: string | null;
}

export interface SaveSongInfoResponse {
  song: Song;
  detail: SongDetail;
  relatedSongs?: Song[];
}

export interface RecentHistoryRecord {
  songPath: string;
  playedAt: number;
}

export interface RecentHistoryImportRecord {
  songPath: string;
  playedAt: number;
}

export interface StatisticsExportResult {
  filePath: string;
  exportId: string;
  exportedAt: string;
}

export interface StatisticsImportPreview {
  version: number;
  exportedAt: string;
  appVersion: string;
  exportId: string;
  songStatsCount: number;
  dailyStatsCount: number;
  recentPlaysCount: number;
  matchedSongCount: number;
  unmatchedSongCount: number;
  duplicateImportDetected: boolean;
}

export interface StatisticsImportResult {
  mode: 'overwrite' | 'merge';
  matchedSongCount: number;
  unmatchedSongCount: number;
  mergedSongCount: number;
  importedRecentPlaysCount: number;
  duplicateImportSkipped: boolean;
}

export interface LoudnessRecord {
  songId: number;
  songPath: string;
  loudnessLufs: number | null;
  estimatedLoudnessLufs: number | null;
  samplePeak: number | null;
  truePeak: number | null;
  tagTrackGainDb: number | null;
  tagTrackPeak: number | null;
  tagAlbumGainDb: number | null;
  tagAlbumPeak: number | null;
  tagR128TrackGainDb: number | null;
  tagR128AlbumGainDb: number | null;
  fileSize: number;
  fileModifiedAt: number;
  scanSource: string;
  analyzerName: string | null;
  analyzerVersion: number;
  scanStatus: string;
  scannedAt: number | null;
  errorMessage: string | null;
}

export interface PlayAudioOptions {
  fromPlaybackId?: number;
  crossfadeMs?: number;
  fadeEnabled?: boolean;
  path: string;
  title: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  durationMs?: number;
  outputMode: AudioOutputMode;
  startOffsetMs?: number;
  cueStartOffsetMs?: number;
  songId?: number | null;
  volumeBalanceEnabled?: boolean | null;
  gainOffsetDb?: number | null;
  preventClipping?: boolean | null;
}

export interface UpdateLoudnessSettingsOptions {
  enabled: boolean;
  songId?: number | null;
  songPath?: string | null;
  gainOffsetDb: number;
  preventClipping: boolean;
}

export interface UpdatePlaybackMetadataOptions {
  title: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  isPlaying: boolean;
}

export interface SeekAudioOptions {
  time: number;
  isPlaying: boolean;
  requestId: number;
}

export interface WindowMaterialCapabilities {
  isWindows: boolean;
  supportsAcrylic: boolean;
  supportsMica: boolean;
  supportsBlur: boolean;
  systemTransparencyEnabled: boolean | null;
  windowsBuildNumber: number | null;
}

export interface ForegroundFullscreenState {
  isFullscreen: boolean;
}

export interface PreparedCustomBackgroundImage {
  displayPath: string;
  sourceWidth: number;
  sourceHeight: number;
  displayWidth: number;
  displayHeight: number;
}

export interface ViewportChange {
  width: number;
  height: number;
  ready: string;
}
export interface ImmersiveHandoff {
  handoff: Channel<ViewportChange>;
  backdrop: string;
}

export interface ImmersiveFullscreenState {
  isFullscreen: boolean;
  wasMaximizedBeforeFullscreen: boolean;
}

export interface TauriCommandMap {
  read_playlist_source: { payload: { input: SourceInput }; response: SourceDocument };
  match_playlist_tracks: { payload: { tracks: SourceTrack[]; fields?: MatchFields | null }; response: TrackMatch[] };
  prepare_playlist_paths: { payload: { playlistId: string; paths: string[] }; response: string[] };
  import_playlist_cover: { payload: { imagePath: string }; response: string };
  remove_playlist_cover: { payload: { path: string }; response: void };
  configure_playlist_files: { payload: { bindings: FileBinding[]; retained: { id: string; paths: string[] }[] }; response: void };
  export_playlist_m3u8: { payload: { path: string; paths: string[]; relative: boolean }; response: void };
  add_library_folder: { payload: { path: string }; response: void };
  // Deprecated compat command. Do not use in new main-flow code.
  add_sidebar_folder: { payload: { path: string }; response: void };
  remove_library_folder: { payload: { path: string }; response: void };
  // Deprecated compat command. Do not use in new main-flow code.
  remove_sidebar_folder: { payload: { path: string }; response: void };
  get_library_hierarchy: { payload: undefined; response: FolderNode[] };
  get_library_artist_catalog: { payload: undefined; response: ArtistCatalogItem[] };
  save_artist_avatar: { payload: { artistId: number; imagePath: string; writeToTags: boolean }; response: SaveArtistAvatarResponse };
  get_library_album_catalog: { payload: { folderCollections?: string[] } | undefined; response: AlbumCatalogItem[] };
  get_library_album_catalog_by_artist: { payload: { artistName: string; albumArtist?: boolean }; response: AlbumCatalogItem[] };
  get_library_song_paths_by_artist: { payload: { artistName: string; albumArtist?: boolean }; response: string[] };
  get_library_song_paths_by_album: { payload: { albumKey: string; sortMode?: 'title' | 'track_number' | 'track_number_desc' }; response: string[] };
  get_library_genre_catalog: { payload: undefined; response: GenreCatalogItem[] };
  get_library_song_paths_by_genre: { payload: { genre: string; query?: string; sortMode?: Exclude<LocalSortMode, 'custom'> }; response: string[] };
  get_library_genre_groups: { payload: { genre: string; query?: string }; response: GenreGroups };
  get_library_song_paths_for_all_view: {
    payload: {
      query?: string;
      artistFilter?: string;
      albumFilter?: string;
      albumArtist?: boolean;
      sortMode: 'title' | 'name' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc' | 'track_number' | 'track_number_desc';
    };
    response: string[];
  };
  get_library_song_paths_for_folder_view: {
    payload: {
      folderPath: string;
      includeSubfolders?: boolean;
      query?: string;
      sortMode: 'title' | 'name' | 'artist' | 'added_at' | 'added_at_asc' | 'track_number';
      offset?: number;
      limit?: number;
    };
    response: string[];
  };
  get_folder_children: { payload: { folderPath: string }; response: FolderNode[] };
  get_library_folders: { payload: undefined; response: LibraryFolder[] };
  get_library_scan_settings: { payload: { source: LibraryScanSource }; response: LibraryScanSettings };
  preview_artist_rules: { payload: { rules: ArtistRules; artist: string }; response: string[] };
  set_library_scan_settings: {
    payload: { source: LibraryScanSource; settings: LibraryScanSettings };
    response: LibraryScanSettings;
  };
  get_remote_sources: { payload: undefined; response: RemoteSource[] };
  test_remote_source: { payload: { source: RemoteSourceInput }; response: RemoteConnectionResult };
  add_remote_source: { payload: { source: RemoteSourceInput }; response: RemoteSource };
  update_remote_source: { payload: { source: RemoteSourceInput }; response: RemoteSource };
  remove_remote_source: { payload: { sourceId: string }; response: void };
  sync_remote_source: { payload: { sourceId: string }; response: RemoteSyncResult };
  precache_remote_song: { payload: { remoteUri: string }; response: void };
  get_remote_cache_usage: { payload: undefined; response: RemoteCacheUsage };
  clear_remote_cache: { payload: undefined; response: RemoteCacheUsage };
  list_remote_directory: {
    payload: ({ sourceId: string; source?: never } | { source: RemoteSourceInput; sourceId?: never }) & { path: string };
    response: RemoteFileEntry[];
  };
  // Deprecated compat command. Main folder-tree flow must use get_library_hierarchy.
  get_sidebar_hierarchy: { payload: undefined; response: FolderNode[] };
  create_folder: { payload: { parentPath: string; folderName: string }; response: string };
  refresh_folder_songs: {
    payload: { folderPath: string; minimumDurationSeconds?: number };
    response: void;
  };
  delete_folder: { payload: { path: string }; response: void };
  move_folder_to_folder: {
    payload: { sourcePath: string; targetFolder: string };
    response: { old_path: string; new_path: string };
  };
  move_file_to_folder: {
    payload: { sourcePath: string; targetFolder: string };
    response: void;
  };
  batch_move_music_files: {
    payload: { paths: string[]; targetFolder: string };
    response: BatchMoveMusicFilesResult;
  };
  get_folder_first_song: {
    payload: { folderPath: string };
    response: string | null;
  };
  scan_music_folder: {
    payload: { folderPath: string; minimumDurationSeconds?: number; forceMetadataRefresh?: boolean };
    response: Song[];
  };
  scan_music_folder_paths: {
    payload: { folderPath: string; minimumDurationSeconds?: number; forceMetadataRefresh?: boolean };
    response: string[];
  };
  move_music_file: { payload: { oldPath: string; newPath: string }; response: void };
  show_in_folder: { payload: { path: string }; response: void };
  delete_music_file: { payload: { path: string }; response: void };
  is_directory: { payload: { path: string }; response: boolean };
  parse_audio_files: {
    payload: { paths: string[]; minimumDurationSeconds?: number };
    response: Song[];
  };
  set_volume: { payload: { volume: number }; response: void };
  get_playback_progress: { payload: undefined; response: number };
  get_audio_visualizer_samples: { payload: undefined; response: number[] };
  set_audio_visualizer_enabled: { payload: { enabled: boolean }; response: void };
  record_play: {
    payload: {
      payload: {
        songPath: string;
        listenedMs: number;
        durationMs: number;
        title: string;
        artist: string;
        album: string;
        trackNumber?: string;
      };
    };
    response: void;
  };
  get_song_cover_thumbnail: { payload: { path: string; edge?: number; preferFolderCover?: boolean; allowRemoteDownload?: boolean }; response: string };
  get_song_cover: { payload: { path: string; preferFolderCover?: boolean; allowRemoteDownload?: boolean }; response: string };
  clear_cover_cache: { payload: undefined; response: void };
  prepare_custom_background_image: {
    payload: {
      sourcePath: string;
      targetWidth: number;
      targetHeight: number;
      blurRadius: number;
      consumerId?: string;
      requestId?: number;
    };
    response: PreparedCustomBackgroundImage;
  };
  cancel_custom_background_image: {
    payload: { consumerId: string; requestId: number };
    response: void;
  };
  get_song_lyrics: { payload: { path: string }; response: string };
  get_song_lyrics_source: { payload: { path: string }; response: SongLyricsSource };
  get_song_lyrics_for_edit: { payload: { path: string }; response: SongLyricsForEdit };
  save_song_lyrics: {
    payload: {
      path: string;
      lyrics: string;
      source: LyricsStorageSource;
      sourcePath: string | null;
    };
    response: SongLyricsForEdit;
  };
  save_song_info: {
    payload: {
      path: string;
      payload: SongInfoEditPayload;
    };
    response: SaveSongInfoResponse;
  };
  get_song_detail: { payload: { path: string }; response: SongDetail };
  refresh_song_metadata: { payload: { path: string }; response: SaveSongInfoResponse };
  set_song_artist_credits: { payload: { path: string; names: string[] | null }; response: Song[] };
  get_song_runtime_metadata: { payload: { path: string }; response: SongRuntimeMetadata | null };
  get_library_song_page: {
    payload: {
      query?: string;
      artistFilter?: string;
      albumFilter?: string;
      albumArtist?: boolean;
      sortMode: 'title' | 'name' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc';
      offset: number;
      limit: number;
    };
    response: LibrarySongPage;
  };
  get_library_song_path_page_for_all_view: {
    payload: {
      query?: string;
      artistFilter?: string;
      albumFilter?: string;
      albumArtist?: boolean;
      sortMode: 'title' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc' | 'track_number' | 'track_number_desc';
      offset: number;
      limit: number;
    };
    response: LibrarySongPathPage;
  };
  get_search_index_status: { payload: undefined; response: SearchIndexStatus };
  get_search_index_batch: {
    payload: { limit: number };
    response: SearchIndexSource[];
  };
  upsert_search_index_batch: {
    payload: { entries: SearchIndexEntry[] };
    response: SearchIndexStatus;
  };
  get_library_songs_by_paths: { payload: { paths: string[] }; response: LibrarySong[] };
  get_library_song_artist_index_keys: { payload: { paths: string[] }; response: string[] };
  get_library_song_paths_cached: { payload: undefined; response: string[] };
  get_library_song_labels_for_all_view: {
    payload: { query?: string; artistFilter?: string; albumFilter?: string; albumArtist?: boolean };
    response: LibrarySongLabel[];
  };
  prepare_crossfade: { payload: Pick<PlayAudioOptions,
    'path' | 'songId' | 'volumeBalanceEnabled' | 'gainOffsetDb' | 'preventClipping'
  > & { fromPlaybackId: number }; response: boolean };
  play_audio: { payload: PlayAudioOptions; response: number };
  duplicate_audition: {
    payload: { request: { action: 'play'; path: string; position?: number; paused?: boolean } | { action: 'resume' | 'pause' | 'status' | 'stop' } };
    response: { position: number; playing: boolean; finished: boolean };
  };
  update_playback_metadata: { payload: UpdatePlaybackMetadataOptions; response: void };
  pause_audio: { payload: { fadeEnabled: boolean }; response: void };
  stop_audio: { payload: undefined; response: void };
  resume_audio: { payload: { fadeEnabled: boolean }; response: void };
  seek_audio: { payload: SeekAudioOptions; response: void };
  set_audio_output_mode: { payload: { outputMode: AudioOutputMode }; response: void };
  set_output_device: { payload: { deviceId: string | null }; response: void };
  get_output_devices: { payload: undefined; response: AudioDevice[] };
  get_current_output_device: { payload: undefined; response: AudioOutputStatus };
  add_to_history: { payload: { songPath: string; playlistId?: string }; response: void };
  remove_from_recent_history: { payload: { songPaths: string[] }; response: void };
  remove_songs_from_history_and_statistics: { payload: { songPaths: string[] }; response: void };
  clear_recent_history: { payload: undefined; response: void };
  get_recent_history: { payload: { limit: number }; response: RecentHistoryRecord[] };
  get_favorite_artist_catalog: { payload: { favoritePaths: string[] }; response: ArtistCatalogItem[] };
  get_favorite_album_catalog: { payload: { favoritePaths: string[] }; response: AlbumCatalogItem[] };
  get_favorite_song_paths_view: {
    payload: {
      favoritePaths: string[];
      query?: string;
      sortMode: 'title' | 'name' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc';
      detailFilterType?: 'artist' | 'album';
      detailFilterValue?: string;
      offset?: number;
      limit?: number;
    };
    response: string[];
  };
  get_recent_album_catalog: {
    payload: { recentEntries: RecentHistoryImportRecord[] };
    response: RecentAlbumCatalogItem[];
  };
  get_recent_song_paths_view: {
    payload: { recentEntries: RecentHistoryImportRecord[]; query?: string };
    response: string[];
  };
  get_recent_playlist_catalog: {
    payload: undefined;
    response: RecentPlaylistCatalogItem[];
  };
  import_recent_history: {
    payload: { entries: RecentHistoryImportRecord[] };
    response: void;
  };
  export_statistics_file: {
    payload: {
      options: {
        filePath: string;
        includeRecentPlays: boolean;
      };
    };
    response: StatisticsExportResult;
  };
  preview_statistics_import: {
    payload: {
      options: {
        filePath: string;
      };
    };
    response: StatisticsImportPreview;
  };
  import_statistics_file: {
    payload: {
      options: {
        filePath: string;
        mode: 'overwrite' | 'merge';
        continueDuplicateImport: boolean;
      };
    };
    response: StatisticsImportResult;
  };
  set_retain_material_on_unfocus: { payload: { enabled: boolean }; response: void };
  set_dark_mode_for_window: { payload: { dark: boolean }; response: void };
  get_window_material_capabilities: {
    payload: undefined;
    response: WindowMaterialCapabilities;
  };
  apply_transparent_window: { payload: undefined; response: void };
  get_foreground_fullscreen_state: {
    payload: undefined;
    response: ForegroundFullscreenState;
  };
  set_immersive_fullscreen: {
    payload: { fullscreen: boolean; restoreMaximized: boolean } & Partial<ImmersiveHandoff>;
    response: ImmersiveFullscreenState;
  };
  refresh_current_window_topmost: {
    payload: { enabled: boolean };
    response: void;
  };
  refresh_taskbar_window_topmost: { payload: undefined; response: boolean };
  start_topmost_guard: { payload: undefined; response: void };
  stop_topmost_guard: { payload: undefined; response: void };
  get_data_storage_info: { payload: undefined; response: DataStorageInfo };
  set_data_storage_directory: { payload: { path: string }; response: DataStorageInfo };
  cancel_data_storage_migration: { payload: undefined; response: DataStorageInfo };
  complete_data_storage_migration: { payload: undefined; response: DataStorageInfo };
  restart_app: { payload: undefined; response: void };
  clear_all_app_data: { payload: undefined; response: void };
  get_launch_on_startup: { payload: undefined; response: boolean };
  set_launch_on_startup: { payload: { enabled: boolean }; response: boolean };
  open_external_program: {
    payload: { path: string; args: string[] };
    response: void;
  };
  consume_pending_open_paths: { payload: undefined; response: string[] };
  get_track_loudness_info: {
    payload: { songId: number };
    response: LoudnessRecord | null;
  };
  update_loudness_settings: {
    payload: UpdateLoudnessSettingsOptions;
    response: void;
  };
  set_equalizer_settings: {
    payload: { enabled: boolean; preamp: number; gains: number[] };
    response: void;
  };
  file_exists: {
    payload: { path: string };
    response: boolean;
  };
  preview_toolbox: {
    payload: { rootPath: string; config: ToolboxPreviewConfig; sessionId: number; reuse: boolean };
    response: ToolboxPreviewItem[];
  };
  release_toolbox_preview: {
    payload: { sessionId: number };
    response: void;
  };
  scan_duplicate_songs: {
    payload: { rootPaths: string[]; recursive: boolean; verifyContent?: boolean; scanId?: string };
    response: DuplicateScanResult;
  };
  cancel_duplicate_scan: {
    payload: { scanId: string };
    response: null;
  };
  delete_duplicate_songs: {
    payload: { groups: DuplicateDeleteGroup[]; permanent?: boolean };
    response: DuplicateDeleteResult;
  };
  apply_rename: {
    payload: { operations: RenameOperation[]; sessionId: number };
    response: RenameApplyResult;
  };
  undo_toolbox_rename: {
    payload: { token: string };
    response: RenameApplyResult;
  };
}
