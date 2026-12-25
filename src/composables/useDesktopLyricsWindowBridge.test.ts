import { effectScope, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createDesktopLyricsPlaybackClockTracker,
  createDesktopLyricsReadyGate,
  createDesktopLyricsWindowOptions,
  formatDesktopLyricsOpenError,
  useDesktopLyricsWindowBridge,
} from './useDesktopLyricsWindowBridge';
import source from './useDesktopLyricsWindowBridge.ts?raw';
import { DESKTOP_LYRICS_BOUNDS_KEY } from '../features/desktopLyrics/shared';

declare const require: <T = unknown>(id: string) => T;

const mocks = vi.hoisted(() => {
  const { ref } = require('vue') as typeof import('vue');
  const showDesktopLyrics = ref(false);
  const parsedLyrics = ref([]);
  const lyricsStatus = ref('idle');
  const currentLyricLine = ref({ text: 'Instrumental / No lyrics' });
  const currentSong = ref(null);
  const currentTime = ref(0);
  const isPlaying = ref(false);
  const dominantColors = ref([]);
  const settings = {
    showDesktopLyrics: false,
    customLyricsFonts: [],
    lyricsSyncOffset: 0,
    desktopLyrics: {
      isAlwaysOnTop: true,
      alwaysShowShadowBackground: false,
      autoHideWhenFullscreen: true,
      autoHideWhenPaused: false,
      showDoubleLine: false,
      enableWordEffect: true,
      isLocked: false,
      showUnlockButton: false,
      persistLock: false,
      colorScheme: 'pink',
      customPlayedColor: '#ffffff',
      customUnplayedColor: '#ffffff',
      customRomajiPlayedColor: '#ffffff',
      customRomajiUnplayedColor: '#ffffff',
      customRomajiColor: '#ffffff',
      customTranslationColor: '#ffffff',
      textOpacity: 1,
      textShadowColor: '#000000',
      firstLineTextShadowStrength: 0,
      secondLineTextShadowStrength: 0,
      textStrokeColor: '#000000',
      textStrokeDepth: 0,
      playerFontScale: 1,
      playerLineGap: 1,
      playerOffsetX: 0,
      playerOffsetY: 0,
      playerAlignment: 'center',
      playerFontPreset: 'system',
      centerHorizontally: false,
    },
  };
  const lyricsSettings = {
    showTranslation: true,
    showRomaji: true,
  };
  const desktopLyricsSettings = settings.desktopLyrics;
  const targetWindow = {
    once: vi.fn(),
    setSize: vi.fn().mockResolvedValue(undefined),
    setPosition: vi.fn().mockResolvedValue(undefined),
    setAlwaysOnTop: vi.fn().mockResolvedValue(undefined),
    show: vi.fn().mockRejectedValue('window not found'),
    destroy: vi.fn().mockResolvedValue(undefined),
  };
  const WebviewWindow = vi.fn(function () { return targetWindow; }) as ReturnType<typeof vi.fn> & {
    getByLabel: ReturnType<typeof vi.fn>;
  };
  WebviewWindow.getByLabel = vi.fn().mockResolvedValue(null);

  return {
    showDesktopLyrics,
    parsedLyrics,
    lyricsStatus,
    currentLyricLine,
    currentSong,
    currentTime,
    isPlaying,
    dominantColors,
    settings,
    lyricsSettings,
    desktopLyricsSettings,
    targetWindow,
    WebviewWindow,
    usesNative: vi.fn(() => false),
    showToast: vi.fn(),
    native: {
      open: vi.fn().mockResolvedValue(undefined), state: vi.fn().mockResolvedValue(undefined),
      playback: vi.fn().mockResolvedValue(undefined), reveal: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    },
    patchSettings: vi.fn((patch) => {
      Object.assign(settings, patch);
    }),
  };
});

vi.mock('../features/desktopLyrics/native', () => ({
  usesNativeDesktopLyrics: mocks.usesNative,
  nativeDesktopLyrics: mocks.native,
}));

vi.mock('./toast', () => ({ useToast: () => ({ showToast: mocks.showToast }) }));

vi.mock('@tauri-apps/api/dpi', () => ({
  PhysicalPosition: class {
    constructor(public x: number, public y: number) {}
  },
  PhysicalSize: class {
    constructor(public width: number, public height: number) {}
  },
}));

vi.mock('@tauri-apps/api/event', () => ({
  emitTo: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: mocks.WebviewWindow,
}));

vi.mock('@tauri-apps/api/window', () => ({
  availableMonitors: vi.fn(),
  getCurrentWindow: vi.fn(() => ({
    onCloseRequested: vi.fn().mockResolvedValue(() => {}),
  })),
}));

vi.mock('../features/playback/store', () => ({
  usePlaybackStore: vi.fn(() => ({
    currentSong: mocks.currentSong,
    currentTime: mocks.currentTime,
    isPlaying: mocks.isPlaying,
  })),
}));

vi.mock('../features/settings/store', () => ({
  useSettingsStore: vi.fn(() => ({
    settings: mocks.settings,
    audioDelay: mocks.currentTime,
    patchSettings: mocks.patchSettings,
  })),
}));

vi.mock('../shared/stores/ui', () => ({
  useUiStore: vi.fn(() => ({
    dominantColors: mocks.dominantColors,
  })),
}));

vi.mock('./lyrics', () => ({
  useLyrics: vi.fn(() => ({
    showDesktopLyrics: mocks.showDesktopLyrics,
    parsedLyrics: mocks.parsedLyrics,
    lyricsStatus: mocks.lyricsStatus,
    currentLyricLine: mocks.currentLyricLine,
    lyricsSettings: mocks.lyricsSettings,
    desktopLyricsSettings: mocks.desktopLyricsSettings,
  })),
}));

vi.mock('./player', () => ({
  usePlayer: vi.fn(() => ({
    togglePlay: vi.fn(),
    prevSong: vi.fn(),
    nextSong: vi.fn(),
  })),
}));

describe('desktop lyrics window bridge', () => {
  beforeEach(() => {
    mocks.showDesktopLyrics.value = false;
    mocks.settings.showDesktopLyrics = false;
    mocks.desktopLyricsSettings.centerHorizontally = false;
    mocks.patchSettings.mockClear();
    mocks.showToast.mockClear();
    mocks.usesNative.mockReturnValue(false);
    Object.values(mocks.native).forEach((method) => method.mockReset().mockResolvedValue(undefined));
    mocks.targetWindow.once.mockImplementation((event: string, handler: () => void) => {
      if (event === 'tauri://created') {
        queueMicrotask(handler);
      }
      return Promise.resolve(() => {});
    });
    mocks.targetWindow.show.mockRejectedValue('window not found');
    mocks.WebviewWindow.mockClear();
    mocks.WebviewWindow.getByLabel.mockResolvedValue(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('creates the desktop lyrics window without stealing main window focus', () => {
    expect(createDesktopLyricsWindowOptions({
      alwaysOnTop: true,
      hasStoredBounds: false,
    })).toMatchObject({
      alwaysOnTop: true,
      center: true,
      focus: false,
      focusable: true,
      visible: false,
      minWidth: 520,
      minHeight: 160,
      maxWidth: 1440,
      maxHeight: 1000,
    });
  });

  it('timestamps playback payloads at the last currentTime sample instead of send time', () => {
    let now = 1_000;
    const tracker = createDesktopLyricsPlaybackClockTracker(() => now);

    tracker.markPlaybackTimeSample(11.35);
    now += 650;

    expect(tracker.resolveSyncedAt(11.35)).toBe(1_000);
    expect(tracker.resolveSyncedAt(12)).toBe(1_650);
  });

  it('waits until the desktop lyrics window reports ready', async () => {
    vi.useFakeTimers();
    const gate = createDesktopLyricsReadyGate(1000);
    let didResolve = false;

    const waitPromise = gate.wait().then(() => {
      didResolve = true;
    });

    await Promise.resolve();
    expect(didResolve).toBe(false);

    gate.markReady();
    await waitPromise;

    expect(didResolve).toBe(true);
  });

  it('rolls back desktop lyrics visibility when opening the window fails', async () => {
    vi.useFakeTimers();
    const scope = effectScope();
    scope.run(() => useDesktopLyricsWindowBridge());

    mocks.showDesktopLyrics.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(1200);
    await nextTick();

    expect(mocks.showDesktopLyrics.value).toBe(false);
    expect(mocks.patchSettings).toHaveBeenCalledWith({ showDesktopLyrics: false });

    scope.stop();
  });

  it('stops desktop lyrics IPC sync and destroys the window when hidden', () => {
    expect(source).toMatch(/stopSyncLoop\(\);\s+await destroyDesktopLyricsWindow\(\);/);
  });

  it('uses the native Windows renderer without constructing or looking up a WebView', async () => {
    vi.useFakeTimers();
    mocks.usesNative.mockReturnValue(true);
    mocks.WebviewWindow.getByLabel.mockClear();
    const scope = effectScope();
    scope.run(() => useDesktopLyricsWindowBridge());
    mocks.showDesktopLyrics.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.native.open).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({ showTranslation: true, showDoubleLine: false, overflowMode: 'scroll' }),
    }), null);
    expect(mocks.WebviewWindow).not.toHaveBeenCalled();
    expect(mocks.WebviewWindow.getByLabel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(mocks.native.playback).toHaveBeenCalledTimes(1);
    mocks.showDesktopLyrics.value = false;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.native.close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(mocks.native.playback).toHaveBeenCalledTimes(1);
    scope.stop();
  });

  it('reopens native lyrics at saved off-screen coordinates even when centering was enabled', async () => {
    vi.useFakeTimers();
    mocks.usesNative.mockReturnValue(true);
    mocks.desktopLyricsSettings.centerHorizontally = true;
    const bounds = { x: -4500, y: 2400, width: 1800, height: 560 };
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => key === DESKTOP_LYRICS_BOUNDS_KEY ? JSON.stringify(bounds) : null),
    });
    const scope = effectScope();
    scope.run(() => useDesktopLyricsWindowBridge());

    mocks.showDesktopLyrics.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.native.open).toHaveBeenCalledWith(expect.anything(), bounds);

    mocks.showDesktopLyrics.value = false;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    mocks.showDesktopLyrics.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.native.open).toHaveBeenLastCalledWith(expect.anything(), bounds);
    mocks.showDesktopLyrics.value = false;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    scope.stop();
  });

  it('restores the fallback WebView at saved off-screen coordinates without monitor correction', async () => {
    vi.useFakeTimers();
    mocks.desktopLyricsSettings.centerHorizontally = true;
    const bounds = { x: 5000, y: -2000, width: 900, height: 280 };
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => key === DESKTOP_LYRICS_BOUNDS_KEY ? JSON.stringify(bounds) : null),
    });
    mocks.targetWindow.setPosition.mockClear();
    const scope = effectScope();
    scope.run(() => useDesktopLyricsWindowBridge());
    mocks.showDesktopLyrics.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.targetWindow.setPosition).toHaveBeenCalledWith(expect.objectContaining({ x: 5000, y: -2000 }));
    expect(mocks.WebviewWindow).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ center: false }));
    await vi.advanceTimersByTimeAsync(1200);
    scope.stop();
  });

  it('serializes a close behind an in-flight native open', async () => {
    vi.useFakeTimers();
    mocks.usesNative.mockReturnValue(true);
    let finishOpen!: () => void;
    mocks.native.open.mockImplementationOnce(() => new Promise<void>((resolve) => { finishOpen = resolve; }));
    const scope = effectScope();
    scope.run(() => useDesktopLyricsWindowBridge());
    mocks.showDesktopLyrics.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    mocks.showDesktopLyrics.value = false;
    await nextTick();
    expect(mocks.native.close).not.toHaveBeenCalled();
    finishOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.native.close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(mocks.native.playback).not.toHaveBeenCalled();
    scope.stop();
  });

  it('rolls back failed native initialization and does not silently allocate a WebView', async () => {
    vi.useFakeTimers();
    mocks.usesNative.mockReturnValue(true);
    mocks.native.open.mockRejectedValueOnce(new Error('D2D unavailable'));
    const scope = effectScope();
    scope.run(() => useDesktopLyricsWindowBridge());
    mocks.showDesktopLyrics.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.showDesktopLyrics.value).toBe(false);
    expect(mocks.WebviewWindow).not.toHaveBeenCalled();
    expect(mocks.native.close).toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith('桌面歌词打开失败：D2D unavailable', 'error');
    scope.stop();
  });

  it('preserves native command errors in the visible failure notification', () => {
    expect(formatDesktopLyricsOpenError('Invalid lyrics state: invalid type: null'))
      .toBe('桌面歌词打开失败：Invalid lyrics state: invalid type: null');
    expect(formatDesktopLyricsOpenError(new Error('Command not found')))
      .toBe('桌面歌词打开失败：Command not found');
    expect(formatDesktopLyricsOpenError(undefined)).toBe('桌面歌词打开失败：未知错误');
  });
});
