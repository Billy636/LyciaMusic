import { getCurrentWindow } from '@tauri-apps/api/window';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { computed, nextTick, onBeforeUnmount, onMounted, watch } from 'vue';
import { useWindowMaterial } from './windowMaterial';
import { useThemeSettings } from './useThemeSettings';
import { windowApi } from '../services/tauri/windowApi';

export function useAppThemeSync() {
  const {
    activeWindowMaterial,
    applyWindowMaterial,
    rebuildWindowMaterialForCompositor,
    loadWindowMaterialCapabilities,
  } = useWindowMaterial();
  const { theme, isDarkTheme, setResolvedSystemTheme } = useThemeSettings();
  watch(() => theme.value.accentColor, (color) => {
    const root = document.documentElement.style;
    if (!root) return;
    root.setProperty('--app-accent', color ?? '#ec4141');
    if (!color || color.toLowerCase() === '#ec4141') root.removeProperty('--panel-surface-accent');
    else root.setProperty('--panel-surface-accent', 'var(--accent-ink)');
  }, { immediate: true });

  const appWindow = getCurrentWindow();
  const followsSystem = computed(() => theme.value.mode === 'system'
    || (theme.value.mode === 'custom' && theme.value.customFollowsSystem === true));

  const hasWindowMaterial = computed(() => activeWindowMaterial.value !== 'none');
  const isMicaWindowMaterial = computed(() => activeWindowMaterial.value === 'mica');
  let restoreSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let unlistenFocusChanged: UnlistenFn | null = null;
  let unlistenThemeChanged: UnlistenFn | null = null;
  let mediaQueryList: MediaQueryList | null = null;
  let syncGeneration = 0;
  let skipNextFocusRestore = false;
  let resolveInitialThemeSync: (() => void) | null = null;
  const initialThemeSync = new Promise<void>((resolve) => {
    resolveInitialThemeSync = resolve;
  });

  const markInitialThemeSynced = () => {
    resolveInitialThemeSync?.();
    resolveInitialThemeSync = null;
  };

  const handleMediaThemeChange = (e: MediaQueryListEvent) => {
    if (followsSystem.value) {
      setResolvedSystemTheme(e.matches ? 'dark' : 'light');
    }
  };

  const applyTheme = async () => {
    if (theme.value.mode === 'custom') document.documentElement.classList.add('custom-background-theme');
    else document.documentElement.classList.remove('custom-background-theme');
    if (followsSystem.value) {
      try {
        await appWindow.setTheme(null);
        setResolvedSystemTheme(await appWindow.theme());
      } catch (error) {
        setResolvedSystemTheme(null);
        console.warn('Failed to follow system theme:', error);
      }
    }

    if (isDarkTheme.value) {
      document.documentElement.classList.add('dark');
      if (!followsSystem.value) {
        try {
          await appWindow.setTheme('dark');
        } catch (error) {
          console.warn('Failed to set window theme:', error);
        }
      }
      return;
    }

    document.documentElement.classList.remove('dark');
    if (!followsSystem.value) {
      try {
        await appWindow.setTheme('light');
      } catch (error) {
        console.warn('Failed to set window theme:', error);
      }
    }
  };

  const syncWindowMaterial = async () => {
    await nextTick();
    await applyWindowMaterial(
      theme.value.windowMaterial,
      document.documentElement.classList.contains('dark'),
      theme.value.windowBlurTint,
    );
  };

  const syncThemeAndMaterial = async (refreshCapabilities = false) => {
    const gen = ++syncGeneration;
    try {
      if (refreshCapabilities) {
        await loadWindowMaterialCapabilities(true);
        if (gen !== syncGeneration) return;
      }
      await applyTheme();
      if (gen !== syncGeneration) return;
      await syncWindowMaterial();
    } finally {
      if (gen === syncGeneration) {
        markInitialThemeSynced();
      }
    }
  };

  const scheduleRestoreMaterialSync = () => {
    if (skipNextFocusRestore) {
      skipNextFocusRestore = false;
      return;
    }

    if (restoreSyncTimer) {
      clearTimeout(restoreSyncTimer);
      restoreSyncTimer = null;
    }

    void syncThemeAndMaterial(true);

    // DWM can finish restoring a blurred transparent window after the focus event.
    restoreSyncTimer = setTimeout(() => {
      restoreSyncTimer = null;
      void syncThemeAndMaterial();
    }, 120);
  };

  const rebuildMaterialComposition = async () => {
    const gen = ++syncGeneration;
    try {
      await applyTheme();
      if (gen !== syncGeneration) return;
      await nextTick();
      await rebuildWindowMaterialForCompositor(
        theme.value.windowMaterial,
        document.documentElement.classList.contains('dark'),
        theme.value.windowBlurTint,
      );
    } finally {
      if (gen === syncGeneration) {
        markInitialThemeSynced();
      }
    }
  };

  const scheduleStartupMaterialRebuild = () => {
    if (theme.value.windowMaterial === 'none') {
      return;
    }

    if (restoreSyncTimer) {
      clearTimeout(restoreSyncTimer);
      restoreSyncTimer = null;
    }

    restoreSyncTimer = setTimeout(() => {
      restoreSyncTimer = null;
      void rebuildMaterialComposition();
    }, 180);
  };

  const rebuildStartupMaterialBeforeShow = async () => {
    if (theme.value.windowMaterial === 'none') {
      return;
    }

    if (restoreSyncTimer) {
      clearTimeout(restoreSyncTimer);
      restoreSyncTimer = null;
    }

    await rebuildMaterialComposition();
    skipNextFocusRestore = true;
  };

  void loadWindowMaterialCapabilities();

  watch(
    [
      () => theme.value.mode,
      followsSystem,
      () => theme.value.windowMaterial,
      () => theme.value.windowBlurTint,
      () => theme.value.customBackground.foregroundStyle,
      () => isDarkTheme.value,
    ],
    () => {
      void syncThemeAndMaterial();
    },
    { immediate: true },
  );

  watch(
    () => theme.value.retainMaterialOnUnfocus
      && (
        activeWindowMaterial.value === 'acrylic'
        || activeWindowMaterial.value === 'mica'
        || activeWindowMaterial.value === 'blur'
      ),
    (enabled) => {
      void windowApi.setRetainMaterialOnUnfocus(enabled);
    },
    { immediate: true },
  );

  onMounted(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mediaQueryList = window.matchMedia('(prefers-color-scheme: dark)');
      if (typeof mediaQueryList.addEventListener === 'function') {
        mediaQueryList.addEventListener('change', handleMediaThemeChange);
      } else if (typeof (mediaQueryList as unknown as { addListener?: unknown }).addListener === 'function') {
        (mediaQueryList as unknown as { addListener: (cb: typeof handleMediaThemeChange) => void }).addListener(handleMediaThemeChange);
      }
    }

    void appWindow.onThemeChanged(({ payload }) => {
      setResolvedSystemTheme(payload);
    }).then((unlisten) => {
      unlistenThemeChanged = unlisten;
    });

    void appWindow.onFocusChanged(({ payload: focused }) => {
      if (focused) {
        scheduleRestoreMaterialSync();
      }
    }).then((unlisten) => {
      unlistenFocusChanged = unlisten;
    });
  });

  onBeforeUnmount(() => {
    if (mediaQueryList) {
      if (typeof mediaQueryList.removeEventListener === 'function') {
        mediaQueryList.removeEventListener('change', handleMediaThemeChange);
      } else if (typeof (mediaQueryList as unknown as { removeListener?: unknown }).removeListener === 'function') {
        (mediaQueryList as unknown as { removeListener: (cb: typeof handleMediaThemeChange) => void }).removeListener(handleMediaThemeChange);
      }
      mediaQueryList = null;
    }

    if (restoreSyncTimer) {
      clearTimeout(restoreSyncTimer);
      restoreSyncTimer = null;
    }

    if (unlistenFocusChanged) {
      unlistenFocusChanged();
      unlistenFocusChanged = null;
    }

    if (unlistenThemeChanged) {
      unlistenThemeChanged();
      unlistenThemeChanged = null;
    }
  });

  return {
    activeWindowMaterial,
    hasWindowMaterial,
    isMicaWindowMaterial,
    syncWindowMaterial,
    whenInitialThemeSynced: () => initialThemeSync,
    restoreMaterialAfterShow: scheduleStartupMaterialRebuild,
    rebuildStartupMaterialBeforeShow,
  };
}
