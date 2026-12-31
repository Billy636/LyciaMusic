import type { SongCardSettings } from '../features/songNotification/settings';
import type { TaskbarBackgroundMode, TaskbarContentMode, TaskbarCoverShape, TaskbarFrameShape, TaskbarFreePosition, TaskbarLyricEffect } from '../features/taskbarPlayer/shared';
import type { PlaylistImportData } from '../features/playlistImport/types';

export interface SongCore {
  id?: number;       // 数据库主键 (用于播放记录关联)
  name: string;
  title?: string;
  path: string;
  artist: string;
  artist_names: string[];
  effective_artist_names: string[];
  album: string;
  album_artist: string;
  album_key: string;
  is_various_artists_album: boolean;
  collapse_artist_credits: boolean;
  duration: number;
  cover_thumb_path?: string;
  genre?: string;
  year?: string;
  // Audio quality fields (v1.1.1)
  bitrate?: number;
  sample_rate?: number;
  bit_depth?: number;
  format?: string;
  container?: string;
  codec?: string;
  file_size?: number;
  track_number?: string;
  disc_number?: string;
  added_at?: number;
  file_modified_at?: number;
  source_type?: 'local' | 'remote';
  remote_source_id?: string;
  cue_source_path?: string;
  cue_start_offset?: number;
  cue_end_offset?: number;
  comment?: string;
}

export interface Song extends SongCore {}

export type LibrarySong = Omit<
  Song,
  | 'id'
  | 'container'
  | 'codec'
  | 'file_size'
  | 'genre'
  | 'year'
  | 'remote_source_id'
  | 'cue_source_path'
  | 'cue_start_offset'
  | 'cue_end_offset'
  | 'comment'
>;

export interface LibrarySongPage {
  total: number;
  offset: number;
  rows: LibrarySong[];
}

export interface LibrarySongPathPage {
  total: number;
  offset: number;
  paths: string[];
}

export interface LibrarySongLabel {
  path: string;
  label: string;
}

export interface SearchIndexStatus {
  total: number;
  indexed: number;
  version: number;
}

export interface SearchIndexSource {
  songId: number;
  path: string;
  title: string;
  artistNames: string[];
  album: string;
  albumArtist: string;
  sourceSignature: string;
}

export interface SearchIndexEntry {
  songId: number;
  titleFull: string;
  titleInitials: string;
  artistFull: string;
  artistInitials: string;
  albumFull: string;
  albumInitials: string;
  albumArtistFull: string;
  albumArtistInitials: string;
  literalText: string;
  titleSortKey: string;
  sourceSignature: string;
}

export interface SongRuntimeMetadata {
  id?: number;
  remote_source_id?: string;
  cue_source_path?: string;
  cue_start_offset?: number;
  cue_end_offset?: number;
}

export interface SongHighlightMarker {
  id: string;
  positionMs: number;
  isPrimary: boolean;
}

export interface SongDetail {
  path: string;
  genre?: string;
  year?: string;
  track_number?: string;
  disc_number?: string;
  comment?: string;
  container?: string;
  codec?: string;
  file_size?: number;
  bitrate?: number;
  sample_rate?: number;
  bit_depth?: number;
  format?: string;
}

export interface ArtistCatalogItem {
  id: number;
  name: string;
  count: number;
  firstSongPath: string;
  avatarPath: string | null;
}

export interface AlbumCatalogItem {
  key: string;
  name: string;
  count: number;
  artist: string;
  firstSongPath: string;
  /** Present only for a folder collection in the album browser. */
  folderPath?: string;
}

export interface RecentAlbumCatalogItem {
  key: string;
  name: string;
  artist: string;
  playedAt: number;
  firstSongPath: string;
}

export interface GenreCatalogItem {
  name: string;
  songCount: number;
  artistCount: number;
  albumCount: number;
}

export interface GenreArtistItem {
  name: string;
  count: number;
}

export interface GenreGroups {
  albums: AlbumCatalogItem[];
  artists: GenreArtistItem[];
}

export interface RecentPlaylistCatalogItem {
  id: string;
  playedAt: number;
}

export interface HistoryItem {
  path: string;
  playedAt: number;
}

export interface Playlist {
  id: string;
  name: string;
  songPaths: string[];
  customCoverPath?: string;
  createdAt?: string;
  importData?: PlaylistImportData;
}

export interface LibraryFolder {
  path: string;
  song_count: number;
  locked: boolean;
}

export type LibraryScanSource =
  | { kind: 'local'; path: string }
  | { kind: 'remote'; sourceId: string };

export interface ArtistRules {
  slash: 'all' | 'spaced' | 'off';
  separators: string[];
  exceptions: string[];
  splitTaggedNames: boolean;
}

export interface LibraryScanSettings {
  includedExtensions: string[];
  readCue: boolean;
  excludedDirectories: string[];
  artistRules?: ArtistRules;
}

export type RemoteSourceProvider = 'webdav';

export interface RemoteSource {
  id: string;
  name: string;
  provider: RemoteSourceProvider;
  baseUrl: string;
  username: string | null;
  rootPath: string;
  enabled: boolean;
  lastSyncAt: number | null;
  lastSyncError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface RemoteSourceInput {
  id?: string;
  name: string;
  provider: RemoteSourceProvider;
  baseUrl: string;
  username?: string | null;
  password?: string | null;
  rootPath?: string | null;
}

export interface RemoteConnectionResult {
  ok: boolean;
  message: string;
}

export interface RemoteSyncResult {
  sourceId: string;
  changedUris: string[];
  warning: string | null;
  indexedFiles: number;
  audioFiles: number;
  parsedSongs: number;
}

export interface RemoteFileEntry {
  remotePath: string;
  name: string;
  size: number;
  etag: string | null;
  modifiedAt: string | null;
  isDir: boolean;
}

export interface RemoteCacheUsage {
  bytes: number;
  files: number;
  limitBytes: number;
}

export type RemoteSyncPhase = 'scanning' | 'parsing' | 'writing' | 'complete' | 'error';

export interface RemoteSyncProgress {
  sourceId: string;
  phase: RemoteSyncPhase;
  current: number;
  total: number;
  message: string;
  done: boolean;
  failed: boolean;
}

export interface RemoteDownloadProgress {
  uri: string;
  downloaded: number;
  total: number | null;
  percent: number | null;
  done: boolean;
  failed: boolean;
  message: string | null;
}

export interface FolderNode {
  name: string;
  path: string;
  children: FolderNode[];
  child_count: number;
  children_loaded: boolean;
  song_count: number;
  cover_song_path: string | null;
  is_expanded: boolean;
  is_loading?: boolean;
}

export type LibraryScanPhase = 'collecting' | 'parsing' | 'writing' | 'complete' | 'error';
export type LibraryScanTrigger = 'bootstrap' | 'first-import' | 'manual-rescan' | 'folder-add';
export type LibraryScanVisibility = 'silent' | 'hero' | 'inline';

export interface LibraryScanProgress {
  phase: LibraryScanPhase;
  current: number;
  total: number;
  folder_path: string;
  folder_index: number;
  folder_total: number;
  message: string | null;
  warnings?: string[];
  done: boolean;
  failed: boolean;
}

export interface LibraryScanSession {
  trigger: LibraryScanTrigger;
  visibility: LibraryScanVisibility;
  startedAt: number;
  hadLibraryFoldersAtStart: boolean;
  hadSongsAtStart: boolean;
  sourcePath?: string;
}

export type PlayerBackgroundMode = 'original' | 'soft' | 'gradient' | 'custom';
export type PlayerBackgroundPalette = 'indigo' | 'rose' | 'teal' | 'cover';

export interface ThemeSettings {
  mode: 'system' | 'light' | 'dark' | 'custom';
  baseMode?: 'system' | 'light' | 'dark';
  solidTheme?: boolean;
  solidColor?: string;
  accentColor?: string;
  customFollowsSystem?: boolean;
  dynamicBgType: 'none' | 'flow' | 'blur' | 'mist';
  playerBackgroundMode?: PlayerBackgroundMode;
  playerBackgroundPalette?: PlayerBackgroundPalette;
  playerBackgroundMotion?: boolean;
  playerBackgroundBrightness?: number;
  playerBackgroundBrightnessOverrides?: Record<string, number>;
  playerBackgroundImagePath?: string;
  playerBackgroundImageOptions?: PlayerBackgroundImageOptions;
  windowMaterial: 'none' | 'mica' | 'acrylic' | 'blur' | 'transparent';
  retainMaterialOnUnfocus: boolean;
  flowColorBoost: number;
  flowDepth: number;
  flowSpeed: number;
  flowTexture: number;
  windowBlurTint: number;
  windowTransparentOpacity: number;
  customBgPath: string; // Legacy field, keeping for compatibility if needed, but we'll use customBackground
  opacity: number;      // Legacy field
  blur: number;         // Legacy field
  customBackground: {
    imagePath: string;
    mediaType?: 'image' | 'video';
    blur: number;
    opacity: number;
    maskColor: string;
    maskAlpha: number;
    scale: number;
    foregroundStyle: 'light' | 'dark';
    translateX?: number;
    translateY?: number;
    imageWidth?: number;
    imageHeight?: number;
  }
}

export type PlayerBackgroundImageOptions = Required<Pick<ThemeSettings['customBackground'],
  'blur' | 'opacity' | 'maskColor' | 'maskAlpha' | 'scale' | 'translateX' | 'translateY'
>>;

export type SidebarNavigationId =
  | 'localMusic'
  | 'artists'
  | 'albums'
  | 'genres'
  | 'playlists'
  | 'favorites'
  | 'recent'
  | 'folders'
  | 'statistics';

export interface SidebarSettings {
  navigationOrder?: SidebarNavigationId[];
  homepageId?: SidebarNavigationId;
  showLocalMusic: boolean;
  showPlaylistLibrary: boolean;
  showArtists: boolean;
  showAlbums: boolean;
  showGenres: boolean;
  showFavorites: boolean;
  showRecent: boolean;
  showFolders: boolean;
  showStatistics: boolean;
  showPlaylists: boolean;
}

export type LyricsPlayerAlignment = 'left' | 'center' | 'right';
export type DesktopLyricsPlayerAlignment = LyricsPlayerAlignment | 'split-corners';
export type LyricsColorScheme = 'auto' | 'default' | 'pink' | 'blue' | 'green' | 'white' | 'custom';
export type LyricsFontPreset = string;
export type LyricsPlayerRenderMode = 'amll' | 'light';
export type LyricsPlayerWritingMode = 'horizontal' | 'vertical';
export type LyricsVerticalScrollDirection = 'left' | 'right';
export type LyricsReadingOrder =
  | 'main-translation-roman'
  | 'main-roman-translation'
  | 'roman-main-translation'
  | 'roman-translation-main'
  | 'translation-main-roman'
  | 'translation-roman-main';

export interface ImportedLyricsFont {
  id: string;
  name: string;
  family: string;
  filePath: string;
  importedAt: number;
  format: 'truetype' | 'opentype';
}

export interface LyricsSettings {
  showTranslation: boolean;
  showRomaji: boolean;
  enableBlur: boolean;
  blurStrength: number;
  readingOrder: LyricsReadingOrder;
  readingOrderOverrides: Record<string, LyricsReadingOrder>;
  playerRenderMode: LyricsPlayerRenderMode;
  playerPageStyle?: 'original' | 'immersive';
  playerCoverVisible?: boolean;
  playerCoverScale?: number;
  touchDoubleTapSeek?: boolean;
  playerWritingMode: LyricsPlayerWritingMode;
  playerVerticalScrollDirection: LyricsVerticalScrollDirection;
  playerFontScale: number;
  playerTranslationFontScale: number;
  playerLineGap: number;
  playerOffsetX: number;
  playerOffsetY: number;
  playerAlignment: LyricsPlayerAlignment;
  playerFontPreset: LyricsFontPreset;
}

export interface DesktopLyricsSettings {
  isAlwaysOnTop: boolean;
  alwaysShowShadowBackground: boolean;
  backgroundShape: 'square' | 'rounded' | 'pill';
  backgroundColorMode: 'dark' | 'light' | 'custom';
  customBackgroundColor: string;
  backgroundOpacity: number;
  autoHideWhenFullscreen: boolean;
  autoHideWhenPaused: boolean;
  showDoubleLine: boolean;
  /** Windows native renderer: follow long lines, or fit up to two wrapped rows. */
  overflowMode?: 'scroll' | 'wrap';
  enableWordEffect: boolean;
  isLocked: boolean;
  showUnlockButton: boolean;
  persistLock: boolean;
  centerHorizontally: boolean;
  colorScheme: LyricsColorScheme;
  customPlayedColor: string;
  customUnplayedColor: string;
  customRomajiPlayedColor: string;
  customRomajiUnplayedColor: string;
  customRomajiColor: string;
  customTranslationColor: string;
  textOpacity: number;
  textShadowColor: string;
  firstLineTextShadowStrength: number;
  secondLineTextShadowStrength: number;
  textStrokeColor: string;
  textStrokeDepth: number;
  playerFontScale: number;
  playerLineGap: number;
  playerOffsetX: number;
  playerOffsetY: number;
  playerAlignment: DesktopLyricsPlayerAlignment;
  playerFontPreset: LyricsFontPreset;
}

export type AudioOutputMode = 'shared' | 'wasapiExclusive';

export interface EqualizerPreset {
  id: string;
  name: string;
  preamp: number;
  gains: number[];
  isBuiltin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EqualizerSettings {
  enabled: boolean;
  preamp: number;
  gains: number[];
  currentPresetId?: string | null;
}

export interface AudioSettings {
  outputMode: AudioOutputMode;
  playbackFadeEnabled?: boolean;
  crossfadeEnabled?: boolean;
  crossfadeSeconds?: number;
  trackIntervalSeconds?: number;
  volumeBalance: {
    enabled: boolean;
    gainOffsetDb: number;
    preventClipping: boolean;
  };
  equalizer: EqualizerSettings;
  showEqualizerInFooter: boolean; // 旧版兼容字段：仅用于迁移底栏按钮显示偏好。
}

export type ShortcutActionId =
  | 'toggleMainWindow'
  | 'togglePlay'
  | 'prevSong'
  | 'nextSong'
  | 'volumeUp'
  | 'volumeDown'
  | 'toggleTaskbarPlayer'
  | 'toggleFavorite'
  | 'addSongHighlight'
  | 'playSongHighlight'
  | 'toggleDesktopLyrics'
  | 'toggleDesktopLyricsLock';

export interface ShortcutBinding {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export type ShortcutBindingMap = Record<ShortcutActionId, ShortcutBinding | null>;

export interface ShortcutSettings {
  enabled: boolean;
  globalEnabled: boolean;
  useSystemMediaKeys: boolean;
  local: ShortcutBindingMap;
  global: ShortcutBindingMap;
}

export interface AppSettings {
  // Optional only for legacy settings; initialized by the footer settings domain.
  footer?: import('./footer').FooterSettings;
  closeToTray: boolean;
  showDesktopLyrics: boolean;
  showSongNotification: boolean;
  songCard: SongCardSettings;
  showQualityBadges: boolean;
  showSongComments: boolean;
  doubleClickCurrentSongToPause: boolean;
  enableScrollToTopButton: boolean;
  libraryMinDurationSeconds: number;
  folderIncludeSubfolders: boolean;
  preferFolderCover?: boolean;
  artistImageFolder?: string;
  // Deprecated compat field. Retained only for legacy config deserialization.
  linkFoldersToLibrary: boolean;
  lyricsSyncOffset: number;
  organizeRoot: string;
  enableAutoOrganize: boolean;
  organizeRule: string;
  audio: AudioSettings;
  customLyricsFonts: ImportedLyricsFont[];
  lyrics: LyricsSettings;
  desktopLyrics: DesktopLyricsSettings;
  theme: ThemeSettings;
  sidebar: SidebarSettings;
  shortcuts: ShortcutSettings;
  showTaskbarPlayer: boolean;
  showTaskbarPlayerIcon: boolean;
  taskbarBackgroundOpacity: number;
  taskbarAutoHideBackground: boolean;
  taskbarBackgroundHideDelaySecs: number;
  taskbarBackgroundMode: TaskbarBackgroundMode;
  taskbarBackgroundColor: string;
  taskbarFrameShape: TaskbarFrameShape;
  /** 铃动窗是否置顶；关闭后可被其他窗口覆盖。 */
  taskbarAlwaysOnTop: boolean;
  taskbarWindowWidth: number;
  taskbarTextColor: string;
  /** Deprecated compatibility field. The taskbar player is always draggable. */
  taskbarPlayerCanDrag: boolean;
  /** Persisted docking state, retained under the original key for compatibility. */
  taskbarPositionLocked: boolean;
  taskbarFreePosition: TaskbarFreePosition | null;
  taskbarContentMode: TaskbarContentMode;
  taskbarLyricEffect: TaskbarLyricEffect;
  taskbarLyricHighlightColor: string | null;
  taskbarTranslationKaraoke: boolean;
  taskbarCoverShape: TaskbarCoverShape;
  taskbarCoverRotate: boolean;
  /** Null until a legacy absolute taskbar position has been migrated. */
  taskbarLeftOffset: number | null;
  gpuAcceleration: boolean;
  writeArtistAvatarToTags: boolean;
  autoScanLibraryOnStartup: boolean;
  autoCheckUpdatesOnStartup: boolean;
}

export interface SaveArtistAvatarResponse {
  artistId: number;
  avatarPath: string;
  taskId?: string;
}
