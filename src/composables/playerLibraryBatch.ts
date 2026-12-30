import { storeToRefs } from 'pinia';
import type { Song } from '../types';

import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { useCollectionsStore } from '../features/collections/store';
import { removeSongPathsFromPlaybackState } from './playbackCleanup';
import { isProfilingEnabled } from '../utils/profiling';

const LIBRARY_SCAN_BATCH_FLUSH_MS = 120;

export interface LibraryScanBatchPayload {
  added_paths?: string[];
  updated_paths?: string[];
  songs?: Song[];
  deleted_paths: string[];
  excluded_paths?: string[];
}

interface CreatePlayerLibraryBatchDeps {
  refreshScannedMetadata?: (paths: string[]) => void;
  stopPlayback?: () => Promise<void>;
  createSongLookup: (fallbackSongs?: Song[]) => Map<string, Song>;
}

export const createPlayerLibraryBatch = ({
  stopPlayback,
  createSongLookup,
  refreshScannedMetadata,
}: CreatePlayerLibraryBatchDeps) => {
  const libraryStore = useLibraryStore();
  const playbackStore = usePlaybackStore();
  const collectionsStore = useCollectionsStore();
  const { canonicalSongPaths } = storeToRefs(libraryStore);
  const { currentSong, playQueuePaths, tempQueuePaths } = storeToRefs(playbackStore);
  let libraryScanBatchFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingAdditions = new Set<string>();
  const pendingUpdates = new Set<string>();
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

    const pendingSongsCount = pendingAdditions.size + pendingUpdates.size;
    const pendingDeletedCount = pendingLibraryScanDeletedPaths.size;
    if (!pendingSongsCount && !pendingDeletedCount) return;

    const startTime = isProfilingEnabled() ? performance.now() : 0;
    if (pendingAdditions.size || pendingDeletedCount) {
      libraryStore.patchLibrarySongPaths({
        added_paths: [...pendingAdditions],
        deleted_paths: [...pendingLibraryScanDeletedPaths],
      });
    }
    const activePath = playbackStore.currentSongPath;
    if (activePath && pendingAdditions.has(activePath)) pendingUpdates.add(activePath);
    if (pendingUpdates.size) refreshScannedMetadata?.([...pendingUpdates]);
    pendingAdditions.clear();
    pendingUpdates.clear();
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

  const applyLibraryScanBatch = (payload: LibraryScanBatchPayload) => {
    const added = payload.added_paths ?? payload.songs?.map(song => song.path) ?? [];
    const updated = payload.updated_paths ?? [];

    for (const deletedPath of payload.deleted_paths ?? []) {
      pendingLibraryScanDeletedPaths.add(deletedPath);
      pendingAdditions.delete(deletedPath);
      pendingUpdates.delete(deletedPath);
    }

    // Excluding files only changes library membership. Keep their collection
    // and playback references so cancelling the exclusion can restore them.
    const excludedPaths = new Set(payload.excluded_paths ?? []);
    const deletedPaths = (payload.deleted_paths ?? []).filter(path => !excludedPaths.has(path));
    for (const collector of deletionCollectors) {
      for (const path of deletedPaths) collector.add(path);
      for (const path of added) collector.delete(path);
      for (const path of updated) collector.delete(path);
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

    for (const path of added) {
      pendingLibraryScanDeletedPaths.delete(path);
      pendingAdditions.add(path);
    }
    for (const path of updated) {
      if (pendingLibraryScanDeletedPaths.delete(path)) pendingAdditions.add(path);
      pendingUpdates.add(path);
    }
    scheduleLibraryScanBatchFlush();
  };

  const dispose = () => {
    if (libraryScanBatchFlushTimer) {
      clearTimeout(libraryScanBatchFlushTimer);
      libraryScanBatchFlushTimer = null;
    }
    pendingAdditions.clear();
    pendingUpdates.clear();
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
