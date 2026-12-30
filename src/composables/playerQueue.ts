import type { PlaybackSource } from '../features/songNotification/settings';
import { storeToRefs } from 'pinia';

import { playbackApi } from '../services/tauri/playbackApi';
import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { createShuffleCycle } from '../features/playback/shuffle';
import { playerStorage, playerStorageKeys } from '../services/storage/playerStorage';
import type { Song } from '../types';
import { useLibrarySongResolver } from './useLibrarySongResolver';

interface QueuePlaySongOptions {
  playlistId?: string | null;
  source?: PlaybackSource;
  updateShuffleHistory?: boolean;
  clearShuffleFuture?: boolean;
  preserveQueue?: boolean;
  insertAfterCurrent?: boolean;
}

interface CreatePlayerQueueDeps {
  playSong: (song: Song, options?: QueuePlaySongOptions) => void | Promise<void>;
  stopPlaybackRuntime: () => void;
  stopPlaybackAndReset?: () => Promise<void>;
  cancelTrackInterval?: () => void;
  showToast: (message: string, type: 'success' | 'info' | 'error') => void;
}

export const createPlayerQueue = ({
  playSong,
  stopPlaybackRuntime,
  stopPlaybackAndReset,
  cancelTrackInterval,
  showToast,
}: CreatePlayerQueueDeps) => {
  const SHUFFLE_HISTORY_LIMIT = 256;
  const libraryStore = useLibraryStore();
  const playbackStore = usePlaybackStore();
  const {
    currentSong,
    isPlaying,
    playMode,
    playQueuePaths,
    tempQueuePaths,
  } = storeToRefs(playbackStore);
  const { loadSong, loadSongs, peekSong, rememberSongs } = useLibrarySongResolver();
  const savedShuffle = playerStorage.readObject<{
    version?: number;
    cycle?: unknown;
    history?: unknown;
    future?: unknown;
  }>(playerStorageKeys.shuffleState);
  const restoredShuffle = savedShuffle?.version === 1 ? savedShuffle : null;
  const readHistory = (value: unknown): string[] => Array.isArray(value)
    ? value.filter((path): path is string => typeof path === 'string' && !!path).slice(-SHUFFLE_HISTORY_LIMIT)
    : [];
  const shuffleCycle = createShuffleCycle(restoredShuffle?.cycle);
  const shuffleHistory = readHistory(restoredShuffle?.history);
  const shuffleFuture = readHistory(restoredShuffle?.future);
  let navigationRequestId = 0;

  const persistShuffle = () => {
    try {
      playerStorage.setString(playerStorageKeys.shuffleState, JSON.stringify({
        version: 1,
        cycle: shuffleCycle.snapshot(),
        history: shuffleHistory,
        future: shuffleFuture,
      }));
    } catch (error) {
      console.warn('Failed to save shuffle progress:', error);
    }
  };

  const cancelPendingNavigation = () => {
    navigationRequestId += 1;
  };

  const resetShuffleState = () => {
    cancelPendingNavigation();
    shuffleHistory.length = 0;
    shuffleFuture.length = 0;
    shuffleCycle.reset();
    persistShuffle();
  };

  const pushBounded = (target: string[], path: string) => {
    target.push(path);
    if (target.length > SHUFFLE_HISTORY_LIMIT) {
      target.splice(0, target.length - SHUFFLE_HISTORY_LIMIT);
    }
  };

  const handleBeforePlay = (song: Song, options: QueuePlaySongOptions = {}) => {
    if (!options.preserveQueue) navigationRequestId += 1;
    const shouldUpdateShuffleHistory = options.updateShuffleHistory ?? true;
    const shouldClearShuffleFuture = options.clearShuffleFuture ?? true;
    const previousSong = currentSong.value;

    if (
      playMode.value === 2 &&
      shouldUpdateShuffleHistory &&
      previousSong &&
      previousSong.path !== song.path
    ) {
      pushBounded(shuffleHistory, previousSong.path);
      if (shouldClearShuffleFuture) {
        shuffleFuture.length = 0;
      }
    }
    if (playMode.value === 2) {
      shuffleCycle.record(song.path, getNavigationPaths(), previousSong?.path);
    } else {
      shuffleCycle.remember(song.path);
    }
    persistShuffle();
  };

  const getNavigationPaths = () =>
    playQueuePaths.value.length ? playQueuePaths.value : libraryStore.sourceSongPaths;

  const getCachedSong = (path: string | undefined) => {
    if (!path) return null;
    if (currentSong.value?.path === path) return currentSong.value;
    return playbackStore.getKnownSongByPath(path) ?? peekSong(path);
  };

  const preloadAdjacentSongs = (paths: string[], activeIndex: number) => {
    if (paths.length < 2 || activeIndex < 0) {
      return;
    }
    const nextPaths = [
      paths[(activeIndex + 1) % paths.length],
      paths[(activeIndex + 2) % paths.length],
    ].filter((path, index, values) => !!path && values.indexOf(path) === index);
    void loadSongs(nextPaths).catch(() => {});
  };

  const playPath = (path: string | undefined, options: QueuePlaySongOptions = {}) => {
    if (!path) return;
    cancelTrackInterval?.();
    const requestId = ++navigationRequestId;
    const playOptions: QueuePlaySongOptions = {
      preserveQueue: true,
      ...options,
    };
    const cachedSong = getCachedSong(path);
    if (cachedSong) {
      void playSong(cachedSong, playOptions);
      return;
    }
    void loadSong(path)
      .then((song) => {
        if (requestId !== navigationRequestId) return;
        if (song) {
          void playSong(song, playOptions);
        } else if (playMode.value === 2) {
          shuffleCycle.discard(path);
          persistShuffle();
        }
      })
      .catch(() => {});
  };

  // Previews use the same candidate without consuming queue or history entries.
  const resolveTarget = (direction: 'next' | 'previous') => {
    const next = direction === 'next';
    if (next && tempQueuePaths.value[0]) {
      return { kind: 'temporary', path: tempQueuePaths.value[0] } as const;
    }
    const paths = getNavigationPaths();
    if (!paths.length) return;
    const current = currentSong.value?.path;
    if (playMode.value === 2) {
      const stack = next ? shuffleFuture : shuffleHistory;
      for (let index = stack.length - 1; index >= 0; index--) {
        if (paths.includes(stack[index])) {
          return { kind: 'remembered', path: stack[index], stack, index } as const;
        }
      }
      return { kind: 'random', path: shuffleCycle.peekNext(paths, current) } as const;
    }
    const index = (paths.indexOf(current ?? '') + (next ? 1 : -1) + paths.length) % paths.length;
    return { kind: 'ordered', path: paths[index], paths, index } as const;
  };

  const navigate = (direction: 'next' | 'previous', source?: PlaybackSource) => {
    const target = resolveTarget(direction);
    if (!target?.path) return;
    const options: QueuePlaySongOptions = source ? { source } : {};
    if (target.kind === 'temporary') {
      options.playlistId = null;
      tempQueuePaths.value = tempQueuePaths.value.slice(1);
    }
    if (target.kind === 'remembered') {
      target.stack.length = target.index;
      options.clearShuffleFuture = false;
      if (direction === 'previous') {
        if (currentSong.value) pushBounded(shuffleFuture, currentSong.value.path);
        options.updateShuffleHistory = false;
      }
    }
    playPath(target.path, options);
    if (target.kind === 'ordered') preloadAdjacentSongs(target.paths, target.index);
  };

  const clearQueue = async () => {
    cancelTrackInterval?.();
    playQueuePaths.value = [];
    tempQueuePaths.value = [];
    resetShuffleState();

    if (stopPlaybackAndReset) return stopPlaybackAndReset();
    if (isPlaying.value) {
      await playbackApi.pauseAudio();
      isPlaying.value = false;
    }

    stopPlaybackRuntime();
    currentSong.value = null;
  };

  const removeSongFromQueue = (song: Song) => {
    playQueuePaths.value = playQueuePaths.value.filter(path => path !== song.path);
    tempQueuePaths.value = tempQueuePaths.value.filter(path => path !== song.path);
  };

  const appendUniquePaths = (existing: string[], incoming: string[]) => {
    const seen = new Set(existing);
    const result = [...existing];
    incoming.forEach((path) => {
      if (path && !seen.has(path)) {
        seen.add(path);
        result.push(path);
      }
    });
    return result;
  };

  const addSongToQueue = (song: Song) => {
    rememberSongs([song]);
    playQueuePaths.value = appendUniquePaths(playQueuePaths.value, [song.path]);
    showToast('已添加到播放队列', 'success');
  };

  const addSongsToQueue = (songs: Song[]) => {
    if (songs.length === 0) return;
    rememberSongs(songs);
    playQueuePaths.value = appendUniquePaths(playQueuePaths.value, songs.map(song => song.path));
    showToast(`已添加 ${songs.length} 首歌曲到播放队列`, 'success');
  };

  const addSongPathsToQueue = (paths: string[]) => {
    if (!paths.length) return;
    const next = appendUniquePaths(playQueuePaths.value, paths);
    const added = next.length - playQueuePaths.value.length;
    if (!added) {
      showToast('歌曲已在播放队列中', 'info');
      return;
    }
    playQueuePaths.value = next;
    showToast(`已添加 ${added} 首歌曲到播放队列`, 'success');
  };

  const toggleMode = () => {
    playMode.value = (playMode.value + 1) % 3;
    resetShuffleState();
  };

  const playNext = (song: Song) => {
    rememberSongs([song]);
    tempQueuePaths.value = [song.path, ...tempQueuePaths.value.filter(path => path !== song.path)];
  };

  return {
    cancelPendingNavigation,
    resetShuffleState,
    handleBeforePlay,
    peekSwitchPath: (direction: 'next' | 'previous') => resolveTarget(direction)?.path,
    nextSong: (source?: PlaybackSource) => navigate('next', source),
    prevSong: (source?: PlaybackSource) => navigate('previous', source),
    clearQueue,
    removeSongFromQueue,
    addSongToQueue,
    addSongsToQueue,
    addSongPathsToQueue,
    toggleMode,
    playNext,
  };
};
