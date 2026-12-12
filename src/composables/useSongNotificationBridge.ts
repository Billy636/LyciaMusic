import { usePlaybackController } from '../features/playback/usePlaybackController';
import { HOVER_EVENT, testSongCard, type SwitchHover } from '../features/songNotification/signals';
import { normalizeSongCard } from '../features/songNotification/settings';
import { useLibrarySongResolver } from './useLibrarySongResolver';
import { useCoverCache } from './useCoverCache';
import type { Song } from '../types';
import { PhysicalPosition, PhysicalSize } from '@tauri-apps/api/dpi';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getWebviewDataDirectory } from '../services/storage/dataStorage';
import { currentMonitor, getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window';
import { storeToRefs } from 'pinia';
import { computed, onUnmounted, shallowRef, watch } from 'vue';

import { usePlaybackStore } from '../features/playback/store';
import { useSettings } from '../features/settings/useSettings';
import {
  SONG_NOTIFICATION_DISMISSED_EVENT,
  SONG_NOTIFICATION_PRESENTED_EVENT,
  SONG_NOTIFICATION_READY_EVENT,
  SONG_NOTIFICATION_STATE_EVENT,
  SONG_NOTIFICATION_WINDOW_HEIGHT,
  SONG_NOTIFICATION_WINDOW_LABEL,
  SONG_NOTIFICATION_WINDOW_WIDTH,
  type SongNotificationIdPayload,
  type SongNotificationStatePayload,
} from '../features/songNotification/shared';
import { useThemeSettings } from './useThemeSettings';
import { AuxWindowLease } from '../utils/auxWindowLease';
import { resolveSongNotificationBounds } from '../features/songNotification/positioning';

export function useSongNotificationBridge() {
  const { settings } = useSettings();
  const { isDarkTheme } = useThemeSettings();
  const { peekSwitchPath } = usePlaybackController();
  const { loadSong } = useLibrarySongResolver();
  const { loadCover } = useCoverCache();
  const hover = shallowRef<SwitchHover | null>(null);
  const playback = usePlaybackStore();
  const { currentTime, playMode, songChangeSource, currentSong, currentCover, currentCoverPath, isPlaying, isSongLoaded, songChangeRevision } =
    storeToRefs(playback);
  let notificationWindow: WebviewWindow | null = null;
  let windowPromise: Promise<WebviewWindow> | null = null;
  let resolveReady: (() => void) | null = null;
  let active: SongNotificationStatePayload | null = null;
  let activePath = '';
  let nextId = 0;
  let disposed = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let operations: Promise<void> = Promise.resolve();
  let geometryKey = '';
  let unlistenScaleChanged: UnlistenFn | null = null;
  const lease = new AuxWindowLease(60_000);

  // Serialize native operations so an old hide cannot overtake a newer show.
  const enqueue = (operation: () => Promise<void>) => {
    operations = operations.then(operation).catch(error => {
      console.warn('Failed to update song notification:', error);
    });
    return operations;
  };

  const clearFallbackTimer = () => {
    if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    fallbackTimer = null;
  };

  const isActive = (id: number) => !disposed && active?.id === id
    && (active.mode === 'test' || settings.value.showSongNotification);

  const destroyWindow = async () => {
    unlistenScaleChanged?.();
    unlistenScaleChanged = null;
    await notificationWindow?.destroy();
    notificationWindow = null;
    geometryKey = '';
  };

  const applyGeometry = async (target: WebviewWindow, id: number) => {
    const monitor = await currentMonitor().catch(() => null) ?? await primaryMonitor().catch(() => null);
    if (!isActive(id)) return false;
    const bounds = monitor ? resolveSongNotificationBounds(monitor, settings.value.songCard) : null;
    if (!bounds) { dismiss(); return false; }
    const key = `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}:${bounds.scale}`;
    if (geometryKey !== key) {
      await target.setPosition(new PhysicalPosition(bounds.x, bounds.y));
      if (!isActive(id)) return false;
      await target.setSize(new PhysicalSize(bounds.width, bounds.height));
      geometryKey = key;
    }
    return isActive(id);
  };

  const refreshGeometry = () => {
    if (!active || active.expiresAt <= Date.now()) return;
    const id = active.id;
    void enqueue(async () => {
      if (isActive(id) && notificationWindow) await applyGeometry(notificationWindow, id);
    });
  };

  const dismiss = () => {
    active = null;
    activePath = '';
    clearFallbackTimer();
    void enqueue(async () => {
      // A song may have changed while this hide waited for a window operation.
      if (active) return;
      await notificationWindow?.hide();
      if (disposed || active) return;
      lease.schedule(() => {
        void enqueue(async () => {
          if (active) return;
          await destroyWindow();
        });
      });
    });
  };

  const registrations: Promise<UnlistenFn>[] = [
    listen<SwitchHover>(HOVER_EVENT, ({ payload }) => {
      if (payload.direction || hover.value?.source === payload.source) {
        hover.value = payload.direction ? payload : null;
      }
    }),
    listen(SONG_NOTIFICATION_READY_EVENT, () => resolveReady?.()),
    listen<SongNotificationIdPayload>(SONG_NOTIFICATION_PRESENTED_EVENT, event => {
      void enqueue(async () => {
        const id = event.payload.id;
        if (!isActive(id)
          || !active || active.expiresAt <= Date.now()) return;
        await notificationWindow?.show();
        if (!isActive(id)) await notificationWindow?.hide();
      });
    }),
    listen<SongNotificationIdPayload>(SONG_NOTIFICATION_DISMISSED_EVENT, event => {
      if (active?.id === event.payload.id) dismiss();
    }),
    getCurrentWindow().onScaleChanged(refreshGeometry),
  ];
  const listenersReady = Promise.all(registrations);
  void listenersReady.catch(error => console.warn('Failed to initialize song notification bridge:', error));

  const ensureWindow = () => {
    if (notificationWindow) return Promise.resolve(notificationWindow);
    if (windowPromise) return windowPromise;
    windowPromise = (async () => {
      await listenersReady;
      // Recreate any orphan left by a main-webview reload with a fresh handshake.
      const orphan = await WebviewWindow.getByLabel(SONG_NOTIFICATION_WINDOW_LABEL);
      if (orphan) await orphan.destroy();
      const ready = new Promise<void>(resolve => { resolveReady = resolve; });
      const target = new WebviewWindow(SONG_NOTIFICATION_WINDOW_LABEL, {
        dataDirectory: getWebviewDataDirectory(),
        url: '/',
        title: 'Lycia Player',
        width: SONG_NOTIFICATION_WINDOW_WIDTH,
        height: SONG_NOTIFICATION_WINDOW_HEIGHT,
        visible: false,
        decorations: false,
        transparent: true,
        shadow: false,
        resizable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        focus: false,
        focusable: false,
      });
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const creationListeners: UnlistenFn[] = [];
      try {
        const created = new Promise<void>((resolve, reject) => {
          void target.once('tauri://created', () => resolve()).then(unlisten => creationListeners.push(unlisten));
          void target.once('tauri://error', event => reject(event.payload)).then(unlisten => creationListeners.push(unlisten));
        });
        await Promise.race([
          Promise.all([created, ready]),
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('Song notification window timed out')), 5000);
          }),
        ]);
        unlistenScaleChanged = await target.onScaleChanged(refreshGeometry);
        notificationWindow = target;
        return target;
      } catch (error) {
        await target.destroy().catch(() => {});
        throw error;
      } finally {
        if (timeout !== null) clearTimeout(timeout);
        creationListeners.forEach(unlisten => unlisten());
        resolveReady = null;
      }
    })().finally(() => { windowPromise = null; });
    return windowPromise;
  };

  const publish = (payload: SongNotificationStatePayload) =>
    emitTo(SONG_NOTIFICATION_WINDOW_LABEL, SONG_NOTIFICATION_STATE_EVENT, payload);

  const updateCover = (id: number, url?: string) => {
    if (!url || !active || !isActive(id) || active.coverUrl === url) return;
    active.coverUrl = url;
    if (active.expiresAt) void enqueue(async () => {
      if (active && isActive(id)) await publish(active);
    });
  };

  const show = (song: Song | null, mode: SongNotificationStatePayload['mode'], hint?: string) => {
    lease.cancel();
    clearFallbackTimer();
    const id = ++nextId;
    const style = normalizeSongCard(settings.value.songCard);
    activePath = song?.path ?? '';
    const coverPath = song?.cue_source_path || song?.path;
    const payload: SongNotificationStatePayload = {
      id, style, mode, hint, isDarkTheme: isDarkTheme.value, expiresAt: 0,
      title: song ? song.title?.trim() || song.name.replace(/\.[^/.]+$/, '') || '未知歌曲' : '切歌卡片预览',
      artist: song ? song.artist?.trim() || '未知歌手' : 'Lycia Player',
      coverUrl: coverPath && currentCoverPath.value === coverPath ? currentCover.value : '',
    };
    active = payload;
    if (coverPath && !payload.coverUrl) {
      void loadCover(coverPath).then(url => updateCover(id, url)).catch(() => {});
    }
    void enqueue(async () => {
      try {
        if (!isActive(id)) return;
        const target = await ensureWindow();
        if (!isActive(id) || !await applyGeometry(target, id) || !isActive(id)) return;
        let duration = style.duration * 1000;
        if (mode === 'hover') duration = 30000;
        if (mode === 'upcoming') {
          const remainingMs = Math.max(0, ((currentSong.value?.duration ?? 0) - currentTime.value) * 1000);
          duration = remainingMs + 500;
        }
        payload.expiresAt = Date.now() + duration;
        await publish(payload);
        if (isActive(id)) fallbackTimer = setTimeout(() => {
          if (active?.id === id) dismiss();
        }, duration + 500);
      } catch (error) {
        if (isActive(id)) dismiss();
        throw error;
      }
    });
  };

  watch(testSongCard, () => show(currentSong.value, 'test'));
  watch([currentCover, currentCoverPath], () => {
    const song = currentSong.value;
    if (active && song && song.path === activePath && currentCoverPath.value === (song.cue_source_path || song.path)) {
      updateCover(active.id, currentCover.value);
    }
  });

  const enabled = computed(() => settings.value.showSongNotification);
  const card = computed(() => settings.value.songCard);
  const playingPath = computed(() => currentSong.value?.path);
  watch([enabled, playingPath, isSongLoaded], () => {
    if (active && active.mode !== 'test' && (!enabled.value || !isSongLoaded.value
      || (active.mode === 'confirmed' && activePath !== playingPath.value))) dismiss();
  });

  watch(songChangeRevision, () => {
    hover.value = null;
    if (!enabled.value || !currentSong.value || !isPlaying.value || !isSongLoaded.value) return;
    if (card.value.sources[songChangeSource.value]) show(currentSong.value, 'confirmed');
    else if (active) dismiss();
  });

  // Keep clock updates out of queue lookup and IPC until the threshold is crossed.
  const upcoming = computed(() => {
    if (!enabled.value || !card.value.upcoming || !card.value.sources.auto
      || !isSongLoaded.value || !isPlaying.value || playMode.value === 1) return false;
    const duration = currentSong.value?.duration ?? 0;
    return duration > 0 && duration - currentTime.value <= card.value.lead;
  });
  const preview = computed(() => {
    if (!enabled.value) return;
    const pointer = hover.value;
    const direction = pointer?.direction && card.value.hover && card.value.sources[pointer.source]
      ? pointer.direction : null;
    if (!direction && !upcoming.value) return;
    const path = peekSwitchPath(direction ?? 'next');
    if (!path || path === playingPath.value) return;
    return { path, direction, delay: direction ? card.value.hoverDelay : 0 };
  });

  watch([preview, playingPath, testSongCard, songChangeRevision], ([target, , test, revision], [, , oldTest, oldRevision], cleanup) => {
    if (active?.mode === 'hover' || active?.mode === 'upcoming') dismiss();
    if (!target || test !== oldTest || revision !== oldRevision) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const song = playback.getKnownSongByPath(target.path) ?? await loadSong(target.path).catch(() => null);
      if (cancelled || !song) return;
      show(song, target.direction ? 'hover' : 'upcoming', target.direction === 'previous' ? '上一首' : '下一首');
    }, target.delay);
    cleanup(() => { cancelled = true; clearTimeout(timer); });
  });

  onUnmounted(() => {
    disposed = true;
    lease.cancel();
    dismiss();
    void listenersReady.then(unlisteners => unlisteners.forEach(unlisten => unlisten())).catch(() => {});
    void enqueue(async () => {
      await destroyWindow();
    });
  });
}
