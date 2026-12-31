import { convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { computed, onMounted, onScopeDispose, watch, type Ref } from 'vue';
import { storeToRefs } from 'pinia';

import { clearPaletteCache, extractDominantColors } from './colorExtraction';
import type { LibraryScanProgress, Song } from '../types';
import {
  playerStorage,
  playerStorageKeys,
  type PlaybackPosition,
  type PlayerStateField,
  type AlbumSortMode,
  type AlbumDetailSortMode,
  type ArtistSortMode,
  type FolderSortMode,
  type LocalSortMode,
  type PlaylistSortMode,
} from '../services/storage/playerStorage';
import { playbackApi, createEqualizerSignature } from '../services/tauri/playbackApi';
import { remoteLibraryApi } from '../services/tauri/remoteLibraryApi';
import { useCollectionsStore } from '../features/collections/store';
import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { useSettingsStore } from '../features/settings/store';
import { defaultDominantColors, useUiStore } from '../shared/stores/ui';
import { isRemoteSong } from '../utils/remoteSong';
import { FIXED_FLOW_PRESET } from '../constants/themeBackground';
import type { PlaybackErrorPayload, PlaybackFinishedPayload, PlaybackStartedPayload } from './playerPlayback';
import type { LibraryScanBatchPayload } from './playerLibraryBatch';

interface SeekCompletedPayload {
  request_id: number;
  time: number;
}

type RemoteLyricsCacheReadyPayload = string | {
  uri: string;
  song?: Song | null;
};

interface LibraryScanProgressPayload extends LibraryScanProgress {}

interface CreatePlayerLifecycleDeps {
  bootstrapLibrary: () => Promise<void>;
  togglePlay: () => void | Promise<void>;
  nextSong: () => void;
  prevSong: () => void;
  peekNextPath?: () => string | undefined;
  isNavigating?: () => boolean;
  refreshRemoteSongs?: (changedUris: string[]) => Promise<void>;
  flushShuffle?: () => void;
  seekTo: (time: number) => Promise<void>;
  handleAutoNext: () => void;
  applyLibraryScanBatch: (payload: LibraryScanBatchPayload) => void;
  flushBufferedLibraryScanBatch: () => void;
  handleSeekCompleted: (payload: SeekCompletedPayload) => void;
  handlePlaybackError: (payload: PlaybackErrorPayload) => void;
  handlePlaybackFinished: (payload: PlaybackFinishedPayload) => void;
  handlePlaybackStarted?: (payload: PlaybackStartedPayload) => void;
  schedulePersistedState: (field: PlayerStateField) => void;
  flushPersistedState: () => void;
  restorePathBackedState: (position: PlaybackPosition | null) => Promise<void>;
  restoreRecentHistory: () => Promise<void>;
  refreshStateSongReferences: () => void;
  loadLyrics: () => void | Promise<void>;
  disposePlayerPlayback: () => void;
  disposeLibraryRuntime: () => void;
  disposePlayerPersistence: () => void;
  disposeLibraryBatch: () => void;
  initExternalSongEdits?: () => void;
  disposeExternalSongEdits?: () => void;
}

let lifecycleInitDone = false;
let dominantColorTaskId = 0;
let dominantColorSignature = '';

interface SortSettingsRefs {
  artistSortMode: Ref<ArtistSortMode>;
  albumArtistSortMode?: Ref<ArtistSortMode>;
  albumSortMode: Ref<AlbumSortMode>;
  albumDetailSortMode: Ref<AlbumDetailSortMode>;
  folderSortMode: Ref<FolderSortMode>;
  folderCustomOrder: Ref<Record<string, string[]>>;
  localSortMode: Ref<LocalSortMode>;
  localCustomOrder: Ref<string[]>;
  playlistSortMode: Ref<PlaylistSortMode>;
}

const restoreOutputDevice = async () => {
  const storedOutputDevice = playerStorage.getString(playerStorageKeys.outputDevice);
  const storedOutputMode = playerStorage.getString(playerStorageKeys.outputDeviceMode);

  if ((storedOutputMode === 'manual' || (!storedOutputMode && storedOutputDevice)) && storedOutputDevice) {
    await playbackApi.setOutputDevice(storedOutputDevice).catch(error => {
      console.warn('Failed to restore output device:', error);
    });
    return;
  }

  await playbackApi.setOutputDevice(null).catch(error => {
    console.warn('Failed to restore default output device mode:', error);
  });
};

const restoreSortSettings = ({
  artistSortMode,
  albumArtistSortMode,
  albumSortMode,
  albumDetailSortMode,
  folderSortMode,
  folderCustomOrder,
  localSortMode,
  localCustomOrder,
  playlistSortMode,
}: SortSettingsRefs) => {
  const storedArtistSort = playerStorage.getString(playerStorageKeys.artistSortMode);
  artistSortMode.value = storedArtistSort && ['name', 'name_desc', 'count', 'count_asc'].includes(storedArtistSort)
    ? storedArtistSort as ArtistSortMode : 'name';
  if (storedArtistSort && storedArtistSort !== artistSortMode.value) {
    playerStorage.setString(playerStorageKeys.artistSortMode, artistSortMode.value);
  }

  const storedAlbumArtistSort = playerStorage.getString(playerStorageKeys.albumArtistSortMode);
  if (albumArtistSortMode) {
    albumArtistSortMode.value = storedAlbumArtistSort && ['name', 'name_desc', 'count', 'count_asc'].includes(storedAlbumArtistSort)
      ? storedAlbumArtistSort as ArtistSortMode : 'name';
    if (storedAlbumArtistSort && storedAlbumArtistSort !== albumArtistSortMode.value) {
      playerStorage.setString(playerStorageKeys.albumArtistSortMode, albumArtistSortMode.value);
    }
  }

  const storedAlbumSort = playerStorage.getString(playerStorageKeys.albumSortMode);
  albumSortMode.value = storedAlbumSort && ['name', 'name_desc', 'count', 'count_asc', 'artist', 'artist_desc'].includes(storedAlbumSort)
    ? storedAlbumSort as AlbumSortMode : 'name';
  if (storedAlbumSort && storedAlbumSort !== albumSortMode.value) {
    playerStorage.setString(playerStorageKeys.albumSortMode, albumSortMode.value);
  }

  const storedAlbumDetailSort = playerStorage.getString(playerStorageKeys.albumDetailSortMode);
  if (storedAlbumDetailSort && ['track_number', 'track_number_desc', 'title', 'artist', 'added_at', 'added_at_asc', 'file_modified_at', 'file_modified_at_asc'].includes(storedAlbumDetailSort)) {
    albumDetailSortMode.value = storedAlbumDetailSort as AlbumDetailSortMode;
  }

  playerStorage.remove(playerStorageKeys.artistCustomOrder);
  playerStorage.remove(playerStorageKeys.albumArtistCustomOrder);

  playerStorage.remove(playerStorageKeys.albumCustomOrder);

  const storedFolderSort = playerStorage.getString(playerStorageKeys.folderSortMode);
  if (storedFolderSort && ['title', 'name', 'artist', 'track_number', 'added_at', 'added_at_asc', 'custom'].includes(storedFolderSort)) {
    folderSortMode.value = storedFolderSort as FolderSortMode;
  }

  const storedLocalSort = playerStorage.getString(playerStorageKeys.localSortMode);
  if (storedLocalSort && ['title', 'artist', 'added_at', 'added_at_asc', 'file_modified_at', 'file_modified_at_asc', 'custom'].includes(storedLocalSort)) {
    localSortMode.value = storedLocalSort as LocalSortMode;
  } else if (storedLocalSort === 'name') {
    localSortMode.value = 'title';
  } else if (storedLocalSort === 'default') {
    localSortMode.value = 'title';
  }

  const storedPlaylistSort = playerStorage.getString(playerStorageKeys.playlistSortMode);
  if (storedPlaylistSort && ['title', 'name', 'artist', 'added_at', 'added_at_asc', 'custom'].includes(storedPlaylistSort)) {
    playlistSortMode.value = storedPlaylistSort as PlaylistSortMode;
  }

  const storedFolderOrder = playerStorage.readObject<Record<string, string[]>>(playerStorageKeys.folderCustomOrder);
  if (storedFolderOrder) {
    folderCustomOrder.value = storedFolderOrder;
  }

  const storedLocalOrder = playerStorage.readStringArray(playerStorageKeys.localCustomOrder);
  if (storedLocalOrder) {
    localCustomOrder.value = storedLocalOrder;
  }
};

export const createPlayerLifecycle = ({
  bootstrapLibrary,
  togglePlay,
  nextSong,
  prevSong,
  peekNextPath,
  isNavigating,
  refreshRemoteSongs,
  flushShuffle,
  seekTo,
  applyLibraryScanBatch,
  flushBufferedLibraryScanBatch,
  handleSeekCompleted,
  handlePlaybackError,
  handlePlaybackFinished,
  handlePlaybackStarted,
  schedulePersistedState,
  flushPersistedState,
  restorePathBackedState,
  restoreRecentHistory,
  refreshStateSongReferences,
  loadLyrics,
  disposePlayerPlayback,
  disposeLibraryRuntime,
  disposePlayerPersistence,
  disposeLibraryBatch,
  initExternalSongEdits,
  disposeExternalSongEdits,
}: CreatePlayerLifecycleDeps) => {
  const collectionsStore = useCollectionsStore();
  const libraryStore = useLibraryStore();
  const playbackStore = usePlaybackStore();
  const settingsStore = useSettingsStore();
  const uiStore = useUiStore();
  const { settings } = storeToRefs(settingsStore);
  const {
    sourceSongPaths,
    watchedFolders,
    artistSortMode,
    albumArtistSortMode,
    albumSortMode,
    albumDetailSortMode,
    folderSortMode,
    folderCustomOrder,
    localSortMode,
    localCustomOrder,
  } = storeToRefs(libraryStore);
  const { favoritePaths, playlists, playlistSortMode } = storeToRefs(collectionsStore);
  const {
    currentCover,
    currentSong,
    currentSongPath,
    currentTime,
    isPlaying,
    playMode,
    playQueuePaths,
    volume,
  } = storeToRefs(playbackStore);
  const { dominantColors } = storeToRefs(uiStore);
  const scheduleStatePersistence = (field: PlayerStateField) => () => schedulePersistedState(field);
  const syncLoudnessSettings = async () => {
    const volumeBalance = settings.value.audio.volumeBalance;
    const song = currentSong.value;
    await playbackApi.updateLoudnessSettings({
      enabled: volumeBalance.enabled,
      songId: song?.id ?? null,
      songPath: song ? (song.cue_source_path || song.path) : null,
      gainOffsetDb: volumeBalance.gainOffsetDb,
      preventClipping: volumeBalance.preventClipping,
    }).catch(err => {
      console.warn('Failed to update loudness settings:', err);
    });
  };

  const syncEqualizerSettings = async () => {
    const eq = settings.value.audio.equalizer;
    
    // 生成当前即将写入的规范化高精度参数签名
    const currentParamsSignature = createEqualizerSignature(eq.enabled, eq.preamp, eq.gains);
    
    // 从底层查询最后一次成功同步过的签名缓存
    const lastSynced = playbackApi.getLastSyncedParams();
    
    if (currentParamsSignature === lastSynced) {
      if (import.meta.env.DEV) {
        console.log(`[playerLifecycle] EQ params already synced (${currentParamsSignature}), skipping duplicate IPC.`);
      }
      return;
    }
    
    if (import.meta.env.DEV) {
      console.log(`[playerLifecycle] EQ params changed from store. Triggering IPC. Signature: ${currentParamsSignature}`);
    }

    await playbackApi.setEqualizerSettings(
      eq.enabled,
      eq.preamp,
      eq.gains
    ).catch(err => {
      console.warn('Failed to update equalizer settings:', err);
    });
  };

  onMounted(async () => {
    await bootstrapLibrary();
  });

  let saveBeforeExit = () => {};
  const init = () => {
    if (lifecycleInitDone) {
      return;
    }
    lifecycleInitDone = true;
    let pendingPosition = playerStorage.readPlaybackPosition();
    let playbackStateRestored = false;
    let disposed = false;
    initExternalSongEdits?.();

    const listenerRegistrations = [
      listen('player:play', () => {
        if (!isPlaying.value) {
          void togglePlay();
        }
      }),
      listen('player:pause', () => {
        if (isPlaying.value) {
          void togglePlay();
        }
      }),
      listen('player:next', () => {
        nextSong();
      }),
      listen('player:prev', () => {
        prevSong();
      }),
      listen<number>('player:seek', event => {
        const time = Number(event.payload);
        if (!Number.isFinite(time) || time < 0) {
          return;
        }
        void seekTo(time).catch(error => {
          console.warn('Failed to seek from SMTC:', error);
        });
      }),
      listen<LibraryScanBatchPayload>('library-scan-batch', event => {
        applyLibraryScanBatch(event.payload);
      }),
      listen<LibraryScanProgressPayload>('library-scan-progress', event => {
        const previous = libraryStore.libraryScanProgress;
        const startsNewScan = previous?.done && !event.payload.done
          && event.payload.phase === 'collecting' && event.payload.folder_index <= 1;
        const warnings = [...new Set([
          ...(startsNewScan ? [] : previous?.warnings ?? []),
          ...(event.payload.warnings ?? []),
        ])];
        libraryStore.setLibraryScanProgress({
          ...event.payload,
          message: event.payload.message ?? null,
          warnings,
        });

        if (event.payload.failed) {
          libraryStore.setLastLibraryScanError(event.payload.message ?? 'Library scan failed');
        }

        if (event.payload.done) {
          flushBufferedLibraryScanBatch();
        }
      }),
      listen<SeekCompletedPayload>('seek_completed', event => {
        handleSeekCompleted(event.payload);
      }),
      listen<PlaybackErrorPayload>('playback-error', event => {
        handlePlaybackError(event.payload);
      }),
      listen<PlaybackFinishedPayload>('playback-finished', event => {
        handlePlaybackFinished(event.payload);
      }),
      listen<PlaybackStartedPayload>('playback-started', event => {
        handlePlaybackStarted?.(event.payload);
      }),
      listen<RemoteLyricsCacheReadyPayload>('remote-lyrics-cache-ready', event => {
        const payload = event.payload;
        const uri = typeof payload === 'string' ? payload : payload.uri;
        const song = typeof payload === 'string' ? null : payload.song;
        if (song?.path) {
          libraryStore.setSongRecord(song);
        }
        if (currentSong.value?.path === uri) {
          void loadLyrics();
        }
      }),
    ];

    watch(volume, value => {
      playerStorage.writeNumber(playerStorageKeys.volume, value);
    });

    watch(playMode, value => {
      playerStorage.writeNumber(playerStorageKeys.playMode, value);
    });

    // Bootstrap briefly populates the source with the entire library. Do not let
    // the debounce overwrite the user's previous source/queue before we read it.
    const pendingPaths = new Set<PlayerStateField>();
    const persistPaths = (field: 'sourceSongPaths' | 'playQueuePaths') => () => {
      if (playbackStateRestored) schedulePersistedState(field);
      else pendingPaths.add(field);
    };
    watch(sourceSongPaths, persistPaths('sourceSongPaths'));
    watch(playQueuePaths, persistPaths('playQueuePaths'));
    watch(watchedFolders, scheduleStatePersistence('watchedFolders'));
    watch(favoritePaths, scheduleStatePersistence('favoritePaths'), { deep: true });
    watch(playlists, scheduleStatePersistence('playlists'), { deep: true });
    watch(settings, scheduleStatePersistence('settings'), { deep: true });
    // Compare actual DSP parameters, not the parent settings object's identity.
    watch([
      () => settings.value.audio.volumeBalance.enabled,
      () => settings.value.audio.volumeBalance.gainOffsetDb,
      () => settings.value.audio.volumeBalance.preventClipping,
    ], () => { void syncLoudnessSettings(); });
    watch([
      () => settings.value.audio.equalizer.enabled,
      () => settings.value.audio.equalizer.preamp,
      () => settings.value.audio.equalizer.gains.join(','),
    ], () => { void syncEqualizerSettings(); });
    watch(folderCustomOrder, scheduleStatePersistence('folderCustomOrder'), { deep: true });
    watch(localCustomOrder, scheduleStatePersistence('localCustomOrder'), { deep: true });

    watch(artistSortMode, value => {
      playerStorage.setString(playerStorageKeys.artistSortMode, value);
    });
    watch(albumArtistSortMode, value => {
      playerStorage.setString(playerStorageKeys.albumArtistSortMode, value);
    });
    watch(albumSortMode, value => {
      playerStorage.setString(playerStorageKeys.albumSortMode, value);
    });
    watch(albumDetailSortMode, value => {
      playerStorage.setString(playerStorageKeys.albumDetailSortMode, value);
    });
    watch(folderSortMode, value => {
      playerStorage.setString(playerStorageKeys.folderSortMode, value);
    });
    watch(localSortMode, value => {
      playerStorage.setString(playerStorageKeys.localSortMode, value);
    });
    watch(playlistSortMode, value => {
      playerStorage.setString(playerStorageKeys.playlistSortMode, value);
    });

    const resolveCoverUrl = (cover: string) => {
      if (!cover) {
        return '';
      }

      return cover.startsWith('http') || cover.startsWith('data:')
        ? cover
        : convertFileSrc(cover);
    };

    const updateDominantColors = async (cover: string) => {
      const needsCoverPalette = settings.value.theme.dynamicBgType === 'flow'
        || settings.value.desktopLyrics.colorScheme === 'auto';

      if (!needsCoverPalette || !cover) {
        dominantColorTaskId += 1;
        dominantColorSignature = '';
        dominantColors.value = [...defaultDominantColors];
        return;
      }

      const coverUrl = resolveCoverUrl(cover);
      const signature = JSON.stringify({
        coverUrl,
        colorBoost: FIXED_FLOW_PRESET.colorBoost,
        depth: FIXED_FLOW_PRESET.depth,
      });

      if (signature === dominantColorSignature) {
        return;
      }

      const taskId = ++dominantColorTaskId;
      const colors = await extractDominantColors(coverUrl, 4, {
        colorBoost: FIXED_FLOW_PRESET.colorBoost,
        depth: FIXED_FLOW_PRESET.depth,
      });
      if (taskId !== dominantColorTaskId) return;
      dominantColorSignature = signature;
      dominantColors.value = colors;
    };

    watch(currentCover, (nextCover) => {
      void updateDominantColors(nextCover);
    }, { immediate: true });

    // The clock is sampled frequently. Resolve navigation only on threshold
    // crossings and changes that can actually alter the next song.
    let precachedPath = '';
    let precachedSession = -1;
    const readyToPrecache = computed(() => {
      const duration = currentSong.value?.duration ?? 0;
      return isPlaying.value && playbackStore.isSongLoaded && playbackStore.currentPlaybackId > 0
        && !isNavigating?.() && duration > 0 && currentTime.value >= duration * 0.6;
    });
    watch([
      readyToPrecache,
      currentSongPath,
      () => playbackStore.currentPlaybackId,
      playMode,
      playQueuePaths,
      () => playQueuePaths.value.length ? null : sourceSongPaths.value,
      () => playbackStore.tempQueuePaths[0],
    ], ([ready, path, session, mode], _, onCleanup) => {
      if (!ready || !path || mode === 1) return;
      const nextPath = peekNextPath?.();
      if (!nextPath || nextPath === path || !isRemoteSong({ path: nextPath })) return;
      if (precachedSession === session && precachedPath === nextPath) return;
      let cancelled = false;
      let retry: ReturnType<typeof setTimeout> | undefined;
      onCleanup(() => {
        cancelled = true;
        clearTimeout(retry);
      });
      const precache = (canRetry: boolean) => {
        remoteLibraryApi.precacheRemoteSong(nextPath).then(() => {
          if (cancelled) return;
          precachedSession = session;
          precachedPath = nextPath;
        }).catch(error => {
          if (cancelled) return;
          if (canRetry) retry = setTimeout(() => precache(false), 3000);
          else console.warn('Failed to precache remote song:', error);
        });
      };
      precache(true);
    });

    const remoteAutoSyncKey = 'lycia_remote_auto_sync_at';
    const remoteAutoSyncIntervalMs = 24 * 60 * 60 * 1000;
    let remoteAutoSyncTimer: ReturnType<typeof setInterval> | null = null;
    let remoteAutoSyncRunning = false;
    const runRemoteAutoSync = async () => {
      if (remoteAutoSyncRunning) return;
      remoteAutoSyncRunning = true;
      try {
        const sources = await remoteLibraryApi.getRemoteSources();
        for (const source of sources) {
          if (!source.enabled) continue;
          const key = `${remoteAutoSyncKey}:${source.id}`;
          const lastSyncAt = Number(localStorage.getItem(key) || '0');
          if (Date.now() - lastSyncAt < remoteAutoSyncIntervalMs) continue;
          const result = await remoteLibraryApi.syncRemoteSource(source.id);
          if (result?.changedUris?.length) await refreshRemoteSongs?.(result.changedUris);
          localStorage.setItem(key, String(Date.now()));
        }
      } catch (error) {
        console.warn('Failed to auto sync remote library:', error);
      } finally {
        remoteAutoSyncRunning = false;
      }
    };

    let lastSavedPosition: PlaybackPosition | null = null;

    const persistPlaybackPosition = () => {
      if (!playbackStateRestored) return;
      const path = currentSongPath.value;
      // resetCurrentTrack advances seekRevision even when the song has not loaded
      // yet. Keep the previous record if the library lookup was simply unavailable.
      if (!path && !lastSavedPosition && !(pendingPosition && playbackStore.seekRevision > 0)) return;
      const time = Math.max(0, currentTime.value);
      if (!Number.isFinite(time)) return;
      if (lastSavedPosition?.path === path && Math.abs(time - lastSavedPosition.time) < 0.5) return;
      const position = path ? { path, time } : null;
      try {
        playerStorage.writePlaybackPosition(position);
        lastSavedPosition = position;
        pendingPosition = null;
      } catch (error) {
        console.warn('Failed to save playback position', error);
      }
    };

    watch(
      () => settings.value.theme.dynamicBgType,
      (dynamicBgType) => {
        if (dynamicBgType !== 'flow') {
          clearPaletteCache();
          void updateDominantColors(currentCover.value);
          return;
        }

        void updateDominantColors(currentCover.value);
      },
    );

    watch(
      () => settings.value.desktopLyrics.colorScheme,
      () => {
        void updateDominantColors(currentCover.value);
      },
    );

    watch(isPlaying, playing => {
      if (!playing) {
        persistPlaybackPosition();
      }
    });

    watch(currentSongPath, persistPlaybackPosition, { flush: 'post' });

    const playbackTimePersistTimer = setInterval(persistPlaybackPosition, 5000);

    const visibilityChangeHandler = () => {
      if (document.visibilityState === 'hidden') {
        persistPlaybackPosition();
      }
    };

    const beforeUnloadHandler = () => {
      if (!playbackStateRestored) return;
      flushShuffle?.();
      persistPlaybackPosition();
      flushPersistedState();
    };
    saveBeforeExit = beforeUnloadHandler;

    onMounted(async () => {
      const storedVolume = playerStorage.readNumber(playerStorageKeys.volume);
      if (storedVolume !== null) {
        volume.value = storedVolume;
        await playbackApi.setVolume(volume.value / 100).catch(error => {
          console.warn('Failed to restore playback volume:', error);
        });
      }

      const storedPlayMode = playerStorage.readNumber(playerStorageKeys.playMode);
      if (storedPlayMode !== null && [0, 1, 2].includes(storedPlayMode)) {
        playMode.value = storedPlayMode;
      }

      await restoreOutputDevice();

      libraryStore.setWatchedFolders(
        playerStorage.readStringArray(playerStorageKeys.watchedFolders) ?? [],
      );

      collectionsStore.setFavoritePaths(
        playerStorage.readStringArray(playerStorageKeys.favorites) ?? [],
      );

      collectionsStore.setPlaylists(playerStorage.readPlaylists());

      restoreSortSettings({
        artistSortMode,
        albumArtistSortMode,
        albumSortMode,
        albumDetailSortMode,
        folderSortMode,
        folderCustomOrder,
        localSortMode,
        localCustomOrder,
        playlistSortMode,
      });
      await playbackApi.setAudioOutputMode(settings.value.audio.outputMode).catch(error => {
        console.warn('Failed to restore audio output mode:', error);
      });
      const vb = settings.value.audio.volumeBalance;
      if (vb) {
        await syncLoudnessSettings();
      }
      await syncEqualizerSettings();

      if (disposed) return;
      await restorePathBackedState(pendingPosition);
      if (disposed) return;
      playbackStateRestored = true;
      for (const field of pendingPaths) schedulePersistedState(field);
      pendingPaths.clear();
      persistPlaybackPosition();
      window.addEventListener('beforeunload', beforeUnloadHandler);
      document.addEventListener('visibilitychange', visibilityChangeHandler);
      await restoreRecentHistory();
      if (disposed) return;
      refreshStateSongReferences();
      window.setTimeout(() => void runRemoteAutoSync(), 30_000);
      remoteAutoSyncTimer = setInterval(() => void runRemoteAutoSync(), 60 * 60 * 1000);
    });

    onScopeDispose(() => {
      disposed = true;
      if (remoteAutoSyncTimer) {
        clearInterval(remoteAutoSyncTimer);
      }
      persistPlaybackPosition();
      clearInterval(playbackTimePersistTimer);
      dominantColorTaskId += 1;
      dominantColorSignature = '';
      void Promise.all(listenerRegistrations).then(unlisteners => {
        unlisteners.forEach(unlisten => unlisten());
      });
      window.removeEventListener('beforeunload', beforeUnloadHandler);
      document.removeEventListener('visibilitychange', visibilityChangeHandler);
      flushShuffle?.();
      disposePlayerPlayback();
      disposeLibraryRuntime();
      disposePlayerPersistence();
      disposeLibraryBatch();
      disposeExternalSongEdits?.();
    });
  };

  return {
    init,
    saveBeforeExit: () => saveBeforeExit(),
  };
};
