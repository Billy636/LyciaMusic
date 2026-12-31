import type { PlaybackSource } from '../features/songNotification/settings';
import { storeToRefs } from 'pinia';
import { ref } from 'vue';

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
    orderId?: number;
    cycle?: unknown;
    history?: unknown;
    future?: unknown;
  }>(playerStorageKeys.shuffleState);
  const savedOrder = savedShuffle?.version === 2
    ? playerStorage.readObject<{ id: number; paths: string[] }>(playerStorageKeys.shuffleOrder)
    : null;
  const restoredShuffle = savedShuffle?.version === 1
    || (savedOrder && savedOrder.id === savedShuffle?.orderId) ? savedShuffle : null;
  const readHistory = (value: unknown): string[] => Array.isArray(value)
    ? value.filter((path): path is string => typeof path === 'string' && !!path).slice(-SHUFFLE_HISTORY_LIMIT)
    : [];
  const shuffleCycle = createShuffleCycle(restoredShuffle?.cycle, restoredShuffle ? savedOrder?.paths : undefined);
  const shuffleHistory = readHistory(restoredShuffle?.history);
  const shuffleFuture = readHistory(restoredShuffle?.future);
  let navigationRequestId = 0;
  const navigating = ref(false);

  let orderId = savedOrder?.id ?? 0;
  let savedRevision = savedOrder && restoredShuffle ? 0 : -1;
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  let shuffleDirty = false;
  const flushShuffle = () => {
    clearTimeout(persistTimer);
    persistTimer = undefined;
    if (!shuffleDirty) return;
    try {
      const { revision, order, progress } = shuffleCycle.snapshot();
      if (revision !== savedRevision) {
        const id = orderId + 1;
        playerStorage.setString(playerStorageKeys.shuffleOrder, JSON.stringify({ id, paths: order }));
        savedRevision = revision;
        orderId = id;
      }
      playerStorage.setString(playerStorageKeys.shuffleState, JSON.stringify({
        version: 2,
        orderId,
        cycle: progress,
        history: shuffleHistory,
        future: shuffleFuture,
      }));
      shuffleDirty = false;
    } catch (error) {
      console.warn('Failed to save shuffle progress:', error);
    }
  };
  const persistShuffle = () => {
    shuffleDirty = true;
    if (persistTimer === undefined) persistTimer = setTimeout(flushShuffle, 200);
  };

  const cancelPendingNavigation = () => {
    navigationRequestId += 1;
    navigating.value = false;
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
    if (!options.preserveQueue) cancelPendingNavigation();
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
        if (shuffleCycle.has(stack[index], paths, current)) {
          return { kind: 'remembered', path: stack[index], stack, index } as const;
        }
      }
      return { kind: 'random', path: shuffleCycle.peekNext(paths, current) } as const;
    }
    const index = (paths.indexOf(current ?? '') + (next ? 1 : -1) + paths.length) % paths.length;
    return { kind: 'ordered', path: paths[index], paths, index } as const;
  };

  const consumeTarget = (
    target: NonNullable<ReturnType<typeof resolveTarget>>,
    source?: PlaybackSource,
  ): QueuePlaySongOptions | undefined => {
    const options: QueuePlaySongOptions = { preserveQueue: true };
    if (source) options.source = source;
    if (target.kind === 'temporary') {
      if (tempQueuePaths.value[0] !== target.path) return;
      options.playlistId = null;
      options.clearShuffleFuture = false;
      tempQueuePaths.value = tempQueuePaths.value.slice(1);
    } else if (target.kind === 'remembered') {
      target.stack.length = target.index;
      options.clearShuffleFuture = false;
    }
    return options;
  };

  const resolveCrossfadeTarget = () => {
    if (!currentSong.value || playMode.value === 1 || navigating.value) return;
    const target = resolveTarget('next');
    if (target?.path && target.path !== currentSong.value.path) return target;
  };

  const peekNextSong = async (): Promise<Song | undefined> => {
    const path = resolveCrossfadeTarget()?.path;
    if (!path) return;
    const cached = getCachedSong(path);
    if (cached) return cached;

    const requestId = navigationRequestId;
    const song = await loadSong(path).catch(() => null);
    if (requestId !== navigationRequestId || song?.path !== path) return;
    if (resolveCrossfadeTarget()?.path === path) return song;
  };

  // The queue may change while the decoder prepares the preview.
  const takeCrossfadeTarget = (path: string): QueuePlaySongOptions | undefined => {
    const target = resolveCrossfadeTarget();
    if (target && target.path === path) return consumeTarget(target, 'auto');
  };

  const navigate = async (direction: 'next' | 'previous', source?: PlaybackSource) => {
    const target = resolveTarget(direction);
    if (!target?.path) return;
    cancelTrackInterval?.();
    const requestId = ++navigationRequestId;
    navigating.value = true;
    try {
      const song = getCachedSong(target.path) ?? await loadSong(target.path);
      if (requestId !== navigationRequestId) return;
      const options = consumeTarget(target, source);
      if (!options) return;
      if (!song) {
        if (playMode.value === 2) {
          shuffleCycle.discard(target.path);
          persistShuffle();
        }
        return;
      }
      if (target.kind === 'remembered' && direction === 'previous') {
        if (currentSong.value) pushBounded(shuffleFuture, currentSong.value.path);
        options.updateShuffleHistory = false;
      }
      const playing = playSong(song, options);
      if (target.kind === 'ordered') preloadAdjacentSongs(target.paths, target.index);
      await playing;
    } catch (error) {
      if (requestId === navigationRequestId) console.warn('Failed to navigate playback queue:', error);
    } finally {
      if (requestId === navigationRequestId) navigating.value = false;
    }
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
    flushShuffle,
    resetShuffleState,
    handleBeforePlay,
    isNavigating: () => navigating.value,
    peekSwitchPath: (direction: 'next' | 'previous') => resolveTarget(direction)?.path,
    peekNextSong,
    takeCrossfadeTarget,
    nextSong: (source?: PlaybackSource) => void navigate('next', source),
    prevSong: (source?: PlaybackSource) => void navigate('previous', source),
    clearQueue,
    removeSongFromQueue,
    addSongToQueue,
    addSongsToQueue,
    addSongPathsToQueue,
    toggleMode,
    playNext,
  };
};
