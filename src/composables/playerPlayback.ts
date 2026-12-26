import type { PlaybackSource } from '../features/songNotification/settings';
import { storeToRefs } from 'pinia';
import { watch } from 'vue';
import type { Song } from '../types';
import { playbackApi } from '../services/tauri/playbackApi';
import { usePlaybackStore } from '../features/playback/store';
import { useSettingsStore } from '../features/settings/store';
import { useUiStore } from '../shared/stores/ui';
import { useCoverCache } from './useCoverCache';
import { useRenderingPower } from './renderingPower';

export interface PlaySongOptions {
  // An explicit null bypasses queue attribution for temporary tracks and auditions.
  playlistId?: string | null;
  replaceQueueOrigin?: boolean;
  source?: PlaybackSource;
  updateShuffleHistory?: boolean;
  clearShuffleFuture?: boolean;
  preserveQueue?: boolean;
  insertAfterCurrent?: boolean;
  startTime?: number;
}

interface SeekCompletedPayload {
  request_id: number;
  time: number;
}

export interface PlaybackErrorPayload {
  playbackId: number;
  message: string;
}

export interface PlaybackFinishedPayload {
  playbackId: number;
}

export interface PlaybackStartedPayload {
  playbackId: number;
}

interface CreatePlayerPlaybackDeps {
  getDisplaySongPaths?: () => string[];
  getDisplaySongList?: () => Song[];
  addToHistory: (song: Song, playlistId?: string) => void | Promise<void>;
  loadLyrics: () => void | Promise<void>;
  handleAutoNext: () => void;
  onPlaybackError?: (message: string) => void;
  onBeforePlay?: (song: Song, options: PlaySongOptions) => void;
  resolveSongForPlayback?: (song: Song) => Promise<Song>;
}

let progressTimerId: ReturnType<typeof setTimeout> | null = null;
let syncIntervalId: ReturnType<typeof setInterval> | null = null;
let playRequestId = 0;
let latestSeekRequestId = 0;
let playbackAnchorTime = 0;
let playbackStartOffset = 0;
let isSeeking = false;

const getSmtcTitle = (song: Song) => song.title?.trim() || song.name.replace(/\.[^/.]+$/, '');
const trackDurationMs = (song: Song) => {
  const start = song.cue_start_offset ?? 0;
  const end = song.cue_end_offset;
  if (song.cue_source_path && end != null && end > start) return end - start;
  return Math.round(song.duration * 1000);
};
const NORMAL_PROGRESS_UPDATE_MS = 100;
const LOW_POWER_PROGRESS_UPDATE_MS = 1000;

export const createPlayerPlayback = ({
  getDisplaySongPaths,
  getDisplaySongList,
  addToHistory,
  loadLyrics,
  handleAutoNext,
  onPlaybackError,
  onBeforePlay,
  resolveSongForPlayback,
}: CreatePlayerPlaybackDeps) => {
  const resolveDisplaySongPaths = () =>
    getDisplaySongPaths?.() ?? getDisplaySongList?.().map(song => song.path) ?? [];
  const playbackStore = usePlaybackStore();
  const settingsStore = useSettingsStore();
  const uiStore = useUiStore();
  const { isMainWindowLowPower } = useRenderingPower();
  const {
    loadCover,
    loadCoverPath,
    loadFullCoverPath,
    primeCoverPath,
    loadFullCover,
    peekCoverUrl,
    peekCoverPath,
    getFullCoverUrl,
    preloadPriorityCovers,
    preloadFullCovers,
    retainFullCoverPaths,
  } = useCoverCache();
  const {
    currentCover,
    currentCoverPath,
    currentCoverFull,
    currentSong,
    currentTime,
    isPlaying,
    isSongLoaded,
    currentPlaybackId,
    playQueuePaths,
    playMode,
    tempQueuePaths,
  } = storeToRefs(playbackStore);
  const { showPlayerDetail } = storeToRefs(uiStore);
  let runtimeGeneration = 0;
  let playbackIntentId = 0;
  let pendingPlayRequest: number | null = null;
  let activePlaybackRequest: number | null = null;
  let failedPlaybackId: number | null = null;
  let finishedPlaybackId: number | null = null;
  let queueOrigin: { id: string; paths: Set<string> } | undefined;
  let activePlaylistId: string | undefined;
  const stopQueueOriginWatcher = watch(playQueuePaths, paths => {
    if (!paths.length) queueOrigin = undefined;
  }, { flush: 'sync' });
  let activeSource: PlaybackSource = 'direct';
  let startedPlaybackId: number | null = null;
  let lastStartedSongPath: string | null | undefined;
  const pendingPlaybackErrors = new Map<number, PlaybackErrorPayload>();
  const pendingPlaybackFinished = new Set<number>();
  const pendingPlaybackStarted = new Set<number>();

  const buildQueueWithInsertedPath = (songPath: string, previousPath: string | null, queue: string[]) => {
    if (previousPath === songPath) {
      return queue.length > 0 ? [...queue] : [songPath];
    }

    const queueWithoutSong = queue.filter(path => path !== songPath);

    if (!previousPath) {
      return [songPath];
    }

    const baseQueue = queueWithoutSong.length > 0 ? queueWithoutSong : [previousPath];
    const currentIndex = baseQueue.indexOf(previousPath);

    if (currentIndex === -1) {
      return [previousPath, songPath, ...baseQueue];
    }

    return [
      ...baseQueue.slice(0, currentIndex + 1),
      songPath,
      ...baseQueue.slice(currentIndex + 1),
    ];
  };

  const getLikelyFullCoverPaths = (song: Song) => {
    const retainedPaths: string[] = [song.path];
    const pushUniquePath = (path: string | undefined) => {
      if (!path || retainedPaths.includes(path)) {
        return;
      }

      retainedPaths.push(path);
    };

    pushUniquePath(tempQueuePaths.value[0]);

    const queue = playQueuePaths.value;
    const currentIndex = queue.indexOf(song.path);
    if (currentIndex >= 0 && queue.length > 1) {
      pushUniquePath(queue[(currentIndex - 1 + queue.length) % queue.length]);
      pushUniquePath(queue[(currentIndex + 1) % queue.length]);
    }

    return retainedPaths.slice(0, 4);
  };

  const prepareDetailFullCovers = (song: Song) => {
    if (!showPlayerDetail.value) {
      return [];
    }

    const retainedPaths = getLikelyFullCoverPaths(song);
    retainFullCoverPaths(retainedPaths);
    return retainedPaths;
  };

  const getLikelyThumbnailPaths = (song: Song) => {
    const paths: string[] = [];
    const pushUniquePath = (path: string | undefined) => {
      if (!path || paths.includes(path)) {
        return;
      }
      paths.push(path);
    };

    pushUniquePath(song.path);
    pushUniquePath(tempQueuePaths.value[0]);

    const queue = playQueuePaths.value;
    const currentIndex = queue.indexOf(song.path);
    if (currentIndex >= 0 && queue.length > 1) {
      pushUniquePath(queue[(currentIndex - 1 + queue.length) % queue.length]);
      pushUniquePath(queue[(currentIndex + 1) % queue.length]);
    }

    if (playMode.value === 2) {
      const randomCandidates = (queue.length ? queue : resolveDisplaySongPaths())
        .filter(path => path !== song.path)
        .slice(0, 5);
      randomCandidates.forEach(pushUniquePath);
    }

    return paths;
  };

  let trackIntervalTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelTrackInterval = () => {
    if (trackIntervalTimer !== null) {
      clearTimeout(trackIntervalTimer);
      trackIntervalTimer = null;
    }
  };

  const stopPlaybackRuntime = () => {
    cancelTrackInterval();
    runtimeGeneration += 1;
    if (progressTimerId !== null) {
      clearTimeout(progressTimerId);
      progressTimerId = null;
    }
    if (syncIntervalId !== null) {
      clearInterval(syncIntervalId);
      syncIntervalId = null;
    }
  };

  const reanchorPlaybackClock = (time: number) => {
    playbackAnchorTime = performance.now();
    playbackStartOffset = time;
    currentTime.value = time;
    playbackStore.clockRevision += 1;
  };

  const startPlaybackRuntime = () => {
    stopPlaybackRuntime();
    const generation = runtimeGeneration;
    reanchorPlaybackClock(currentTime.value);

    const scheduleUpdate = (update: () => void) => {
      progressTimerId = setTimeout(() => {
        progressTimerId = null;
        update();
      }, isMainWindowLowPower.value ? LOW_POWER_PROGRESS_UPDATE_MS : NORMAL_PROGRESS_UPDATE_MS);
    };

    const update = () => {
      if (generation !== runtimeGeneration || !currentSong.value || !isPlaying.value) return;

      const now = performance.now();
      const delta = (now - playbackAnchorTime) / 1000.0;
      currentTime.value = playbackStartOffset + delta;

      // Only the backend's playback-finished event can end a track. Wall time
      // keeps moving during an underrun, and imported duration can be too short.
      scheduleUpdate(update);
    };

    scheduleUpdate(update);
    syncIntervalId = setInterval(async () => {
      if (generation !== runtimeGeneration || !isPlaying.value || isSeeking) return;

      try {
        const rawTime = await playbackApi.getPlaybackProgress();
        if (generation !== runtimeGeneration || !isPlaying.value || isSeeking) return;
        const offsetSec = (currentSong.value?.cue_start_offset || 0) / 1000;
        const adjustedTime = Math.max(0, rawTime - offsetSec);
        if (Math.abs(adjustedTime - currentTime.value) > 0.05) {
          reanchorPlaybackClock(adjustedTime);
        }
      } catch {}
    }, 1000);
  };

  let sessionStartTime: number | null = null;
  let accumulatedTime = 0;
  const pendingPlays = new Set<Promise<void>>();

  const flushPlaySession = () => {
    const song = currentSong.value;
    const currentSession = sessionStartTime === null ? 0 : (Date.now() - sessionStartTime) / 1000;
    const totalDuration = accumulatedTime + currentSession;
    accumulatedTime = 0;
    sessionStartTime = null;
    if (song && totalDuration >= 10) {
      const write = playbackApi.recordPlay({
        songPath: song.path,
        listenedMs: Math.floor(totalDuration * 1000),
        durationMs: trackDurationMs(song),
        title: getSmtcTitle(song),
        artist: song.artist || '',
        album: song.album || '',
        trackNumber: song.track_number,
      })
        .catch(error => console.warn('record_play failed:', error))
        .finally(() => pendingPlays.delete(write));
      pendingPlays.add(write);
    }
    return Promise.all(pendingPlays).then(() => {});
  };

  const stopAfterPlaybackError = (message: string) => {
    flushPlaySession();
    isPlaying.value = false;
    isSongLoaded.value = false;
    isSeeking = false;
    latestSeekRequestId += 1;
    stopPlaybackRuntime();
    onPlaybackError?.(`播放失败：${message}`);
  };

  const handlePlaybackError = (payload: PlaybackErrorPayload) => {
    if (!currentSong.value || payload.playbackId <= 0) return;
    if (payload.playbackId === currentPlaybackId.value) {
      if (failedPlaybackId === payload.playbackId) return;
      failedPlaybackId = payload.playbackId;
      stopAfterPlaybackError(payload.message);
    } else if (pendingPlayRequest === playRequestId) {
      // The audio worker may fail before playAudio's IPC response delivers its
      // ID. Retain the event until that response lets us reject stale attempts.
      pendingPlaybackErrors.set(payload.playbackId, payload);
    }
  };

  const handlePlaybackFinished = (payload: PlaybackFinishedPayload) => {
    if (!currentSong.value || payload.playbackId <= 0) return;
    if (payload.playbackId === currentPlaybackId.value) {
      if (!isPlaying.value || finishedPlaybackId === payload.playbackId) return;
      if (activePlaybackRequest !== playRequestId) return;
      finishedPlaybackId = payload.playbackId;
      const seconds = settingsStore.settings.audio.trackIntervalSeconds ?? 0;
      if (seconds === 0) {
        handleAutoNext();
        return;
      }
      stopPlaybackRuntime();
      flushPlaySession();
      reanchorPlaybackClock(trackDurationMs(currentSong.value) / 1000 || currentTime.value);
      const path = currentSong.value.path;
      trackIntervalTimer = setTimeout(() => {
        trackIntervalTimer = null;
        if (isPlaying.value && currentSong.value?.path === path && currentPlaybackId.value === payload.playbackId) {
          handleAutoNext();
        }
      }, seconds * 1000);
    } else if (pendingPlayRequest === playRequestId) {
      pendingPlaybackFinished.add(payload.playbackId);
    }
  };

  const handlePlaybackStarted = (payload: PlaybackStartedPayload) => {
    const song = currentSong.value;
    if (!song || payload.playbackId <= 0) return;
    if (payload.playbackId === currentPlaybackId.value) {
      if (activePlaybackRequest !== playRequestId || !isSongLoaded.value
        || failedPlaybackId === payload.playbackId || startedPlaybackId === payload.playbackId) return;
      startedPlaybackId = payload.playbackId;
      void addToHistory(song, activePlaylistId);
      const songChanged = lastStartedSongPath !== song.path;
      lastStartedSongPath = song.path;
      if (isPlaying.value && songChanged) {
        playbackStore.songChangeSource = activeSource;
        playbackStore.songChangeRevision += 1;
      }
    } else if (pendingPlayRequest === playRequestId) {
      // The worker may finish opening the track before IPC returns its ID.
      pendingPlaybackStarted.add(payload.playbackId);
    }
  };

  const playSong = async (song: Song, options: PlaySongOptions = {}) => {
    playbackIntentId += 1;
    cancelTrackInterval();
    const requestId = ++playRequestId;
    const resolvedSong = resolveSongForPlayback
      ? await resolveSongForPlayback(song).catch(() => song)
      : song;
    if (requestId !== playRequestId) {
      return;
    }
    song = resolvedSong;
    const previousSong = currentSong.value;
    if (lastStartedSongPath === undefined) {
      // Restoring the selected song must not turn its first resume into a change.
      lastStartedSongPath = previousSong?.path ?? null;
    }

    currentPlaybackId.value = 0;
    pendingPlayRequest = null;
    pendingPlaybackErrors.clear();
    pendingPlaybackFinished.clear();
    pendingPlaybackStarted.clear();
    failedPlaybackId = null;
    finishedPlaybackId = null;
    startedPlaybackId = null;
    isSeeking = false;
    latestSeekRequestId += 1;
    flushPlaySession();
    onBeforePlay?.(song, options);

    const preserveQueue = options.preserveQueue ?? false;
    currentSong.value = song;

    if (!preserveQueue) {
      if (options.insertAfterCurrent) {
        playQueuePaths.value = buildQueueWithInsertedPath(
          song.path,
          previousSong?.path ?? null,
          playQueuePaths.value,
        );
      } else {
        const displaySongPaths = resolveDisplaySongPaths();
        if (displaySongPaths.includes(song.path)) {
          playQueuePaths.value = [...displaySongPaths];
        } else if (!playQueuePaths.value.includes(song.path)) {
          if (playQueuePaths.value.length === 0) {
            playQueuePaths.value = [song.path];
          } else {
            playQueuePaths.value = [...playQueuePaths.value, song.path];
          }
        }
      }
    }

    const retainedFullCoverPaths = prepareDetailFullCovers(song);

    isPlaying.value = true;
    isSongLoaded.value = false;
    const coverLookupPath = song.cue_source_path || song.path;
    const cachedCover = peekCoverUrl(coverLookupPath);
    const cachedCoverPath = peekCoverPath(coverLookupPath) || song.cover_thumb_path || '';
    const cachedFullCoverPath = peekCoverPath(coverLookupPath, 'full');
    const smtcCoverPath = cachedFullCoverPath || cachedCoverPath;
    const persistedCover = primeCoverPath(coverLookupPath, song.cover_thumb_path);
    const cachedFullCover = getFullCoverUrl(coverLookupPath);
    const immediateCover = cachedCover || persistedCover;
    if (immediateCover) {
      currentCover.value = immediateCover;
      currentCoverPath.value = coverLookupPath;
    }
    currentCoverFull.value = cachedFullCover || immediateCover || '';
    preloadPriorityCovers(getLikelyThumbnailPaths(song));
    const currentThumbnailLoad = Promise.all([loadCover(coverLookupPath), loadCoverPath(coverLookupPath)]);
    void currentThumbnailLoad
      .then(([cover]) => {
        if (requestId !== playRequestId || currentSong.value?.path !== song.path) {
          return;
        }

        const normalizedCover = cover || '';
        if (normalizedCover) {
          currentCover.value = normalizedCover;
          currentCoverPath.value = song.path;
        } else if (!immediateCover && currentCoverPath.value !== song.path) {
          currentCover.value = '';
          currentCoverPath.value = '';
        }
        if (!currentCoverFull.value) {
          currentCoverFull.value = normalizedCover || '';
        }
      })
      .catch(() => {});
    if (showPlayerDetail.value && !cachedFullCover) {
      void loadFullCover(song.path)
        .then((fullCoverUrl) => {
          if (requestId !== playRequestId || currentSong.value?.path !== song.path || !fullCoverUrl) {
            return;
          }

          currentCoverFull.value = fullCoverUrl;
        })
        .catch(() => {});
    }
    if (retainedFullCoverPaths.length > 1) {
      preloadFullCovers(retainedFullCoverPaths.filter(path => path !== song.path));
    }
    const isCueTrack = Boolean(song.cue_source_path);
    const cueStartOffset = song.cue_start_offset || 0;
    const requestedStartTime = Number.isFinite(options.startTime) ? (options.startTime as number) : 0;
    const durationMs = trackDurationMs(song);
    const resumeTime = Math.max(0, Math.min(requestedStartTime, durationMs / 1000 || requestedStartTime));

    stopPlaybackRuntime();
    reanchorPlaybackClock(resumeTime);
    accumulatedTime = 0;
    sessionStartTime = null;

    if (options.playlistId) {
      queueOrigin = { id: options.playlistId, paths: new Set(playQueuePaths.value) };
    } else if ((!preserveQueue && !options.insertAfterCurrent) || options.replaceQueueOrigin) {
      queueOrigin = undefined;
    }
    const playlistId = options.playlistId === undefined && preserveQueue
      ? (queueOrigin?.paths.has(song.path) ? queueOrigin.id : undefined)
      : options.playlistId ?? undefined;

    const audioFilePath = song.cue_source_path || song.path;
    const startOffsetMs = cueStartOffset + Math.round(resumeTime * 1000);

    try {
      pendingPlayRequest = requestId;
      activePlaybackRequest = requestId;
      const pId = await playbackApi.playAudio({
        fadeEnabled: settingsStore.settings.audio.playbackFadeEnabled !== false,
        path: audioFilePath,
        title: getSmtcTitle(song),
        artist: song.artist || 'Unknown Artist',
        album: song.album || 'Unknown Album',
        cover: smtcCoverPath,
        duration: Math.floor(song.duration),
        durationMs: isCueTrack && durationMs > 0 ? durationMs : undefined,
        outputMode: settingsStore.settings.audio.outputMode,
        startOffsetMs: startOffsetMs || undefined,
        cueStartOffsetMs: isCueTrack ? cueStartOffset : undefined,
        songId: song.id,
        volumeBalanceEnabled: settingsStore.settings.audio.volumeBalance?.enabled,
        gainOffsetDb: settingsStore.settings.audio.volumeBalance?.gainOffsetDb,
        preventClipping: settingsStore.settings.audio.volumeBalance?.preventClipping,
      });
      if (requestId !== playRequestId || currentSong.value?.path !== song.path) return;

      activePlaylistId = playlistId;
      activeSource = options.source ?? 'direct';
      currentPlaybackId.value = pId;
      pendingPlayRequest = null;
      const pendingError = pendingPlaybackErrors.get(pId);
      const pendingFinished = pendingPlaybackFinished.has(pId);
      const pendingStarted = pendingPlaybackStarted.has(pId);
      pendingPlaybackErrors.clear();
      pendingPlaybackFinished.clear();
      pendingPlaybackStarted.clear();
      if (pendingError) {
        handlePlaybackError(pendingError);
        return;
      }
      isSongLoaded.value = true;
      if (pendingFinished) {
        if (pendingStarted) handlePlaybackStarted({ playbackId: pId });
        handlePlaybackFinished({ playbackId: pId });
        return;
      }
      if (isPlaying.value) sessionStartTime = Date.now();
      loadLyrics();
      startPlaybackRuntime();

      if (pendingStarted) {
        handlePlaybackStarted({ playbackId: pId });
      }

      void loadFullCoverPath(coverLookupPath)
        .then(async (fullCoverPath) => {
          if (requestId !== playRequestId || currentSong.value?.path !== song.path) {
            return;
          }
          // Tags may have been refreshed while the audio or artwork was loading.
          const latestSong = currentSong.value;
          await playbackApi.updatePlaybackMetadata({
            title: getSmtcTitle(latestSong),
            artist: latestSong.artist || 'Unknown Artist',
            album: latestSong.album || 'Unknown Album',
            cover: fullCoverPath || peekCoverPath(coverLookupPath) || '',
            duration: Math.floor(latestSong.duration),
            isPlaying: isPlaying.value,
          }).catch(() => {});
        })
        .catch(() => {});
    } catch (error) {
      if (requestId !== playRequestId || currentSong.value?.path !== song.path) return;

      pendingPlayRequest = null;
      pendingPlaybackErrors.clear();
      pendingPlaybackFinished.clear();
      pendingPlaybackStarted.clear();
      stopAfterPlaybackError(String(error));
    }
  };

  const pauseSong = async () => {
    playbackIntentId += 1;
    if (isPlaying.value && sessionStartTime) {
      accumulatedTime += (Date.now() - sessionStartTime) / 1000;
      sessionStartTime = null;
    }

    isPlaying.value = false;
    stopPlaybackRuntime();
    await playbackApi.pauseAudio(settingsStore.settings.audio.playbackFadeEnabled !== false);
  };

  const togglePlay = async () => {
    if (!currentSong.value) return;

    if (isPlaying.value) {
      await pauseSong();
      return;
    }

    if (finishedPlaybackId === currentPlaybackId.value) {
      handleAutoNext();
      return;
    }

    if (!isSongLoaded.value) {
      await playSong(currentSong.value, {
        startTime: currentTime.value,
        preserveQueue: true,
      });
      return;
    }

    const requestId = playRequestId;
    const playbackId = currentPlaybackId.value;
    const intentId = ++playbackIntentId;
    const seekRequestId = latestSeekRequestId;
    // Reflect intent immediately so another click can reverse an in-flight fade.
    isPlaying.value = true;
    sessionStartTime = Date.now();
    startPlaybackRuntime();
    try {
      await playbackApi.resumeAudio(settingsStore.settings.audio.playbackFadeEnabled !== false);
    } catch (error) {
      if (intentId === playbackIntentId && requestId === playRequestId) {
        stopAfterPlaybackError(String(error));
      }
      return;
    }
    // The backend continues advancing briefly during fade-out. Resume from its
    // actual position, without letting stale responses overwrite a newer action.
    const rawTime = await playbackApi.getPlaybackProgress().catch(() => null);
    if (rawTime === null || intentId !== playbackIntentId || requestId !== playRequestId
      || playbackId !== currentPlaybackId.value || !isSongLoaded.value
      || seekRequestId !== latestSeekRequestId || isSeeking) return;
    const offsetSec = (currentSong.value?.cue_start_offset || 0) / 1000;
    reanchorPlaybackClock(Math.max(0, rawTime - offsetSec));
  };

  const seekTo = async (newTime: number) => {
    if (!currentSong.value) return;
    finishedPlaybackId = null;

    if (isPlaying.value && sessionStartTime) {
      accumulatedTime += (Date.now() - sessionStartTime) / 1000;
      sessionStartTime = Date.now();
    }

    isSeeking = true;
    stopPlaybackRuntime();
    const trackDuration = trackDurationMs(currentSong.value) / 1000;
    const targetTime = Math.max(0, Math.min(newTime, trackDuration));
    const requestId = ++latestSeekRequestId;
    const playbackRequestId = playRequestId;
    reanchorPlaybackClock(targetTime);
    playbackStore.seekRevision += 1;

    try {
      const offsetSec = (currentSong.value.cue_start_offset || 0) / 1000;
      await playbackApi.seekAudio({
        time: targetTime + offsetSec,
        isPlaying: isPlaying.value,
        requestId,
      });
      if (requestId !== latestSeekRequestId || playbackRequestId !== playRequestId) return;
      reanchorPlaybackClock(targetTime);
      if (isPlaying.value) {
        startPlaybackRuntime();
      }
    } catch (error) {
      if (requestId === latestSeekRequestId && playbackRequestId === playRequestId) {
        isSeeking = false;
        if (isPlaying.value) {
          startPlaybackRuntime();
        }
      }
      throw error;
    }
  };

  const playAt = async (time: number) => {
    const playbackRequestId = playRequestId;
    const seekRequestId = latestSeekRequestId + 1;
    const isCurrentRequest = () =>
      playbackRequestId === playRequestId && seekRequestId === latestSeekRequestId;
    await seekTo(time);
    if (isCurrentRequest() && !isPlaying.value) {
      setTimeout(async () => {
        if (isCurrentRequest() && !isPlaying.value) {
          await togglePlay();
        }
      }, 150);
    }
  };

  const handleSeek = async (event: MouseEvent) => {
    if (!currentSong.value) return;

    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const progress = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    await seekTo(progress * trackDurationMs(currentSong.value) / 1000);
  };

  const stepSeek = async (step: number) => {
    if (!currentSong.value) return;
    await seekTo(currentTime.value + step);
  };

  const handleSeekCompleted = (payload: SeekCompletedPayload) => {
    if (payload.request_id !== latestSeekRequestId) return;

    isSeeking = false;
    const offsetSec = (currentSong.value?.cue_start_offset || 0) / 1000;
    const trackTime = Math.max(0, payload.time - offsetSec);
    reanchorPlaybackClock(trackTime);
  };

  const invalidatePlayback = () => {
    playRequestId += 1;
    playbackIntentId += 1;
    latestSeekRequestId += 1;
    isSeeking = false;
    stopPlaybackRuntime();
    pendingPlayRequest = null;
    activePlaybackRequest = null;
    pendingPlaybackErrors.clear();
    pendingPlaybackFinished.clear();
    pendingPlaybackStarted.clear();
  };

  const stopPlaybackAndReset = async () => {
    invalidatePlayback();
    const recorded = flushPlaySession();
    lastStartedSongPath = null;
    finishedPlaybackId = null;
    playbackStore.resetCurrentTrack();
    await Promise.all([playbackApi.stopAudio(), recorded]);
  };

  const dispose = () => {
    invalidatePlayback();
    stopPowerModeWatcher();
    stopQueueOriginWatcher();
  };

  const stopPowerModeWatcher = watch(isMainWindowLowPower, () => {
    if (currentSong.value && isPlaying.value && !isSeeking && trackIntervalTimer === null) {
      startPlaybackRuntime();
    }
  });

  return {
    getPlayRequestId: () => playRequestId,
    cancelTrackInterval,
    flushPlaySession,
    stopPlaybackAndReset,
    playSong,
    pauseSong,
    togglePlay,
    seekTo,
    playAt,
    handleSeek,
    stepSeek,
    handleSeekCompleted,
    handlePlaybackError,
    handlePlaybackFinished,
    handlePlaybackStarted,
    stopPlaybackRuntime,
    dispose,
  };
};
