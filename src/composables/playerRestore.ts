import type { HistoryItem, Song } from '../types';
import { playerStorage, playerStorageKeys, type PlaybackPosition } from '../services/storage/playerStorage';
import { clampTrackTime, trackDurationMs } from '../features/playback/trackTime';
import { historyApi } from '../services/tauri/historyApi';
import { useCollectionsStore } from '../features/collections/store';
import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { useCoverCache } from './useCoverCache';
import { useLibrarySongResolver } from './useLibrarySongResolver';

interface PlayerRestoreKeys {
  playerPlaylistPaths: string;
  playerQueuePaths: string;
  legacyPlayerPlaylist: string;
  legacyPlayerQueue: string;
  legacyPlayerHistory: string;
}

interface CreatePlayerRestoreDeps {
  keys: PlayerRestoreKeys;
  readStoredHistory: (key: string) => HistoryItem[];
  readStoredSongArray: (key: string) => Song[];
  hasPlaybackIntent: () => boolean;
  readStoredStringArray: (key: string) => string[] | null;
  loadLibrarySongsFromCache: () => Promise<void>;
}

export const createPlayerRestore = ({
  keys,
  readStoredHistory,
  readStoredSongArray,
  hasPlaybackIntent,
  readStoredStringArray,
  loadLibrarySongsFromCache,
}: CreatePlayerRestoreDeps) => {
  const collectionsStore = useCollectionsStore();
  const libraryStore = useLibraryStore();
  const playbackStore = usePlaybackStore();
  const { loadCover, retainFullCoverPaths } = useCoverCache();
  const { loadSong, rememberSongs } = useLibrarySongResolver();

  const restoreRecentHistory = async () => {
    const legacyHistory = readStoredHistory(keys.legacyPlayerHistory);

    try {
      const records = await historyApi.getRecentHistory(200);
      if (records.length > 0) {
        collectionsStore.setRecentSongs(records
          .map(record => ({
            path: record.songPath,
            playedAt: record.playedAt,
          })));

        if (collectionsStore.recentSongs.length > 0) {
          playerStorage.remove(keys.legacyPlayerHistory);
          return;
        }
      }
    } catch (error) {
      console.warn('get_recent_history failed:', error);
    }

    if (legacyHistory.length === 0) {
      collectionsStore.setRecentSongs([]);
      return;
    }

    collectionsStore.setRecentSongs(legacyHistory.slice(0, 200));

    const importedEntries = legacyHistory.map(item => ({
      songPath: item.path,
      playedAt: Math.floor(item.playedAt / 1000),
    }));

    try {
      await historyApi.importRecentHistory(importedEntries);
      playerStorage.remove(keys.legacyPlayerHistory);
    } catch (error) {
      console.warn('import_recent_history failed:', error);
    }
  };

  const initialQueue = playbackStore.playQueuePaths;
  const restorePathBackedState = async (position: PlaybackPosition | null) => {
    // A play request can already be resolving a song before currentSong changes.
    const canRestore = (queue: string[]) => !playbackStore.hasExternalStartupFile && !hasPlaybackIntent()
      && !playbackStore.currentSongPath && !playbackStore.seekRevision && playbackStore.playQueuePaths === queue;
    await playbackStore.startupPathsPromise;
    if (initialQueue.length || !canRestore(initialQueue)) return;

    const legacySongList = readStoredSongArray(keys.legacyPlayerPlaylist);
    const legacyQueue = readStoredSongArray(keys.legacyPlayerQueue);
    const legacyLastSong = playerStorage.readSong(playerStorageKeys.legacyLastSong);
    const fallbackSongs = [
      ...legacySongList,
      ...legacyQueue,
      ...(legacyLastSong ? [legacyLastSong] : []),
    ];

    if (libraryStore.canonicalSongPaths.length === 0) {
      await loadLibrarySongsFromCache();
      if (!canRestore(initialQueue)) return;
    }

    const storedSongListPaths = readStoredStringArray(keys.playerPlaylistPaths)
      ?? legacySongList.map(song => song.path);
    const storedQueuePaths = readStoredStringArray(keys.playerQueuePaths)
      ?? legacyQueue.map(song => song.path);

    rememberSongs(fallbackSongs);
    libraryStore.setSourceSongOrder(storedSongListPaths);
    playbackStore.playQueuePaths = storedQueuePaths;

    if (!position) return;
    const { path, time } = position;
    const loaded = await loadSong(path).catch(error => {
      console.warn('Failed to load the last song', error);
      return null;
    });
    if (!canRestore(storedQueuePaths)) return;
    const song = loaded?.path === path ? loaded : playbackStore.resolveStateSong(path, fallbackSongs);
    if (!song || song.path !== path) return;

    playbackStore.currentSong = song;
    playbackStore.currentTime = clampTrackTime(time, trackDurationMs(song));
    playbackStore.isSongLoaded = false;
    loadCover(song.cue_source_path || path)
      .then(cover => {
        if (hasPlaybackIntent() || playbackStore.currentSongPath !== path) return;
        playbackStore.currentCover = cover || '';
        playbackStore.currentCoverPath = cover ? path : '';
        playbackStore.currentCoverFull = playbackStore.currentCover;
        retainFullCoverPaths([]);
      })
      .catch(() => {});
  };

  return {
    restoreRecentHistory,
    restorePathBackedState,
  };
};
