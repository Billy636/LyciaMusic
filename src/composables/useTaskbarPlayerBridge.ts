import { emitTo, listen } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { availableMonitors, getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { LogicalSize, PhysicalPosition } from '@tauri-apps/api/dpi';
import { onMounted, onUnmounted, ref, toRaw, watch } from 'vue';

import { useCoverCache } from './useCoverCache';
import { useLibrarySongResolver } from './useLibrarySongResolver';
import { usePlayer } from './player';
import { useLyrics } from './lyrics';
import { useThemeSettings } from './useThemeSettings';
import { toggleMainWindowVisibility } from './mainWindowVisibility';
import { onMainWindowExit } from './mainWindowExit';
import { isPlayerDetailFullscreen } from './playerDetailFullscreen';
import { useSettings } from '../features/settings/useSettings';
import { createTaskbarLyricDisplayLines, createTaskbarPlaybackClockTracker } from '../features/taskbarPlayer/lyrics';
import {
  clampTaskbarLeftOffset,
  resolveTaskbarHorizontalPosition,
  resolveTaskbarPositionScaleFactor,
  resolveTaskbarPanelLayout,
  type TaskbarHorizontalPosition,
  type TaskbarWorkAreaBounds,
} from '../features/taskbarPlayer/position';
import {
  TASKBAR_PLAYER_WINDOW_LABEL,
  TASKBAR_PLAYER_STATE_EVENT,
  TASKBAR_PLAYER_PLAYBACK_EVENT,
  TASKBAR_PLAYER_STATE_APPLIED_EVENT,
  TASKBAR_PLAYER_ACTION_EVENT,
  TASKBAR_PLAYER_READY_EVENT,
  TASKBAR_PLAYER_VISIBILITY_EVENT,
  TASKBAR_PLAYER_DRAG_EVENT,
  TASKBAR_PLAYER_WINDOW_WIDTH,
  TASKBAR_PLAYER_MAX_WIDTH,
  normalizeTaskbarWidth,
  normalizeTaskbarLeftOffset,
  normalizeTaskbarFreePosition,
  TASKBAR_PLAYER_WINDOW_HEIGHT,
  TASKBAR_PLAYER_PANEL_EVENT,
  TASKBAR_PLAYER_PANEL_REQUEST_EVENT,
  TASKBAR_PLAYER_QUEUE_EVENT,
  readSavedTaskbarPositionX,
  TASKBAR_PLAYER_POSITION_X_KEY,
  type TaskbarTrayGeometry,
  type TaskbarPlayerStatePayload,
  type TaskbarPlayerPlaybackPayload,
  type TaskbarPlayerAction,
  type TaskbarPlayerDragPayload,
  type TaskbarFreePosition,
  type TaskbarPlayerPanelPayload,
  type TaskbarPlayerQueuePayload,
} from '../features/taskbarPlayer/shared';

let taskbarPlayerWindowPromise: Promise<WebviewWindow> | null = null;
let isTaskbarPlayerReady = false;
let taskbarPlayerReadyPromise: Promise<void> | null = null;
let resolveTaskbarPlayerReady: (() => void) | null = null;
let resolveTaskbarPlayerStateApplied: (() => void) | null = null;
let unlistenScaleChange: (() => void) | null = null;

const TASKBAR_FULLSCREEN_CHECK_INTERVAL_MS = 1_000;
const TASKBAR_GEOMETRY_FALLBACK_INTERVAL_MS = 10_000;
const TASKBAR_PLAYBACK_SYNC_INTERVAL_MS = 250;

// 高可用定位并发控制锁
let isPositioning = false;
let pendingPositionUpdate = false;
let isTaskbarPlayerDragging = false;
// 边缘拉伸期间只走 updatePosition 一条几何链路：避免 watcher 的「尺寸自愈 +
// 重定位」两套 IPC 并发执行，左边缘因位置也在变会表现为闪烁/顿挫。
let isResizingTaskbar = false;
let resizeGeometryTimer: number | undefined;
const markTaskbarResizing = () => {
  isResizingTaskbar = true;
  if (resizeGeometryTimer !== undefined) window.clearTimeout(resizeGeometryTimer);
  resizeGeometryTimer = window.setTimeout(() => {
    resizeGeometryTimer = undefined;
    isResizingTaskbar = false;
  }, 140);
};
let configuredWindowWidth = TASKBAR_PLAYER_WINDOW_WIDTH;
let configuredLeftOffset: number | null = null;
let configuredFreePosition: TaskbarFreePosition | null = null;
let isTaskbarDocked = true;
let isQueuePanelOpen = false;
let barOffsetY = 0;
let isAlwaysOnTopSetting = true;
let currentPositionBounds: TaskbarHorizontalPosition | null = null;
let persistTaskbarLeftOffset: ((offset: number) => void) | null = null;
let persistTaskbarFreePosition: ((position: TaskbarFreePosition | null) => void) | null = null;

interface TaskbarWindowPosition extends TaskbarHorizontalPosition {
  scaleFactor: number;
  workArea: TaskbarWorkAreaBounds | null;
}

async function applyTaskbarBounds(
  targetWindow: WebviewWindow,
  x: number,
  anchorY: number,
  width: number,
  barHeight: number,
  scaleFactor: number,
  workArea: TaskbarWorkAreaBounds | null,
) {
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return;
  // 先将锚点与条高对齐到物理像素，非整数缩放下开合前后也落在同一行。
  const anchorPx = Math.round(anchorY * scaleFactor);
  barHeight = Math.round(barHeight * scaleFactor) / scaleFactor;
  const panel = isQueuePanelOpen
    ? resolveTaskbarPanelLayout(anchorPx / scaleFactor, barHeight, workArea, scaleFactor)
    : null;
  if (panel) {
    // 先同步布局，窗口变高时 WebView 直接在正确的一侧为面板留出空间。
    await emitTo<TaskbarPlayerPanelPayload>(TASKBAR_PLAYER_WINDOW_LABEL, TASKBAR_PLAYER_PANEL_EVENT, {
      open: true, above: panel.above, barHeight,
    }).catch(error => console.warn('Failed to sync taskbar panel layout:', error));
  }
  barOffsetY = panel?.above ? panel.height : 0;
  const yPx = anchorPx - Math.round(barOffsetY * scaleFactor);
  const height = barHeight + (panel?.height ?? 0);
  const size = new LogicalSize(width, height);
  try {
    const [scale, current] = await Promise.all([targetWindow.scaleFactor(), targetWindow.innerSize()]);
    const position = new PhysicalPosition(Math.round(x * scaleFactor), yPx);
    const widthPx = Math.round(width * scaleFactor);
    const heightPx = Math.round(height * scaleFactor);
    const resized = current.width !== widthPx || current.height !== heightPx;
    // 跨屏先切换 DPI。同屏先放开尺寸限制，再同时发出移动与缩放，避免小条先跳到面板顶端。
    if (scale !== scaleFactor || !resized) await targetWindow.setPosition(position);
    if (!resized) return;
    const growing = heightPx > current.height || (heightPx === current.height && widthPx >= current.width);
    if (growing) await targetWindow.setMaxSize(size);
    else await targetWindow.setMinSize(size);
    await Promise.all([
      scale === scaleFactor ? targetWindow.setPosition(position) : undefined,
      targetWindow.setSize(size),
    ]);
    if (growing) await targetWindow.setMinSize(size);
    else await targetWindow.setMaxSize(size);
  } catch (err) {
    console.warn('Failed to apply taskbar player bounds:', err);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('lycia_taskbar_bounds_error', JSON.stringify({
          error: String(err), x, y: yPx / scaleFactor, width, height, scaleFactor, at: Date.now(),
        }));
      }
    } catch {
      // 诊断写入失败时忽略。
    }
  }
}

async function refreshTaskbarWindowTopmost() {
  await invoke<boolean>('refresh_taskbar_window_topmost').then((refreshed) => {
    if (!refreshed) console.warn('Taskbar player topmost refresh could not find its window.');
  }).catch((err) => {
    console.warn('Failed to refresh taskbar player topmost state:', err);
  });
}

async function stabilizeTaskbarWindowGeometry(targetWindow: WebviewWindow) {
  if (isTaskbarPlayerDragging || isResizingTaskbar) return;
  await updatePosition(targetWindow);
  if (isAlwaysOnTopSetting) await refreshTaskbarWindowTopmost();
}

function scheduleTaskbarWindowGeometryStabilization(targetWindow: WebviewWindow) {
  void stabilizeTaskbarWindowGeometry(targetWindow);

  for (const delay of [120, 350, 900, 1600]) {
    window.setTimeout(() => {
      void stabilizeTaskbarWindowGeometry(targetWindow);
    }, delay);
  }
}

async function getTaskbarPositionBounds(): Promise<TaskbarWindowPosition | null> {
  let primary = await primaryMonitor().catch(() => null);
  if (!primary) {
    const monitors = await availableMonitors().catch(() => []);
    primary = monitors.find(monitor => monitor.position.x === 0 && monitor.position.y === 0)
      ?? monitors[0] ?? null;
  }
  const geometry = await invoke<TaskbarTrayGeometry>('get_taskbar_tray_geometry').catch((err) => {
    console.warn('Failed to invoke get_taskbar_tray_geometry:', err);
    return null;
  });
  if (!geometry) return null;

  const scaleFactor = resolveTaskbarPositionScaleFactor(geometry, primary?.scaleFactor);
  const workArea = primary ? {
    top: primary.workArea.position.y / scaleFactor,
    bottom: (primary.workArea.position.y + primary.workArea.size.height) / scaleFactor,
  } : null;
  const horizontal = resolveTaskbarHorizontalPosition(geometry, configuredWindowWidth, scaleFactor);
  if (horizontal) return { ...horizontal, scaleFactor, workArea };

  // Keep the established work-area fallback for a vertical taskbar. Invalid
  // native geometry is retried later instead of being used to migrate a position.
  const rect = geometry.taskbar_rect_physical;
  if (![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)
    || rect.right <= rect.left || rect.bottom <= rect.top || !primary) return null;

  const workOrigin = primary.workArea.position.toLogical(scaleFactor);
  const workAreaSize = primary.workArea.size.toLogical(scaleFactor);
  const minX = Math.ceil(workOrigin.x);
  const maxX = Math.max(minX, Math.floor(workOrigin.x + workAreaSize.width - configuredWindowWidth));
  return {
    minX,
    maxX,
    baseX: minX,
    y: Math.round(workOrigin.y + workAreaSize.height - TASKBAR_PLAYER_WINDOW_HEIGHT - 8),
    height: TASKBAR_PLAYER_WINDOW_HEIGHT,
    scaleFactor,
    workArea,
  };
}

// 自由位置以逻辑坐标保存，并按窗口所在显示器的缩放换算回物理像素。
async function applyFreePosition(targetWindow: WebviewWindow, position: TaskbarFreePosition) {
  const savedScale = position.scaleFactor ?? await targetWindow.scaleFactor();
  if (!Number.isFinite(savedScale) || savedScale <= 0) return;
  const monitors = await availableMonitors().catch(() => []);
  // 以小条中心的物理坐标找屏幕。断开副屏时退回主屏，保留原坐标供重新连接。
  const centerX = (position.x + configuredWindowWidth / 2) * savedScale;
  const centerY = (position.y + TASKBAR_PLAYER_WINDOW_HEIGHT / 2) * savedScale;
  const active = monitors.find(({ position: p, size }) =>
    centerX >= p.x && centerX < p.x + size.width && centerY >= p.y && centerY < p.y + size.height);
  const monitor = active ?? monitors.find(m => m.position.x === 0 && m.position.y === 0) ?? monitors[0];
  const scale = monitor?.scaleFactor ?? savedScale;
  const area = monitor?.workArea;
  let x = position.x * savedScale / scale;
  let y = position.y * savedScale / scale;
  let workArea: TaskbarWorkAreaBounds | null = null;
  if (monitor && area) {
    workArea = { top: area.position.y / scale, bottom: (area.position.y + area.size.height) / scale };
    // 自由拖动允许放在任务栏上，只有播控条本身需要留在屏幕内。
    if (active) {
      const top = monitor.position.y / scale;
      y = Math.max(top, Math.min(y, top + monitor.size.height / scale - TASKBAR_PLAYER_WINDOW_HEIGHT));
    } else {
      const left = area.position.x / scale;
      x = Math.max(left, Math.min(x, left + area.size.width / scale - configuredWindowWidth));
      y = Math.max(workArea.top, Math.min(y, workArea.bottom - TASKBAR_PLAYER_WINDOW_HEIGHT));
    }
  }
  await applyTaskbarBounds(targetWindow, x, y, configuredWindowWidth, TASKBAR_PLAYER_WINDOW_HEIGHT, scale, workArea);
}

async function seedFreePositionFromCurrentWindow(targetWindow: WebviewWindow): Promise<TaskbarFreePosition | null> {
  try {
    const [physical, scaleFactor] = await Promise.all([
      targetWindow.outerPosition(),
      targetWindow.scaleFactor(),
    ]);
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return null;
    // 始终保存播控条的左上角，向上展开时要加回面板占用的高度。
    const position = {
      scaleFactor,
      x: Math.round(physical.x / scaleFactor),
      y: Math.round(physical.y / scaleFactor + barOffsetY),
    };
    configuredFreePosition = position;
    persistTaskbarFreePosition?.(position);
    return position;
  } catch (error) {
    console.warn('Failed to read the current taskbar player position:', error);
    return null;
  }
}

// 核心自愈与几何定位控制器（带 pending 控制的并发锁机制）
async function updatePosition(existing?: WebviewWindow) {
  if (isTaskbarPlayerDragging) return;

  const targetWindow = existing ?? await getTaskbarPlayerWindow();
  if (!targetWindow) return;

  if (isPositioning) {
    pendingPositionUpdate = true;
    return;
  }

  isPositioning = true;
  try {
    do {
      pendingPositionUpdate = false;

      if (isTaskbarPlayerDragging) break;

      // A free placement keeps its screen coordinates until the next dock.
      if (!isTaskbarDocked) {
        if (!configuredFreePosition) {
          // 旧版自由模式没有记录坐标时以底栏位置作为起点，
          // 避免窗口创建时的临时坐标被当成用户选择的位置。
          const dock = await getTaskbarPositionBounds();
          if (dock) {
            const offset = clampTaskbarLeftOffset(configuredLeftOffset ?? 0, dock);
            configuredFreePosition = {
              scaleFactor: dock.scaleFactor,
              x: Math.round(dock.minX + offset),
              y: Math.round(dock.y),
            };
            currentPositionBounds = dock;
            persistTaskbarFreePosition?.(configuredFreePosition);
          }
        }
        const freePosition = configuredFreePosition
          ?? await seedFreePositionFromCurrentWindow(targetWindow);
        if (freePosition) await applyFreePosition(targetWindow, freePosition);
        continue;
      }

      const position = await getTaskbarPositionBounds();
      if (!position || isTaskbarPlayerDragging) break;
      currentPositionBounds = position;

      // Migrate the legacy absolute X only after native geometry is available.
      // Future monitor, width and tray changes use the same relative offset.
      if (configuredLeftOffset === null) {
        const savedX = readSavedTaskbarPositionX();
        configuredLeftOffset = clampTaskbarLeftOffset(
          savedX === null ? 0 : savedX - position.minX,
          position,
        );
        persistTaskbarLeftOffset?.(configuredLeftOffset);
        if (typeof localStorage !== 'undefined') localStorage.removeItem(TASKBAR_PLAYER_POSITION_X_KEY);
      }

      // 允许负偏移：拖到屏幕左边缘外时可以继续把卡片藏出去。
      const offset = clampTaskbarLeftOffset(
        configuredLeftOffset,
        position,
        Math.max(0, configuredWindowWidth - 18),
      );
      // The geometry was converted with the taskbar monitor's scale. Passing a
      // physical position prevents Tao from applying the window's previous DPI.
      await applyTaskbarBounds(
        targetWindow,
        position.minX + offset,
        position.y,
        configuredWindowWidth,
        position.height,
        position.scaleFactor,
        position.workArea,
      );

    } while (pendingPositionUpdate);
  } finally {
    isPositioning = false;
  }
}

async function getTaskbarPlayerWindow() {
  return WebviewWindow.getByLabel(TASKBAR_PLAYER_WINDOW_LABEL);
}

// 确保并初始化任务栏播控窗口
async function ensureTaskbarPlayerWindow() {
  const existing = await getTaskbarPlayerWindow();
  if (existing) {
    return existing;
  }

  if (!taskbarPlayerWindowPromise) {
    isTaskbarPlayerReady = false;
    taskbarPlayerReadyPromise = null;
    resolveTaskbarPlayerReady = null;
    taskbarPlayerWindowPromise = invoke('create_taskbar_window', {
      width: configuredWindowWidth,
      height: TASKBAR_PLAYER_WINDOW_HEIGHT,
      alwaysOnTop: isAlwaysOnTopSetting,
    }).then(async () => {
      const created = await getTaskbarPlayerWindow();
      if (!created) throw new Error('Taskbar player window was not created');
      return created;
    }).finally(() => { taskbarPlayerWindowPromise = null; });
  }
  return taskbarPlayerWindowPromise;
}

function markTaskbarPlayerReady() {
  isTaskbarPlayerReady = true;
  resolveTaskbarPlayerReady?.();
  resolveTaskbarPlayerReady = null;
  taskbarPlayerReadyPromise = null;
}

function waitForTaskbarPlayerReady(timeoutMs = 1500) {
  if (isTaskbarPlayerReady) {
    return Promise.resolve();
  }

  if (!taskbarPlayerReadyPromise) {
    taskbarPlayerReadyPromise = new Promise<void>((resolve) => {
      resolveTaskbarPlayerReady = resolve;
      window.setTimeout(resolve, timeoutMs);
    });
  }

  return taskbarPlayerReadyPromise;
}

function waitForTaskbarPlayerStateApplied(timeoutMs = 500) {
  return new Promise<void>((resolve) => {
    resolveTaskbarPlayerStateApplied = resolve;
    window.setTimeout(resolve, timeoutMs);
  });
}

export function useTaskbarPlayerBridge() {
  const mainWindow = getCurrentWindow();
  let native = false;
  let nativeQueueOpen = false;
  let lifecycle = Promise.resolve();
  const sendNative = (kind: string, data?: unknown) =>
    invoke<boolean>('native_taskbar', { message: { kind, data } });
  const fallbackToWebview = (error: unknown) => {
    if (!native) return;
    console.warn('Native taskbar rendering failed:', error);
    lifecycle = lifecycle.then(async () => {
      if (!native) return;
      await destroyTaskbarPlayerWindow();
      if (settings.value.showTaskbarPlayer) await openTaskbarPlayerWindow(true);
    }).catch(console.error);
  };
  const updateNative = async (kind: string, data: unknown) => {
    if (!await sendNative(kind, data)) throw new Error('Native taskbar unavailable');
  };
  const { settings, audioDelay, patchSettings } = useSettings();
  const persistLeftOffset = (offset: number) => patchSettings({ taskbarLeftOffset: offset });
  persistTaskbarLeftOffset = persistLeftOffset;
  const persistFreePosition = (position: TaskbarFreePosition | null) => {
    patchSettings({ taskbarFreePosition: position });
  };
  persistTaskbarFreePosition = persistFreePosition;
  watch(
    [
      () => settings.value.taskbarWindowWidth,
      () => settings.value.taskbarLeftOffset,
      () => settings.value.taskbarPositionLocked,
      () => settings.value.taskbarFreePosition?.x,
      () => settings.value.taskbarFreePosition?.y,
      () => settings.value.taskbarFreePosition?.scaleFactor,
    ],
    ([width, offset, docked]) => {
      configuredWindowWidth = normalizeTaskbarWidth(width, TASKBAR_PLAYER_MAX_WIDTH);
      configuredLeftOffset = offset === null ? null : normalizeTaskbarLeftOffset(offset);
      isTaskbarDocked = docked !== false;
      configuredFreePosition = normalizeTaskbarFreePosition(settings.value.taskbarFreePosition);
      if (native) return;
      if (!isResizingTaskbar) {
        void getTaskbarPlayerWindow().then(targetWindow => {
          if (targetWindow) return stabilizeTaskbarWindowGeometry(targetWindow);
        }).catch(error => console.warn('Failed to update taskbar window geometry:', error));
      }
    },
    { immediate: true, flush: 'sync' },
  );
  watch(() => settings.value.taskbarAlwaysOnTop, enabled => {
    isAlwaysOnTopSetting = enabled !== false;
    if (!native) void applyAlwaysOnTop(isAlwaysOnTopSetting);
  }, { immediate: true });

  const {
    currentSong,
    currentTime,
    isPlaying,
    volume,
    playQueuePaths,
    seekTo,
    playSong,
    togglePlay,
    prevSong,
    nextSong,
    handleVolume,
    toggleMute,
  } = usePlayer();
  const { parsedLyrics, lyricsStatus } = useLyrics();
  const { loadCover, loadCoverPath } = useCoverCache();
  const { loadSong } = useLibrarySongResolver();
  const { isDarkTheme } = useThemeSettings();

  const isTaskbarPlayerVisible = ref(false);
  const unlisteners: Array<() => void> = [];
  let checkTimer: number | null = null;
  let checkingVisibility = false;
  let pendingVisibilityCheck = false;
  let lastGeometryFallbackAt = 0;
  let updateSequence = 0;
  let playbackSyncTimer: ReturnType<typeof setTimeout> | null = null;
  const playbackClockTracker = createTaskbarPlaybackClockTracker();
  let lyricsSongPath = currentSong.value?.path ?? null;
  let dragEventSequence = 0;

  // Audio loading can change currentSong before loadLyrics clears the previous
  // document. Do not label the previous song's lyrics as belonging to the new one.
  watch(parsedLyrics, () => {
    lyricsSongPath = currentSong.value?.path ?? null;
  }, { flush: 'sync' });

  const createPlaybackPayload = (): TaskbarPlayerPlaybackPayload => ({
    songPath: currentSong.value?.path ?? null,
    playbackTime: currentTime.value,
    syncedAt: playbackClockTracker.resolveSyncedAt(currentTime.value),
    isPlaying: isPlaying.value,
    audioDelay: audioDelay.value,
    volume: Math.round(volume.value),
  });

  // Send only the clock on progress ticks; covers and lyric documents change much less often.
  const emitPlaybackToTaskbarPlayer = () => {
    if (native) {
      void updateNative('clock', createPlaybackPayload()).catch(fallbackToWebview);
      return;
    }
    if (!isTaskbarPlayerVisible.value) return;
    void emitTo<TaskbarPlayerPlaybackPayload>(
      TASKBAR_PLAYER_WINDOW_LABEL,
      TASKBAR_PLAYER_PLAYBACK_EVENT,
      createPlaybackPayload(),
    ).catch(error => console.warn('Failed to sync taskbar player playback:', error));
  };

  const cancelPlaybackSync = () => {
    if (playbackSyncTimer !== null) {
      clearTimeout(playbackSyncTimer);
      playbackSyncTimer = null;
    }
  };

  // Preserve the timestamp of the actual sample, including while the main window
  // is in low-power mode. Resuming must not project across time spent paused.
  watch([currentTime, isPlaying, () => currentSong.value?.path], () => {
    playbackClockTracker.markPlaybackTimeSample(currentTime.value);
  }, { immediate: true, flush: 'sync' });

  watch(currentTime, (time, previous) => {
    // Native lyrics follow the audio engine's atomic sample clock directly.
    if (native) {
      if (!isPlaying.value || time < previous || time - previous > 1) emitPlaybackToTaskbarPlayer();
      return;
    }
    if (!isTaskbarPlayerVisible.value || playbackSyncTimer !== null
      || lyricsStatus.value !== 'ready' || !parsedLyrics.value.length) return;
    playbackSyncTimer = setTimeout(() => {
      playbackSyncTimer = null;
      emitPlaybackToTaskbarPlayer();
    }, TASKBAR_PLAYBACK_SYNC_INTERVAL_MS);
  });

  watch([isPlaying, audioDelay], () => {
    cancelPlaybackSync();
    emitPlaybackToTaskbarPlayer();
  });

  // 音量面板需要即时反馈，不能等下一次进度心跳。
  watch(volume, () => {
    cancelPlaybackSync();
    emitPlaybackToTaskbarPlayer();
  });

  const createStatePayload = async (): Promise<TaskbarPlayerStatePayload> => {
    const song = currentSong.value;
    const coverUrl = song?.path ? await (native ? loadCoverPath : loadCover)(song.path).catch(() => '') : '';

    return {
      ...createPlaybackPayload(),
      currentSong: song,
      coverUrl: coverUrl || '',
      isDarkTheme: isDarkTheme.value,
      backgroundOpacity: settings.value.taskbarBackgroundOpacity,
      backgroundHideDelaySecs: settings.value.taskbarAutoHideBackground
        ? settings.value.taskbarBackgroundHideDelaySecs : 0,
      backgroundMode: settings.value.taskbarBackgroundMode,
      backgroundColor: settings.value.taskbarBackgroundColor,
      frameShape: settings.value.taskbarFrameShape,
      alwaysOnTop: settings.value.taskbarAlwaysOnTop !== false,
      textColor: settings.value.taskbarTextColor,
      contentMode: settings.value.taskbarContentMode,
      lyricEffect: settings.value.taskbarLyricEffect,
      lyricHighlightColor: settings.value.taskbarLyricHighlightColor,
      translationKaraoke: settings.value.taskbarTranslationKaraoke,
      coverShape: settings.value.taskbarCoverShape,
      coverRotate: settings.value.taskbarCoverRotate,
      doubleClickToPause: settings.value.doubleClickCurrentSongToPause === true,
      parsedLyrics: lyricsStatus.value === 'ready' && lyricsSongPath === song?.path
        ? toRaw(parsedLyrics.value)
        : [],
      lyricsStatus: lyricsStatus.value,
    };
  };

  let stateDirty = false;
  const emitStateToTaskbarPlayer = async () => {
    stateDirty = false;
    const currentSeq = ++updateSequence;
    if (native) {
      const payload = await createStatePayload();
      if (!native || currentSeq !== updateSequence || payload.currentSong?.path !== currentSong.value?.path) return;
      const song = payload.currentSong;
      await updateNative('state', {
        ...payload,
        currentSong: song && { title: song.title || song.name, artist: song.artist || '' },
        parsedLyrics: createTaskbarLyricDisplayLines(payload.parsedLyrics),
        width: configuredWindowWidth,
        offset: configuredLeftOffset ?? 0,
        position: isTaskbarDocked ? null : configuredFreePosition,
        fullscreen: isPlayerDetailFullscreen.value,
      });
      return;
    }
    const targetWindow = await getTaskbarPlayerWindow();
    if (!targetWindow) return;

    const payload = await createStatePayload();
    if (currentSeq !== updateSequence || payload.currentSong?.path !== currentSong.value?.path) {
      return;
    }

    const appliedPromise = waitForTaskbarPlayerStateApplied();
    await emitTo<TaskbarPlayerStatePayload>(
      TASKBAR_PLAYER_WINDOW_LABEL,
      TASKBAR_PLAYER_STATE_EVENT,
      payload,
    );
    await appliedPromise;
  };

  const openTaskbarPlayerWindow = async (fallback = false) => {
    if (!fallback && !await getTaskbarPlayerWindow()) {
      try {
        native = await sendNative('open') === true;
        if (native) {
          await emitStateToTaskbarPlayer();
          return;
        }
      } catch (error) {
        console.warn('Native taskbar unavailable, using WebView:', error);
        if (native) await sendNative('close').catch(() => undefined);
        native = false;
      }
    }
    const targetWindow = await ensureTaskbarPlayerWindow();
    await waitForTaskbarPlayerReady();
    if (!settings.value.showTaskbarPlayer) return;

    await applyAlwaysOnTop(isAlwaysOnTopSetting);

    // Tauri 2 官方 API 缩放更改监听绑定
    if (unlistenScaleChange) {
      unlistenScaleChange();
      unlistenScaleChange = null;
    }
    unlistenScaleChange = await targetWindow.onScaleChanged(() => {
      scheduleTaskbarWindowGeometryStabilization(targetWindow);
    }).catch((err) => {
      console.warn('Failed to listen scale change:', err);
      return null;
    });

    if (!settings.value.showTaskbarPlayer || checkTimer !== null) return;
    checkTimer = window.setInterval(checkTaskbarPlayerVisibility, TASKBAR_FULLSCREEN_CHECK_INTERVAL_MS);
    await checkTaskbarPlayerVisibility();
  };

  const destroyTaskbarPlayerWindow = async () => {
    if (native) {
      native = false;
      nativeQueueOpen = false;
      updateSequence++;
      await sendNative('close');
      return;
    }
    isQueuePanelOpen = false;
    barOffsetY = 0;
    cancelPlaybackSync();
    updateSequence++;
    dragEventSequence++;
    isTaskbarPlayerDragging = false;
    currentPositionBounds = null;
    stopCheckLoop();
    if (unlistenScaleChange) {
      unlistenScaleChange();
      unlistenScaleChange = null;
    }
    // Stop the guard even if the native window has already disappeared.
    await invoke('uninstall_taskbar_zorder_guard').catch((error) => {
      console.warn('Failed to uninstall taskbar z-order guard:', error);
    });
    if (taskbarPlayerWindowPromise) await taskbarPlayerWindowPromise.catch(() => null);
    const targetWindow = await getTaskbarPlayerWindow();
    if (!targetWindow) {
      isTaskbarPlayerReady = false;
      taskbarPlayerReadyPromise = null;
      resolveTaskbarPlayerReady = null;
      isTaskbarPlayerVisible.value = false;
      return;
    }

    try {
      await targetWindow.destroy();
    } catch (error) {
      console.warn('Failed to destroy taskbar player window:', error);
    } finally {
      taskbarPlayerWindowPromise = null;
      isTaskbarPlayerReady = false;
      taskbarPlayerReadyPromise = null;
      resolveTaskbarPlayerReady = null;
      isTaskbarPlayerVisible.value = false;
    }
  };

  const checkTaskbarPlayerVisibility = async () => {
    if (checkTimer === null) return;
    pendingVisibilityCheck = true;
    if (checkingVisibility) return;

    checkingVisibility = true;
    try {
      while (pendingVisibilityCheck && checkTimer !== null && settings.value.showTaskbarPlayer) {
        pendingVisibilityCheck = false;
        const timer = checkTimer;
        const isActive = () => checkTimer === timer && settings.value.showTaskbarPlayer;

        try {
          const targetWindow = await getTaskbarPlayerWindow();
          if (!targetWindow || !isActive()) continue;

          // The foreground check deliberately excludes LyciaMusic's own windows.
          const foreground = isPlayerDetailFullscreen.value ? null
            : await invoke<{ isFullscreen: boolean }>('get_foreground_fullscreen_state');
          if (!isActive()) continue;

          if (isPlayerDetailFullscreen.value || foreground?.isFullscreen) {
            if (isTaskbarPlayerVisible.value) {
              isQueuePanelOpen = false;
              await emitTo<TaskbarPlayerPanelPayload>(
                TASKBAR_PLAYER_WINDOW_LABEL, TASKBAR_PLAYER_PANEL_EVENT, { open: false },
              );
              await targetWindow.hide();
              if (!isActive()) continue;
              isTaskbarPlayerVisible.value = false;
              cancelPlaybackSync();
              await emitTo(TASKBAR_PLAYER_WINDOW_LABEL, TASKBAR_PLAYER_VISIBILITY_EVENT, { visible: false });
            }
          } else if (!isTaskbarPlayerVisible.value) {
            await stabilizeTaskbarWindowGeometry(targetWindow);
            await emitStateToTaskbarPlayer();
            if (!isActive() || isPlayerDetailFullscreen.value) continue;

            await targetWindow.show();
            if (!isActive()) continue;
            isTaskbarPlayerVisible.value = true;
            if (isPlayerDetailFullscreen.value) continue;

            await emitTo(TASKBAR_PLAYER_WINDOW_LABEL, TASKBAR_PLAYER_VISIBILITY_EVENT, { visible: true });
            lastGeometryFallbackAt = Date.now();
            if (stateDirty) await emitStateToTaskbarPlayer();
          } else if (
            !isTaskbarPlayerDragging
            && Date.now() - lastGeometryFallbackAt >= TASKBAR_GEOMETRY_FALLBACK_INTERVAL_MS
          ) {
            // 低频兜底应对托盘变化或 Explorer 重建，避免每秒重复 Win32 几何查询。
            lastGeometryFallbackAt = Date.now();
            void stabilizeTaskbarWindowGeometry(targetWindow);
          }
        } catch (error) {
          console.warn('Failed to update taskbar player visibility:', error);
        }
      }
    } finally {
      checkingVisibility = false;
    }
  };

  watch(isPlayerDetailFullscreen, checkTaskbarPlayerVisibility);

  const stopCheckLoop = () => {
    if (checkTimer !== null) {
      window.clearInterval(checkTimer);
      checkTimer = null;
    }
  };

  const emitQueueToTaskbarPlayer = async () => {
    const targetWindow = await getTaskbarPlayerWindow();
    if (!targetWindow) return;
    await emitTo<TaskbarPlayerQueuePayload>(
      TASKBAR_PLAYER_WINDOW_LABEL,
      TASKBAR_PLAYER_QUEUE_EVENT,
      {
        paths: [...playQueuePaths.value],
      },
    ).catch(error => console.warn('Failed to sync taskbar queue:', error));
  };

  async function applyAlwaysOnTop(enabled: boolean) {
    const targetWindow = await getTaskbarPlayerWindow();
    if (!targetWindow) return;
    await targetWindow.setAlwaysOnTop(enabled).catch((error) => {
      console.warn('Failed to update taskbar player topmost:', error);
    });
    if (enabled) {
      await invoke<boolean>('install_taskbar_zorder_guard').catch(() => false);
      return;
    }
    // 关闭置顶时需要卸掉守护，否则守护会继续把它顶到最上层。
    await invoke('uninstall_taskbar_zorder_guard').catch(() => undefined);
  }

  const setQueuePanelOpen = async (open: boolean) => {
    const changed = isQueuePanelOpen !== open;
    isQueuePanelOpen = open;
    const targetWindow = await getTaskbarPlayerWindow();
    if (changed && targetWindow) {
      await updatePosition(targetWindow);
      if (isAlwaysOnTopSetting) await refreshTaskbarWindowTopmost();
    }
    if (open !== isQueuePanelOpen) return;
    if (open) {
      await emitQueueToTaskbarPlayer();
    } else {
      await emitTo<TaskbarPlayerPanelPayload>(
        TASKBAR_PLAYER_WINDOW_LABEL, TASKBAR_PLAYER_PANEL_EVENT, { open: false },
      ).catch(error => console.warn('Failed to sync taskbar panel state:', error));
    }
  };

  const handleAction = async (action: TaskbarPlayerAction) => {
    switch (action.type) {
      case 'toggle-main-window':
        await toggleMainWindowVisibility(mainWindow);
        break;
      case 'toggle-play':
        await togglePlay();
        break;
      case 'prev-song':
        prevSong('taskbar');
        break;
      case 'next-song':
        nextSong('taskbar');
        break;
      case 'set-volume': {
        const next = Math.max(0, Math.min(100, Math.round(action.volume)));
        await handleVolume({ target: { value: String(next) } } as unknown as Event);
        break;
      }
      case 'toggle-mute':
        await toggleMute();
        break;
      case 'set-queue-panel':
        await setQueuePanelOpen(action.open);
        break;
      case 'close-queue':
        await setQueuePanelOpen(false);
        break;
      case 'play-queue-path': {
        const song = await loadSong(action.path);
        if (song) await playSong(song, { preserveQueue: true });
        break;
      }
      case 'seek-lyric':
        await seekTo(Math.max(0, action.time + audioDelay.value));
        break;
      case 'seek-play-lyric':
        await seekTo(Math.max(0, action.time + audioDelay.value));
        // 双击歌词直接开始播放，不需要再点一次播放按钮。
        if (!isPlaying.value) await togglePlay();
        break;
      case 'close':
        settings.value.showTaskbarPlayer = false;
        break;
      case 'set-width': {
        const nextWidth = normalizeTaskbarWidth(action.width, TASKBAR_PLAYER_MAX_WIDTH);
        if (nextWidth === configuredWindowWidth) break;
        markTaskbarResizing();
        const delta = nextWidth - configuredWindowWidth;
        if (isTaskbarDocked) {
          const current = configuredLeftOffset ?? 0;
          // 拖左侧：左端跟着走、右端不动；拖右侧：右端跟着走、左端不动。
          const nextOffset = action.anchor === 'left' ? current - delta : current;
          const bounds = currentPositionBounds ?? await getTaskbarPositionBounds();
          const clamped = bounds
            ? clampTaskbarLeftOffset(nextOffset, bounds, Math.max(0, nextWidth - 18))
            : nextOffset;
          configuredLeftOffset = clamped;
          patchSettings({ taskbarWindowWidth: nextWidth, taskbarLeftOffset: clamped });
        } else if (configuredFreePosition) {
          if (action.anchor === 'left') {
            configuredFreePosition = { ...configuredFreePosition, x: configuredFreePosition.x - delta };
          }
          patchSettings({
            taskbarWindowWidth: nextWidth,
            ...(configuredFreePosition ? { taskbarFreePosition: configuredFreePosition } : {}),
          });
        } else {
          patchSettings({ taskbarWindowWidth: nextWidth });
        }
        // watcher 在拉伸期间不再触发几何自愈，这里统一走带并发锁的重定位。
        void updatePosition();
        break;
      }
      default:
        break;
    }
  };

  onMounted(async () => {
    unlisteners.push(
      await onMainWindowExit(() => settings.value.closeToTray, async () => {
        await lifecycle;
        await destroyTaskbarPlayerWindow();
      })
    );

    unlisteners.push(
      await listen(TASKBAR_PLAYER_READY_EVENT, () => {
        markTaskbarPlayerReady();
      })
    );

    unlisteners.push(
      await listen(TASKBAR_PLAYER_STATE_APPLIED_EVENT, () => {
        resolveTaskbarPlayerStateApplied?.();
        resolveTaskbarPlayerStateApplied = null;
      })
    );

    unlisteners.push(
      await listen<TaskbarPlayerAction>(TASKBAR_PLAYER_ACTION_EVENT, (event) => {
        void handleAction(event.payload);
      })
    );

    unlisteners.push(
      await listen<TaskbarPlayerPanelPayload>(TASKBAR_PLAYER_PANEL_REQUEST_EVENT, (event) => {
        void setQueuePanelOpen(event.payload.open);
      })
    );

    unlisteners.push(
      await listen<TaskbarPlayerDragPayload>(TASKBAR_PLAYER_DRAG_EVENT, async (event) => {
        const sequence = ++dragEventSequence;
        if (event.payload.dragging) {
          isTaskbarPlayerDragging = true;
          return;
        }
        if (event.payload.position) {
          // A free drop undocks immediately, even if the drag began on the taskbar.
          const freePosition = normalizeTaskbarFreePosition(event.payload.position);
          if (sequence !== dragEventSequence) return;
          if (freePosition) {
            configuredFreePosition = freePosition;
            patchSettings({ taskbarFreePosition: freePosition, taskbarPositionLocked: false });
          }
        } else if (event.payload.leftOffset !== undefined) {
          const position = await getTaskbarPositionBounds() ?? currentPositionBounds;
          if (sequence !== dragEventSequence) return;
          if (position) currentPositionBounds = position;
          const offset = normalizeTaskbarLeftOffset(event.payload.leftOffset);
          // Persist the released position before automatic positioning resumes.
          patchSettings({
            taskbarPositionLocked: true, taskbarFreePosition: null,
            taskbarLeftOffset: position ? clampTaskbarLeftOffset(offset, position) : offset,
          });
        }
        if (sequence !== dragEventSequence) return;
        isTaskbarPlayerDragging = false;
        void getTaskbarPlayerWindow().then(targetWindow => {
          if (targetWindow) return stabilizeTaskbarWindowGeometry(targetWindow);
        }).catch(error => console.warn('Failed to stabilize taskbar window after dragging:', error));
      })
    );

    unlisteners.push(
      await listen<{ width: number; offset: number; position: TaskbarFreePosition | null }>(
        'native-taskbar:bounds', ({ payload }) => {
          if (!native) return;
          patchSettings({
            taskbarWindowWidth: payload.width,
            taskbarLeftOffset: payload.offset,
            taskbarFreePosition: payload.position,
            taskbarPositionLocked: payload.position === null,
          });
        }),
      await listen<boolean>('native-taskbar:queue', ({ payload }) => {
        if (!native) return;
        nativeQueueOpen = payload;
        if (payload) void updateNative('queue', playQueuePaths.value).catch(fallbackToWebview);
      }),
      await listen<string>('native-taskbar:failed', ({ payload }) => fallbackToWebview(payload)),
    );

    watch(
      () => settings.value.showTaskbarPlayer,
      enabled => {
        lifecycle = lifecycle.then(async () => {
          if (enabled) await openTaskbarPlayerWindow();
          else await destroyTaskbarPlayerWindow();
        }).catch(console.error);
      },
      { immediate: true }
    );
    watch([isPlayerDetailFullscreen, () => settings.value.taskbarWindowWidth,
      () => settings.value.taskbarLeftOffset, () => settings.value.taskbarFreePosition?.x,
      () => settings.value.taskbarFreePosition?.y, () => settings.value.taskbarFreePosition?.scaleFactor,
      () => settings.value.taskbarPositionLocked], () => {
      if (native) void updateNative('place', {
        fullscreen: isPlayerDetailFullscreen.value, width: configuredWindowWidth,
        offset: configuredLeftOffset ?? 0, position: isTaskbarDocked ? null : configuredFreePosition,
      }).catch(fallbackToWebview);
    });

    watch(playQueuePaths, () => {
      if (nativeQueueOpen) void updateNative('queue', playQueuePaths.value).catch(fallbackToWebview);
      if (isQueuePanelOpen) void emitQueueToTaskbarPlayer();
    });

    // 观察播放器核心状态改变，向子窗口推送
    watch(
      [
        currentSong,
        isDarkTheme,
        parsedLyrics,
        () => settings.value.taskbarBackgroundOpacity,
        () => settings.value.taskbarAutoHideBackground,
        () => settings.value.taskbarBackgroundHideDelaySecs,
        () => settings.value.taskbarAlwaysOnTop,
        () => settings.value.taskbarBackgroundMode,
        () => settings.value.taskbarBackgroundColor,
        () => settings.value.taskbarFrameShape,
        () => settings.value.taskbarTextColor,
        () => settings.value.taskbarContentMode,
        () => settings.value.taskbarLyricEffect,
        () => settings.value.taskbarLyricHighlightColor,
        () => settings.value.taskbarTranslationKaraoke,
        () => settings.value.taskbarCoverShape,
        () => settings.value.taskbarCoverRotate,
        () => settings.value.doubleClickCurrentSongToPause,
        lyricsStatus,
      ],
      () => {
        if (!native && !isTaskbarPlayerVisible.value) {
          stateDirty = true;
          return;
        }
        void emitStateToTaskbarPlayer().catch(error => {
          if (native) fallbackToWebview(error);
          else console.warn('Failed to sync taskbar state:', error);
        });
      },
      { deep: true }
    );
  });

  onUnmounted(() => {
    if (native) void destroyTaskbarPlayerWindow();
    cancelPlaybackSync();
    updateSequence++;
    stopCheckLoop();
    if (unlistenScaleChange) {
      unlistenScaleChange();
      unlistenScaleChange = null;
    }
    unlisteners.splice(0).forEach((unlisten) => unlisten());
    dragEventSequence++;
    if (persistTaskbarLeftOffset === persistLeftOffset) persistTaskbarLeftOffset = null;
    if (persistTaskbarFreePosition === persistFreePosition) persistTaskbarFreePosition = null;
  });
}
