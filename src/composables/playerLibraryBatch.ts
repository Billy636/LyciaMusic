import { storeToRefs } from 'pinia';
import type { Song } from '../types';

import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { useCollectionsStore } from '../features/collections/store';
import { removeSongPathsFromPlaybackState } from './playbackCleanup';
import { isProfilingEnabled } from '../utils/profiling';

const LIBRARY_SCAN_BATCH_FLUSH_MS = 120;

interface CreatePlayerLibraryBatchDeps {
  stopPlayback?: () => Promise<void>;
  createSongLookup: (fallbackSongs?: Song[]) => Map<string, Song>;
}

export const createPlayerLibraryBatch = ({
  stopPlayback,
  createSongLookup,
}: CreatePlayerLibraryBatchDeps) => {
  const libraryStore = useLibraryStore();
  const playbackStore = usePlaybackStore();
  const collectionsStore = useCollectionsStore();
  const { canonicalSongPaths } = storeToRefs(libraryStore);
  const { currentSong, playQueuePaths, tempQueuePaths } = storeToRefs(playbackStore);
  let libraryScanBatchFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingLibraryScanSongs = new Map<string, Song>();
  const pendingLibraryScanDeletedPaths = new Set<string>();
  const deletionCollectors = new Set<Set<string>>();

  // A missing index entry alone does not prove that the file was deleted.
  const collectScanDeletions = async <T>(scan: () => Promise<T>) => {
    const deleted = new Set<string>();
    deletionCollectors.add(deleted);
    try {
      return { result: await scan(), deleted };
    } finally {
      deletionCollectors.delete(deleted);
    }
  };

  const refreshStateSongReferences = (fallbackSongs: Song[] = []) => {
    const lookup = createSongLookup(fallbackSongs);

    if (currentSong.value?.path) {
      currentSong.value = lookup.get(currentSong.value.path) ?? currentSong.value;
    }
  };

  const flushBufferedLibraryScanBatch = () => {
    if (libraryScanBatchFlushTimer) {
      clearTimeout(libraryScanBatchFlushTimer);
      libraryScanBatchFlushTimer = null;
    }

    if (pendingLibraryScanSongs.size === 0 && pendingLibraryScanDeletedPaths.size === 0) {
      return;
    }

    const startTime = isProfilingEnabled() ? performance.now() : 0;
    const pendingSongsCount = pendingLibraryScanSongs.size;
    const pendingDeletedCount = pendingLibraryScanDeletedPaths.size;

    libraryStore.patchLibrarySongPaths({
      added_paths: Array.from(pendingLibraryScanSongs.keys()),
      deleted_paths: Array.from(pendingLibraryScanDeletedPaths.values()),
    });
    const activeSongUpdate = currentSong.value?.path
      ? pendingLibraryScanSongs.get(currentSong.value.path)
      : null;
    if (activeSongUpdate) {
      currentSong.value = activeSongUpdate;
    }

    pendingLibraryScanSongs.clear();
    pendingLibraryScanDeletedPaths.clear();

    if (isProfilingEnabled()) {
      const duration = performance.now() - startTime;
      console.log(`[Profiling] flushBufferedLibraryScanBatch took ${duration.toFixed(2)}ms (added/updated batch: ${pendingSongsCount}, deleted: ${pendingDeletedCount}, total canonical: ${canonicalSongPaths.value.length})`);
    }
  };

  const scheduleLibraryScanBatchFlush = () => {
    if (libraryScanBatchFlushTimer) return;
    libraryScanBatchFlushTimer = setTimeout(() => {
      flushBufferedLibraryScanBatch();
    }, LIBRARY_SCAN_BATCH_FLUSH_MS);
  };

  const applyLibraryScanBatch = (payload: {
    songs: Song[];
    deleted_paths: string[];
    excluded_paths?: string[];
  }) => {
    const incomingSongs = Array.isArray(payload.songs) ? payload.songs : [];

    for (const deletedPath of payload.deleted_paths ?? []) {
      pendingLibraryScanDeletedPaths.add(deletedPath);
      pendingLibraryScanSongs.delete(deletedPath);
    }

    // Excluding files only changes library membership. Keep their collection
    // and playback references so cancelling the exclusion can restore them.
    const excludedPaths = new Set(payload.excluded_paths ?? []);
    const deletedPaths = (payload.deleted_paths ?? []).filter(path => !excludedPaths.has(path));
    for (const collector of deletionCollectors) {
      for (const path of deletedPaths) collector.add(path);
      for (const song of incomingSongs) collector.delete(song.path);
    }
    if (deletedPaths.length > 0) {
      const deletedSet = new Set(deletedPaths);
      if (currentSong.value && deletedSet.has(currentSong.value.path)) {
        void stopPlayback?.().catch(error => console.warn('Failed to stop missing song:', error));
      }
      removeSongPathsFromPlaybackState({
        playQueuePaths,
        tempQueuePaths,
        currentSong,
      }, deletedPaths);
      collectionsStore.favoritePaths = collectionsStore.favoritePaths.filter(path => !deletedSet.has(path));
      collectionsStore.playlists.forEach((playlist) => {
        if (playlist.importData?.linked) return;
        playlist.songPaths = playlist.songPaths.filter(path => !deletedSet.has(path));
      });
      collectionsStore.recentSongs = collectionsStore.recentSongs.filter(item => !deletedSet.has(item.path));
    }

    for (const song of incomingSongs) {
      if (!song?.path) continue;
      pendingLibraryScanDeletedPaths.delete(song.path);
      pendingLibraryScanSongs.set(song.path, song);
    }

    scheduleLibraryScanBatchFlush();
  };

  const dispose = () => {
    if (libraryScanBatchFlushTimer) {
      clearTimeout(libraryScanBatchFlushTimer);
      libraryScanBatchFlushTimer = null;
    }
    pendingLibraryScanSongs.clear();
    pendingLibraryScanDeletedPaths.clear();
  };

  return {
    collectScanDeletions,
    applyLibraryScanBatch,
    flushBufferedLibraryScanBatch,
    refreshStateSongReferences,
    dispose,
  };
};
