import type { AppSettings, HistoryItem, Playlist, Song, EqualizerPreset } from '../../types';
import { localStore } from './localStore';
import { isPlaylistImportData } from '../../features/playlistImport/types';

export type ArtistSortMode = 'count' | 'count_asc' | 'name' | 'name_desc';
export type AlbumSortMode = 'count' | 'count_asc' | 'name' | 'name_desc' | 'artist' | 'artist_desc';
export type FolderSortMode = 'title' | 'name' | 'artist' | 'track_number' | 'added_at' | 'added_at_asc' | 'custom';
export type LocalSortMode = 'title' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc' | 'custom';
export type AlbumDetailSortMode = 'track_number' | 'track_number_desc' | 'title' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc';
export type PlaylistSortMode = 'title' | 'name' | 'artist' | 'added_at' | 'added_at_asc' | 'custom';

export const playerStorageKeys = {
  settings: 'player_settings',
  volume: 'player_volume',
  playMode: 'player_mode',
  shuffleState: 'player_shuffle_state_v1',
  shuffleOrder: 'player_shuffle_order_v2',
  playbackPosition: 'player_playback_position',
  legacyLastTime: 'player_last_time',
  legacyLastSongPath: 'player_last_song_path',
  legacyLastSong: 'player_last_song',
  outputDevice: 'player_output_device',
  outputDeviceMode: 'player_output_device_mode',
  watchedFolders: 'player_watched_folders',
  favorites: 'player_favorites',
  playlists: 'player_custom_playlists',
  artistSortMode: 'player_artist_sort_mode',
  albumArtistSortMode: 'player_album_artist_sort_mode',
  albumSortMode: 'player_album_sort_mode',
  albumDetailSortMode: 'player_album_detail_sort_mode',
  folderSortMode: 'player_folder_sort_mode',
  localSortMode: 'player_local_sort_mode',
  playlistSortMode: 'player_playlist_sort_mode',
  playlistSortOverrides: 'player_playlist_sort_overrides',
  artistCustomOrder: 'player_artist_custom_order',
  albumArtistCustomOrder: 'player_album_artist_custom_order',
  albumCustomOrder: 'player_album_custom_order',
  albumFolderCollections: 'player_album_folder_collections',
  folderCustomOrder: 'player_folder_custom_order',
  localCustomOrder: 'player_local_custom_order',
  legacyAppSettings: 'app_settings',
  equalizerPresets: 'player_equalizer_presets',
} as const;

const isSong = (value: unknown): value is Song =>
  !!value && typeof value === 'object' && typeof (value as Song).path === 'string';

const normalizeHistoryItem = (value: unknown): HistoryItem | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const item = value as HistoryItem & { song?: Song };
  if (typeof item.path === 'string' && typeof item.playedAt === 'number') {
    return {
      path: item.path,
      playedAt: item.playedAt,
    };
  }

  if (isSong(item.song) && typeof item.playedAt === 'number') {
    return {
      path: item.song.path,
      playedAt: item.playedAt,
    };
  }

  return null;
};

export interface PersistedPlayerState {
  sourceSongPaths: string[];
  watchedFolders: string[];
  favoritePaths: string[];
  playlists: Playlist[];
  settings: AppSettings;
  playQueuePaths: string[];
  folderCustomOrder: Record<string, string[]>;
  localCustomOrder: string[];
}

export type PlayerStateField = keyof PersistedPlayerState;

export interface PlaybackPosition {
  path: string;
  /** Seconds from the start of the track, including for CUE entries. */
  time: number;
}

export const playerStorage = {
  getString: localStore.getString,
  setString: localStore.setString,
  remove: localStore.remove,

  readPlaybackPosition(): PlaybackPosition | null {
    const saved = localStore.getJson<Partial<PlaybackPosition>>(playerStorageKeys.playbackPosition);
    if (typeof saved?.path === 'string' && saved.path.trim()) {
      const time = saved.time;
      return { path: saved.path, time: typeof time === 'number' && Number.isFinite(time) ? Math.max(0, time) : 0 };
    }
    const path = localStore.getString(playerStorageKeys.legacyLastSongPath)
      || playerStorage.readSong(playerStorageKeys.legacyLastSong)?.path;
    if (!path?.trim()) return null;
    return { path, time: Math.max(0, playerStorage.readNumber(playerStorageKeys.legacyLastTime) ?? 0) };
  },

  writePlaybackPosition(position: PlaybackPosition | null) {
    // Write both fields in one operation. If storage is full, keep the old record for retry.
    if (position) localStore.setJson(playerStorageKeys.playbackPosition, position);
    else localStore.remove(playerStorageKeys.playbackPosition);
    for (const key of [playerStorageKeys.legacyLastSongPath, playerStorageKeys.legacyLastSong, playerStorageKeys.legacyLastTime]) {
      if (localStore.getString(key) !== null) localStore.remove(key);
    }
  },

  readStringArray(key: string): string[] | null {
    const parsed = localStore.getJson<unknown>(key);
    if (!Array.isArray(parsed)) {
      return null;
    }

    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  },

  readSongArray(key: string): Song[] {
    const parsed = localStore.getJson<unknown>(key);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(isSong);
  },

  readSong(key: string): Song | null {
    const parsed = localStore.getJson<unknown>(key);
    return isSong(parsed) ? parsed : null;
  },

  readHistory(key: string): HistoryItem[] {
    const parsed = localStore.getJson<unknown>(key);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map(normalizeHistoryItem)
      .filter((item): item is HistoryItem => !!item);
  },

  readSettings<T extends AppSettings>(key = playerStorageKeys.settings): T | null {
    const parsed = localStore.getJson<unknown>(key);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    return parsed as T;
  },

  readObject<T extends object>(key: string): T | null {
    const parsed = localStore.getJson<unknown>(key);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    return parsed as T;
  },

  writeSettings(settings: AppSettings, key = playerStorageKeys.settings) {
    localStore.setJson(key, settings);
  },

  readNumber(key: string): number | null {
    const raw = localStore.getString(key);
    if (!raw) {
      return null;
    }

    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  },

  writeNumber(key: string, value: number) {
    localStore.setString(key, value.toString());
  },

  readPlaylists(key = playerStorageKeys.playlists): Playlist[] {
    const parsed = localStore.getJson<unknown>(key);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((item): item is Playlist => {
      if (!item || typeof item !== 'object') {
        return false;
      }

      const playlist = item as Playlist;
      return typeof playlist.id === 'string' && typeof playlist.name === 'string' && Array.isArray(playlist.songPaths);
    }).map(playlist => {
      if (typeof playlist.customCoverPath !== 'string' || !playlist.customCoverPath.trim()) {
        delete playlist.customCoverPath;
      }
      if (playlist.importData && !isPlaylistImportData(playlist.importData)) {
        const restored = { ...playlist };
        delete restored.importData;
        return restored;
      }
      return playlist;
    });
  },

  // 均衡器预设管理
  readEqualizerPresets(): EqualizerPreset[] {
    const parsed = localStore.getJson<unknown>(playerStorageKeys.equalizerPresets);
    if (!Array.isArray(parsed)) {
      return [];
    }
    
    return parsed.filter((item): item is EqualizerPreset => {
      if (!item || typeof item !== 'object') return false;
      
      const preset = item as Record<string, unknown>;
      
      // 完整校验所有必需字段
      return (
        typeof preset.id === 'string' &&
        preset.id.length > 0 &&
        typeof preset.name === 'string' &&
        typeof preset.preamp === 'number' &&
        Number.isFinite(preset.preamp) &&
        Array.isArray(preset.gains) &&
        preset.gains.length === 10 &&
        preset.gains.every((g: unknown) => typeof g === 'number' && Number.isFinite(g)) &&
        typeof preset.isBuiltin === 'boolean' &&
        typeof preset.createdAt === 'number' &&
        Number.isFinite(preset.createdAt) &&
        typeof preset.updatedAt === 'number' &&
        Number.isFinite(preset.updatedAt)
      );
    });
  },
  
  writeEqualizerPresets(presets: EqualizerPreset[]) {
    localStore.setJson(playerStorageKeys.equalizerPresets, presets);
  },

  writePlayerState(options: PersistedPlayerState & {
    playlistPathKey: string;
    queuePathKey: string;
    legacyPlaylistKey: string;
    legacyQueueKey: string;
  }, changed?: ReadonlySet<PlayerStateField>) {
    const keys: Record<PlayerStateField, string> = {
      settings: playerStorageKeys.settings,
      sourceSongPaths: options.playlistPathKey,
      playQueuePaths: options.queuePathKey,
      watchedFolders: playerStorageKeys.watchedFolders,
      favoritePaths: playerStorageKeys.favorites,
      playlists: playerStorageKeys.playlists,
      folderCustomOrder: playerStorageKeys.folderCustomOrder,
      localCustomOrder: playerStorageKeys.localCustomOrder,
    };
    const failed = new Set<PlayerStateField>();
    for (const field of changed ?? Object.keys(keys) as PlayerStateField[]) {
      try {
        localStore.setJson(keys[field], options[field]);
        const legacyKey = field === 'sourceSongPaths' ? options.legacyPlaylistKey
          : field === 'playQueuePaths' ? options.legacyQueueKey : undefined;
        if (legacyKey && localStore.getString(legacyKey) !== null) localStore.remove(legacyKey);
      } catch (error) {
        // A queue exceeding the storage quota must not block smaller updates.
        failed.add(field);
        console.warn('Failed to persist player state field:', field, error);
      }
    }
    return failed;
  },
};
