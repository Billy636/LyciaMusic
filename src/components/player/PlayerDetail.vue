<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Disc3 } from 'lucide-vue-next';
import { MAX_PLAYER_COVER_SCALE, useLyrics } from '../../composables/lyrics';
import { useSongDetailCache } from '../../composables/useSongDetailCache';
import { usePlaybackController } from '../../features/playback/usePlaybackController';
import { useSettings } from '../../features/settings/useSettings';
import { useSharedTransition } from '../../composables/useSharedTransition';
import { useToast } from '../../composables/toast';
import { windowApi } from '../../services/tauri/windowApi';
import type { ImmersiveHandoff } from '../../services/tauri/contracts';
import { playWindowsMotion } from './immersiveMotion';
import type { SongDetail } from '../../types';
import LyricsView from './LyricsView.vue';
import LyricsAppearancePanel from './LyricsAppearancePanel.vue';
import { readLyricsAppearanceDraft } from './useLyricsAppearanceDraft';
import PlayerDetailBackground from './PlayerDetailBackground.vue';
import PlayerDetailLeft from './PlayerDetailLeft.vue';
import ImmersiveTransitionOverlay from './ImmersiveTransitionOverlay.vue';
import SongArtistLinks from '../common/SongArtistLinks.vue';
import { resolvePlayerDetailEscapeAction } from './playerDetailKeyboard';
import { usePlayerBackgroundImage } from './usePlayerBackgroundImage';
import { ARTWORK_FADE_MS, useImmersiveArtwork } from './useImmersiveArtwork';
import { useCoverVisibilityMotion } from './useCoverVisibilityMotion';
import { hideMainWindowToTray } from '../../composables/renderingPower';
import { onMainWindowExit } from '../../composables/mainWindowExit';
import { isPlayerDetailFullscreen as isFullscreen } from '../../composables/playerDetailFullscreen';
import { useUiStore } from '../../shared/stores/ui';

const {
  showPlayerDetail,
  showPlaylist,
  currentSong,
  closePlayerDetail,
} = usePlaybackController();

const { settings } = useSettings();
const backgroundImage = usePlayerBackgroundImage();
const { src: customBackgroundSrc } = backgroundImage;

const { parsedLyrics, lyricsStatus, lyricsSettings, showLyricsPlayerSettingsPanel } = useLyrics();
const immersiveLayout = computed(() => lyricsSettings.playerPageStyle === 'immersive');
const coverVisible = computed(() => lyricsSettings.playerCoverVisible !== false);
const immersiveOpen = computed(() => immersiveLayout.value && showPlayerDetail.value);
const artwork = useImmersiveArtwork(immersiveOpen);
const lyricsAppearancePreview = ref(readLyricsAppearanceDraft(lyricsSettings));
const hasLyricsPresentation = computed(() => lyricsStatus.value === 'loading'
  || lyricsStatus.value === 'error'
  || (lyricsStatus.value === 'ready' && parsedLyrics.value.length > 0));
const { staggerPhase } = useSharedTransition();
const { loadSongDetail, clearSongDetailCache } = useSongDetailCache();
const { showToast } = useToast();

const TOP_CHROME_HIDE_DELAY = 2500;
const IMMERSIVE_CURSOR_HIDE_DELAY = 2500;

const isTopChromeVisible = ref(false);
let topChromeHideTimer: ReturnType<typeof setTimeout> | null = null;
const isImmersiveCursorHidden = ref(false);
let immersiveCursorHideTimer: ReturnType<typeof setTimeout> | null = null;
const currentSongDetail = ref<SongDetail | null>(null);

const { isPlayerCoverFocused: isCoverFocused } = storeToRefs(useUiStore());
const leavingFocusedCover = ref(false);
watch(coverVisible, (visible) => {
  // Keep a centered cover at its current crop until it has faded out.
  leavingFocusedCover.value = !visible && isCoverFocused.value;
  if (!visible) isCoverFocused.value = false;
}, { immediate: true });

const isFocusContentMounted = ref(!isCoverFocused.value);
const isFocusContentTransitioning = ref(false);
const canInteractWithFocusContent = computed(() => showPlayerDetail.value
  && !isCoverFocused.value && !isFocusContentTransitioning.value);

watch(isCoverFocused, (focused) => {
  isFocusContentTransitioning.value = true;
  if (!focused) isFocusContentMounted.value = true;
});

const handleFocusContentHidden = () => {
  if (!isCoverFocused.value) return;
  // Dispose the hidden lyric renderer only after its fade, so it does no background work.
  isFocusContentMounted.value = false;
  isFocusContentTransitioning.value = false;
};

const handleFocusContentShown = () => {
  if (!isCoverFocused.value) isFocusContentTransitioning.value = false;
};

// Opening a right-side tool should never leave it hidden behind the focused cover.
watch([showPlaylist, showLyricsPlayerSettingsPanel], (opened, previous) => {
  if (opened.some((visible, index) => visible && !previous[index])) isCoverFocused.value = false;
});

const appWindow = getCurrentWindow();

const wasMaximizedBeforeFullscreen = ref(false);
const isFullscreenTransitioning = ref(false);
const { contentFrame, switchingCover } = useCoverVisibilityMotion(
  coverVisible,
  () => showPlayerDetail.value && !isFullscreenTransitioning.value,
  () => {
    if (!hasLyricsPresentation.value) return 0.5;
    const alignment = lyricsSettings.playerWritingMode === 'vertical' ? 'center' : lyricsSettings.playerAlignment;
    const anchor = alignment === 'left' ? 0 : alignment === 'right' ? 1 : 0.5;
    return anchor + lyricsAppearancePreview.value.playerOffsetX / 100;
  },
);
const immersiveTransition = ref<InstanceType<typeof ImmersiveTransitionOverlay> | null>(null);
let unlistenResize: (() => void) | null = null;
let unlistenExit: (() => void) | undefined;
let pendingFullscreenTransitions = 0;
let fullscreenTransitionVersion = 0;
let fullscreenTransitionQueue = Promise.resolve();

const setDetailFullscreen = async (entering: boolean, animate = true) => {
  const operation = async (transition?: ImmersiveHandoff) => {
    if (entering && !showPlayerDetail.value) return;
    const state = await windowApi.setImmersiveFullscreen(
      entering, !entering && wasMaximizedBeforeFullscreen.value, transition,
    );
    isFullscreen.value = state.isFullscreen;
    wasMaximizedBeforeFullscreen.value = state.wasMaximizedBeforeFullscreen;
  };
  const enabled = animate && showPlayerDetail.value && !document.hidden && !isFocusContentTransitioning.value
    && !showPlaylist.value && !showLyricsPlayerSettingsPanel.value
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (enabled && navigator.userAgent.includes('Windows')) {
    await playWindowsMotion(entering, operation, value => { isFullscreen.value = value; });
  } else if (enabled && immersiveTransition.value) {
    await immersiveTransition.value.play(async () => { await operation(); });
  } else {
    await operation();
  }
};

const enqueueFullscreenTransition = (operation: () => Promise<void>) => {
  fullscreenTransitionVersion += 1;
  pendingFullscreenTransitions += 1;
  isFullscreenTransitioning.value = true;

  const result = fullscreenTransitionQueue.then(operation);
  fullscreenTransitionQueue = result.catch(() => undefined);

  return result.finally(() => {
    pendingFullscreenTransitions -= 1;
    isFullscreenTransitioning.value = pendingFullscreenTransitions > 0;
  });
};

const toggleFullscreen = async () => {
  if (isFullscreenTransitioning.value) return;
  try {
    await enqueueFullscreenTransition(async () => {
      const currentFullscreen = await appWindow.isFullscreen();
      await setDetailFullscreen(!currentFullscreen);
      showTopChrome();
      scheduleTopChromeHide();
    });
  } catch (error) {
    console.error('Failed to toggle fullscreen:', error);
    isFullscreen.value = await appWindow.isFullscreen().catch(() => false);
    showToast('沉浸模式切换失败，请重试', 'error');
  }
};

const exitImmersiveFullscreen = async (animate = true) => {
  if (!isFullscreenTransitioning.value && !isFullscreen.value && !wasMaximizedBeforeFullscreen.value) return;
  try {
    await enqueueFullscreenTransition(async () => {
      const currentFullscreen = await appWindow.isFullscreen();
      if (!currentFullscreen && !wasMaximizedBeforeFullscreen.value) {
        isFullscreen.value = false;
        return;
      }

      await setDetailFullscreen(false, animate);
    });
  } catch (error) {
    console.error('Failed to exit fullscreen:', error);
    isFullscreen.value = await appWindow.isFullscreen().catch(() => false);
    showToast('退出沉浸模式失败，请重试', 'error');
  }
};

const minimize = () => appWindow.minimize();
const toggleMaximize = async () => {
  if (isFullscreenTransitioning.value) return;
  const isMaximized = await appWindow.isMaximized();
  if (isMaximized) {
    await appWindow.unmaximize();
    return;
  }
  await appWindow.maximize();
};
const closeApp = async () => {
  if (settings.value.closeToTray) {
    await hideMainWindowToTray(appWindow);
  } else {
    await appWindow.close();
  }
};

const clearTopChromeHideTimer = () => {
  if (topChromeHideTimer) {
    clearTimeout(topChromeHideTimer);
    topChromeHideTimer = null;
  }
};

const scheduleTopChromeHide = () => {
  clearTopChromeHideTimer();
  topChromeHideTimer = setTimeout(() => {
    isTopChromeVisible.value = false;
    topChromeHideTimer = null;
  }, TOP_CHROME_HIDE_DELAY);
};

const showTopChrome = () => {
  clearTopChromeHideTimer();
  isTopChromeVisible.value = true;
};

const handleTopChromeLeave = () => {
  scheduleTopChromeHide();
};

const clearImmersiveCursorHideTimer = () => {
  if (immersiveCursorHideTimer) {
    clearTimeout(immersiveCursorHideTimer);
    immersiveCursorHideTimer = null;
  }
};

const scheduleImmersiveCursorHide = () => {
  clearImmersiveCursorHideTimer();
  if (!showPlayerDetail.value || !isFullscreen.value) {
    isImmersiveCursorHidden.value = false;
    return;
  }

  immersiveCursorHideTimer = setTimeout(() => {
    isImmersiveCursorHidden.value = true;
    immersiveCursorHideTimer = null;
  }, IMMERSIVE_CURSOR_HIDE_DELAY);
};

const handleGlobalMousemove = () => {
  if (!showPlayerDetail.value || !isFullscreen.value) return;

  isImmersiveCursorHidden.value = false;
  scheduleImmersiveCursorHide();
};

watch([showPlayerDetail, isFullscreen], ([visible, fullscreen]) => {
  clearImmersiveCursorHideTimer();
  isImmersiveCursorHidden.value = false;

  if (visible && fullscreen) {
    scheduleImmersiveCursorHide();
  }
});

watch(showPlayerDetail, async (visible) => {
  clearTopChromeHideTimer();

  if (visible) {
    isTopChromeVisible.value = true;
    scheduleTopChromeHide();
    return;
  }

  isTopChromeVisible.value = false;
  // Closing is not a layout change. Keep the preference and finish transient
  // content state so even a quick reopen cannot flash partially faded lyrics.
  isFocusContentTransitioning.value = false;
  isFocusContentMounted.value = !isCoverFocused.value;
  clearSongDetailCache();

  // Exit fullscreen if we collapse the player details page
  await exitImmersiveFullscreen();
});

// The lyrics and focused-cover layouts don't use file metadata.
const metadataPath = computed(() => showPlayerDetail.value && !hasLyricsPresentation.value
  && isFocusContentMounted.value ? currentSong.value?.path : undefined);
watch(metadataPath, async (path, _, onCleanup) => {
  currentSongDetail.value = null;
  if (!path) return;
  let stale = false;
  onCleanup(() => { stale = true; });
  const detail = await loadSongDetail(path).catch(() => null);
  if (!stale) currentSongDetail.value = detail;
}, { immediate: true });

const isTypingTarget = (target: EventTarget | null) => {
  const INTERACTIVE_SELECTOR = [
    'input',
    'textarea',
    'select',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[role="textbox"]',
    '[data-shortcut-capture="true"]',
  ].join(', ');
  return target instanceof HTMLElement && !!target.closest(INTERACTIVE_SELECTOR);
};

const isModalOrMenuOpen = () => {
  const elements = document.querySelectorAll('[class*="z-["]');
  for (const el of elements) {
    const style = window.getComputedStyle(el);
    if (style.pointerEvents === 'none' || style.display === 'none' || style.visibility === 'hidden') {
      continue;
    }
    const zIndex = parseInt(style.zIndex, 10);
    if (!isNaN(zIndex) && zIndex >= 9000) {
      return true;
    }
  }
  return false;
};

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (!showPlayerDetail.value) return;

  if (event.key === 'Escape') {
    // The drawers own Escape (including their teleported submenus). Do not
    // collapse the page or leave immersive mode underneath an open drawer.
    if (showLyricsPlayerSettingsPanel.value || showPlaylist.value) return;
    if (isTypingTarget(event.target)) return;
    if (isModalOrMenuOpen()) return;

    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;

    if (isCoverFocused.value) {
      isCoverFocused.value = false;
      return;
    }

    const action = resolvePlayerDetailEscapeAction(
      isFullscreen.value,
      isFullscreenTransitioning.value,
    );
    if (action === 'exit-immersive') {
      void exitImmersiveFullscreen();
      return;
    }

    closePlayerDetail();
  }
};

const handleGlobalMouseup = (event: MouseEvent) => {
  if (!showPlayerDetail.value) return;

  if (event.button === 3) {
    if (isModalOrMenuOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    closePlayerDetail();
  }
};

const handleGlobalMousedown = (event: MouseEvent) => {
  if (!showPlayerDetail.value) return;

  if (event.button === 3) {
    if (isModalOrMenuOpen()) return;
    event.preventDefault();
    event.stopPropagation();
  }
};

onMounted(async () => {
  isFullscreen.value = await appWindow.isFullscreen();

  // Listen to window resize to synchronize fullscreen state changes
  const unlisten = await appWindow.listen('tauri://resize', async () => {
    // The native operation owns the state during its intermediate restore and
    // resize events. Do not let a delayed query overwrite its final result.
    if (isFullscreenTransitioning.value) return;
    const version = fullscreenTransitionVersion;
    const fullscreen = await appWindow.isFullscreen();
    if (!isFullscreenTransitioning.value && version === fullscreenTransitionVersion) {
      isFullscreen.value = fullscreen;
    }
  });
  unlistenResize = unlisten;
  // Restore the regular window before the window-state plugin persists it.
  unlistenExit = await onMainWindowExit(() => settings.value.closeToTray, () => exitImmersiveFullscreen(false));

  window.addEventListener('keydown', handleGlobalKeydown, true);
  window.addEventListener('mousemove', handleGlobalMousemove, true);
  window.addEventListener('mouseup', handleGlobalMouseup, true);
  window.addEventListener('mousedown', handleGlobalMousedown, true);
});

onBeforeUnmount(() => {
  unlistenExit?.();
  clearTopChromeHideTimer();
  clearImmersiveCursorHideTimer();
  isImmersiveCursorHidden.value = false;
  if (unlistenResize) {
    unlistenResize();
  }
  window.removeEventListener('keydown', handleGlobalKeydown, true);
  window.removeEventListener('mousemove', handleGlobalMousemove, true);
  window.removeEventListener('mouseup', handleGlobalMouseup, true);
  window.removeEventListener('mousedown', handleGlobalMousedown, true);
});


const formatFileSize = (size: number | undefined) => {
  if (!size || size <= 0) {
    return '';
  }

  const units = ['B', 'KB', 'MB', 'GB'];
  let value = size;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  const precision = value >= 100 || unitIndex === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(precision)} ${units[unitIndex]}`;
};

const staggerStyle = (phase: number, translateDir: 'Y' | 'X' = 'Y', distance = 20) => {
  const visible = showPlayerDetail.value || staggerPhase.value >= phase;
  const translate = translateDir === 'Y' ? `translateY(${distance}px)` : `translateX(${distance}px)`;

  return {
    opacity: visible ? 1 : 0,
    transform: visible ? 'translate(0, 0)' : translate,
    transition: `opacity 400ms cubic-bezier(0.22,1,0.36,1) ${showPlayerDetail.value ? phase * 100 : 0}ms, transform 400ms cubic-bezier(0.22,1,0.36,1) ${showPlayerDetail.value ? phase * 100 : 0}ms`,
  };
};

const handleClose = () => {
  closePlayerDetail();
};

const immersiveInfo = computed(() => {
  const song = currentSong.value;
  if (!song || hasLyricsPresentation.value) return null;
  const detail = currentSongDetail.value;
  const album = song.album?.trim();
  const rate = detail?.sample_rate || song.sample_rate;
  const depth = detail?.bit_depth || song.bit_depth;
  const bitrate = detail?.bitrate || song.bitrate;
  return {
    album: album === (song.title || song.name).trim() ? '' : album,
    year: detail?.year || song.year,
    genre: detail?.genre || song.genre,
    format: detail?.format || song.format || detail?.container || song.container,
    specs: [
      depth && `${depth} bit`,
      rate && `${rate / 1000} kHz`,
      bitrate && `${Math.round(bitrate)} kbps`,
      formatFileSize(detail?.file_size || song.file_size),
    ].filter(Boolean),
  };
});

const metaInfo = computed(() => {
  if (!currentSong.value) return [];

  const song = currentSong.value;
  const detail = currentSongDetail.value;

  return [
    { label: '歌手', value: song.artist },
    { label: '专辑', value: song.album },
    {
      label: '音质',
      value: (detail?.bitrate || song.bitrate)
        ? `${detail?.sample_rate || song.sample_rate}Hz / ${detail?.bitrate || song.bitrate}kbps`
        : 'Standard',
    },
    (detail?.genre || song.genre) ? { label: '风格', value: detail?.genre || song.genre || '' } : null,
    (detail?.year || song.year) ? { label: '年份', value: detail?.year || song.year || '' } : null,
    detail?.file_size ? { label: '大小', value: formatFileSize(detail.file_size) } : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item?.value));
});
</script>

<template>
  <ImmersiveTransitionOverlay ref="immersiveTransition" :active="showPlayerDetail" :custom-background-src="customBackgroundSrc" />
  <div v-if="showPlayerDetail && isFullscreenTransitioning" class="fixed inset-0 z-[8000] touch-none"
    aria-hidden="true" @pointerdown.stop.prevent @pointerup.stop.prevent @click.stop.prevent
    @wheel.stop.prevent @contextmenu.prevent />
  <div
    :data-immersive-resize="isFullscreenTransitioning || switchingCover || undefined"
    :data-cover-switch="switchingCover || undefined"
    class="player-detail fixed inset-x-0 bottom-0 z-[50] flex h-[100vh] flex-col overflow-visible font-sans select-none text-white"
    :style="{
      '--artwork-fade': `${ARTWORK_FADE_MS}ms`,
      '--player-cover-scale': lyricsAppearancePreview.playerCoverScale,
      '--player-cover-max-scale': MAX_PLAYER_COVER_SCALE,
      '--player-cover-resize-duration': showLyricsPlayerSettingsPanel ? '0ms' : undefined,
    }"
    :class="[
      showPlayerDetail ? 'pointer-events-auto' : 'pointer-events-none',
      {
        'player-detail--immersive': immersiveLayout,
        'player-detail--fullscreen': isFullscreen,
        'player-detail--cover-hidden': !coverVisible,
      },
      isImmersiveCursorHidden ? 'immersive-cursor-hidden' : '',
    ]"
  >
    <LyricsAppearancePanel
      v-if="showPlayerDetail"
      :background-image="backgroundImage"
      @preview="lyricsAppearancePreview = $event"
    />
    <div class="relative flex h-[100vh] w-full flex-col pt-[calc(100vh-100%)]">
      <div class="absolute inset-0"
        :class="{ 'immersive-entry': immersiveOpen && artwork, 'immersive-preparing': immersiveOpen && !artwork }">
        <div
          data-immersive-background
          class="absolute inset-0 transition-all duration-600 ease-[cubic-bezier(0.22,1,0.36,1)]"
          :style="{
            opacity: showPlayerDetail ? 1 : 0,
            transform: immersiveLayout || showPlayerDetail ? 'translateY(0)' : 'translateY(100%)',
          }"
        >
          <PlayerDetailBackground
            :active="showPlayerDetail && (!immersiveLayout || !!artwork)"
            :custom-background-src="customBackgroundSrc"
            :artwork="artwork"
          />
          <div v-if="immersiveLayout" class="immersive-shade absolute inset-0 pointer-events-none"></div>
          <div class="absolute inset-0 z-[-1] bg-[#0a0a0a]"></div>
        </div>

        <!-- The collapsed cover belongs to the main footer, independently of this page's preference. -->
        <div class="cover-layer pointer-events-none absolute inset-0"
          :class="{ 'cover-layer--hidden': showPlayerDetail && !coverVisible }"
          :inert="showPlayerDetail && !coverVisible">
          <PlayerDetailLeft
            v-if="!showPlayerDetail || coverVisible || switchingCover"
            :immersive-artwork="immersiveLayout"
            :artwork="artwork"
            :isExpanded="showPlayerDetail"
            :isResizingWindow="isFullscreenTransitioning"
            :isCoverFocused="isCoverFocused || (switchingCover && leavingFocusedCover)"
            :isFocusTransitioning="isFocusContentTransitioning"
            @toggle-focus="isCoverFocused = !isCoverFocused"
          />
        </div>
      </div>

      <div
        class="relative z-[60] h-24"
        :style="staggerStyle(1, 'Y', -10)"
        @mouseenter="showTopChrome"
        @mousemove="showTopChrome"
        @mouseleave="handleTopChromeLeave"
      >
        <div
          class="absolute inset-x-0 top-0 h-24"
          :class="showPlayerDetail ? 'pointer-events-auto' : 'pointer-events-none'"
        ></div>

        <div
          class="relative flex h-14 items-center justify-between px-6 transition-all duration-500 ease-out"
          :class="[
            isTopChromeVisible ? 'translate-y-0 opacity-100' : '-translate-y-3 opacity-0',
            showPlayerDetail ? 'pointer-events-auto' : 'pointer-events-none',
          ]"
        >
          <div class="absolute inset-0" data-tauri-drag-region></div>

          <div class="relative z-10 flex w-1/4 items-center">
            <button
              v-if="!isFullscreen"
              title="收起详情页"
              class="rounded-lg p-2 text-white/50 transition hover:bg-white/10 hover:text-white"
              @click="handleClose"
            >
              <svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          <transition name="song-switch-text" mode="out-in">
            <div v-if="!immersiveLayout || isCoverFocused" data-immersive-title :key="currentSong?.path" class="pointer-events-none relative z-10 flex min-w-0 flex-1 items-baseline justify-center px-4 text-sm font-medium text-white/80 drop-shadow-md">
              <span class="min-w-0 truncate">{{ currentSong?.title || currentSong?.name }}</span>
              <template v-if="currentSong && (currentSong.artist || currentSong.artist_names?.length)">
                <span class="mx-1 shrink-0 opacity-60" aria-hidden="true">-</span>
                <SongArtistLinks :song="currentSong" :disabled="!isTopChromeVisible || !showPlayerDetail"
                  class="min-w-0 text-white/60" @navigate="closePlayerDetail" />
              </template>
            </div>
          </transition>

          <div class="relative z-10 flex w-1/4 items-center justify-end gap-2">
            <button
              data-immersive-control="fullscreen"
              :title="isFullscreenTransitioning ? '正在切换沉浸模式' : isFullscreen ? '退出沉浸模式' : '沉浸模式 (全屏)'"
              :aria-label="isFullscreen ? '退出沉浸模式' : '进入沉浸模式'"
              :disabled="isFullscreenTransitioning"
              class="rounded-lg p-2 text-white/50 transition hover:bg-white/10 hover:text-white"
              :class="isFullscreenTransitioning ? 'cursor-wait' : ''"
              @click="toggleFullscreen"
            >
              <svg v-if="isFullscreen" xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="10" y1="14" x2="3" y2="21" />
              </svg>
              <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            </button>
            <button data-immersive-control="minimize" class="rounded-lg p-2 text-white/50 transition hover:bg-white/10 hover:text-white" @click="minimize">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M5 12h14" />
              </svg>
            </button>
            <button v-if="!isFullscreen" class="rounded-lg p-2 text-white/50 transition hover:bg-white/10 hover:text-white" @click="toggleMaximize">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              </svg>
            </button>
            <button data-immersive-control="close" class="rounded-lg p-2 text-white/50 transition hover:bg-red-500 hover:text-white" @click="closeApp">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <!-- Let the left spacer pass pointer events through to the shared cover. -->
      <div class="detail-viewport pointer-events-none absolute left-0 top-0 z-50 flex h-full w-full flex-col">
        <div class="h-24 shrink-0" aria-hidden="true"></div>
        <div class="detail-columns pointer-events-none relative z-50 flex min-h-0 flex-1 pl-8 pr-0 pb-22">
          <div v-if="coverVisible" class="cover-spacer pointer-events-none h-full shrink-0"></div>

          <div
            class="detail-content flex h-full min-h-0 min-w-0 flex-1 flex-col justify-center pt-0 pb-0 pl-2 pr-8"
            :class="canInteractWithFocusContent ? 'pointer-events-auto' : 'pointer-events-none'"
            :inert="!canInteractWithFocusContent"
            :aria-hidden="!showPlayerDetail || isCoverFocused"
            :style="staggerStyle(2, 'X', 20)"
          >
            <Transition
              name="cover-focus-content"
              @after-leave="handleFocusContentHidden"
              @after-enter="handleFocusContentShown"
            >
              <div ref="contentFrame" v-show="!isCoverFocused" class="h-full min-h-0 w-full flex-1"
                :class="{ 'flex flex-col justify-center': immersiveLayout }">
                <header
                  v-if="immersiveLayout && currentSong && showPlayerDetail && isFocusContentMounted"
                  class="immersive-song-heading"
                  :class="{ 'immersive-song-heading--compact': hasLyricsPresentation }"
                  :style="{ textAlign: hasLyricsPresentation ? lyricsSettings.playerAlignment : undefined }"
                >
                  <div v-if="immersiveInfo && (immersiveInfo.album || immersiveInfo.year || immersiveInfo.genre)"
                    class="immersive-release" :title="currentSong.album">
                    <Disc3 aria-hidden="true" :stroke-width="1.65" />
                    <span v-if="immersiveInfo.album" class="truncate">{{ immersiveInfo.album }}</span>
                    <span v-if="immersiveInfo.year" class="truncate">{{ immersiveInfo.year }}</span>
                    <span v-if="immersiveInfo.genre" class="truncate" :title="immersiveInfo.genre">{{ immersiveInfo.genre }}</span>
                  </div>
                  <h2 :title="currentSong.title || currentSong.name">{{ currentSong.title || currentSong.name }}</h2>
                  <SongArtistLinks v-if="currentSong.artist || currentSong.artist_names?.length"
                    :song="currentSong" class="immersive-artists" @navigate="closePlayerDetail" />
                  <div v-if="immersiveInfo && (immersiveInfo.format || immersiveInfo.specs.length)"
                    class="immersive-audio" aria-label="音频信息">
                    <span v-if="immersiveInfo.format" class="immersive-format">{{ immersiveInfo.format }}</span>
                    <span v-for="spec in immersiveInfo.specs" :key="spec">{{ spec }}</span>
                  </div>
                </header>
                <transition v-if="isFocusContentMounted" name="fade-scale" mode="out-in"
                  :css="!immersiveLayout || hasLyricsPresentation">
                  <LyricsView
                    v-if="showPlayerDetail && hasLyricsPresentation"
                    :appearance-preview="lyricsAppearancePreview"
                    class="h-full"
                    :class="{ 'immersive-lyrics': immersiveLayout }"
                  />

                  <transition v-else-if="!immersiveLayout" name="song-switch-meta" mode="out-in">
                    <div
                      :key="currentSong?.path"
                      class="flex h-full flex-col items-center justify-center opacity-80"
                      style="text-shadow: 0 2px 10px rgba(0,0,0,0.4);"
                    >
                      <div
                        v-for="(info, index) in metaInfo"
                        :key="index"
                        class="mb-4 flex items-center text-xl font-medium tracking-wider sm:text-2xl"
                      >
                        <span class="mr-4 text-white/40">{{ info.label }}</span>
                        <span class="text-white drop-shadow-md">{{ info.value }}</span>
                      </div>
                    </div>
                  </transition>
                </transition>
              </div>
            </Transition>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.player-detail {
  --player-cover-focus-duration: 600ms;
  --player-cover-focus-easing: cubic-bezier(0.4, 0, 0.2, 1);
  /* Resolve the same geometry against the window and the animated text viewport. */
  --player-cover-x: calc(75px + 18cqw);
  /* Leave 16px at the maximum scale so every slider step works in tall windows. */
  --player-cover-base: min(clamp(220px, 45cqh, 580px),
    (var(--player-cover-x) - 16px) * 2 / var(--player-cover-max-scale));
  --player-cover-size: calc(var(--player-cover-base) * var(--player-cover-scale));
}

/* One entrance for the composed scene. The collapsed thumbnail still belongs
   to the footer, so it must stay visible outside this animation. */
.immersive-preparing { opacity: 0; }
.immersive-entry > [data-immersive-background],
.immersive-preparing > [data-immersive-background] { transition: none; }
.player-detail :deep(.artwork-switch-leave-active) { position: absolute; inset: 0; }
.player-detail :deep(.artwork-mist),
.player-detail :deep(.artwork-mist > div) { transition-duration: 0ms; }
@media (prefers-reduced-motion: no-preference) {
  .immersive-entry { animation: immersive-reveal var(--artwork-fade) ease-out; }
  @keyframes immersive-reveal { from { opacity: 0; } to { opacity: 1; } }
  .player-detail :deep(.artwork-switch-enter-from),
  .player-detail :deep(.artwork-switch-leave-to) { opacity: 0; }
  .player-detail :deep(.artwork-switch-enter-active),
  .player-detail :deep(.artwork-switch-leave-active) { transition: opacity var(--artwork-fade) ease-in-out; }
  .player-detail :deep(.artwork-mist:not(.artwork-mist--initial)),
  .player-detail :deep(.artwork-mist:not(.artwork-mist--initial) > div) {
    transition-duration: var(--artwork-fade);
    transition-timing-function: ease-in-out;
  }
}

.cover-layer { transform-origin: var(--player-cover-x) 45%; }
.cover-layer--hidden {
  opacity: 0;
  transform: translateX(-3%) scale(.9);
}
.player-detail--immersive .cover-layer--hidden { transform: translateX(-4%); }
/* The layer remains at the cover's departure point until the next toggle.
   Opening and closing the page still use the footer's own thumbnail flight. */
@media (prefers-reduced-motion: no-preference) {
  [data-cover-switch] .cover-layer {
    transition: transform 480ms cubic-bezier(.2,.78,.18,1) 50ms, opacity 310ms ease-out 105ms;
  }
  [data-cover-switch] .cover-layer--hidden {
    transition: transform 360ms cubic-bezier(.38,0,.22,1), opacity 240ms cubic-bezier(.32,0,.24,1);
  }
  [data-cover-switch] .immersive-shade { transition: background-color 400ms ease; }
  [data-cover-switch] .immersive-shade::before { transition: opacity 400ms ease; }
}
.immersive-shade::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(108deg, transparent 26%, rgb(10 12 23 / 18%) 42%,
    rgb(9 12 25 / 42%) 60%, rgb(6 8 19 / 72%) 100%);
}
/* Only the text column reflows in the moving viewport. The cover, background
   and controls remain independent composited layers. */
.detail-viewport { container: detail-viewport / size; }
.cover-spacer {
  /* Keep a gutter beyond the large cover even in a tall, narrow window. */
  width: max(40%, var(--player-cover-x) + var(--player-cover-size) / 2 - 1rem);
}
.player-detail--immersive .detail-columns { padding-left: 0; }
.player-detail--immersive .cover-spacer { width: calc(53% * var(--player-cover-scale)); }
.player-detail--immersive .detail-content { padding: 0 clamp(20px, 3cqw, 96px) 0 0; }
.player-detail--cover-hidden .detail-columns { padding-inline: 0; }
.player-detail--cover-hidden .detail-content { padding-inline: clamp(20px, 5cqw, 96px); }
.player-detail--cover-hidden .immersive-shade { background-color: rgb(9 12 25 / 38%); }
.player-detail--cover-hidden .immersive-shade::before { opacity: 0; }
.player-detail--cover-hidden .immersive-song-heading:not(.immersive-song-heading--compact) { text-align: center; }
.player-detail--cover-hidden .immersive-release,
.player-detail--cover-hidden .immersive-audio { justify-content: center; }
.player-detail--cover-hidden .immersive-audio {
  background-image: linear-gradient(to right, transparent, rgb(255 255 255 / 24%), transparent);
}
.immersive-song-heading {
  flex: none;
  margin-inline: clamp(18px, 3cqw, 80px);
  line-height: 1.45;
  text-shadow: 0 2px 8px rgb(0 0 0 / 20%);
}
.immersive-song-heading h2 {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
  word-break: keep-all;
  text-wrap: balance;
  font-size: clamp(25px, min(2.75cqw, 5.5cqh), 62px);
  line-height: 1.26;
  font-weight: 650;
  letter-spacing: -0.018em;
}
.immersive-artists {
  margin-top: .65em;
  color: rgb(255 255 255 / 80%);
  font-size: clamp(16px, 1.45cqw, 30px);
  font-weight: 500;
}
.immersive-lyrics {
  flex: 1;
  font-weight: 550;
}
.immersive-release,
.immersive-audio {
  display: flex;
  align-items: center;
  gap: .7em;
  font-size: clamp(13px, 1.04cqw, 21px);
  font-weight: 500;
  color: rgb(255 255 255 / 68%);
}
.immersive-release { margin-bottom: 1.35em; }
.immersive-release svg { width: 1.35em; height: 1.35em; flex: none; }
.immersive-release span + span::before,
.immersive-audio span:not(.immersive-format) + span::before {
  content: '·';
  margin-right: .7em;
  opacity: .65;
}
.immersive-audio {
  flex-wrap: wrap;
  margin-top: clamp(22px, 4cqh, 56px);
  padding-top: clamp(14px, 2.4cqh, 36px);
  background: linear-gradient(to right, rgb(255 255 255 / 24%), transparent) top left / 100% 1px no-repeat;
  font-variant-numeric: tabular-nums;
}
.immersive-format {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid rgb(255 255 255 / 42%);
  border-radius: .36em;
  padding: .15em .55em;
  line-height: 1.3;
  font-size: .82em;
  font-weight: 650;
  letter-spacing: .06em;
  text-transform: uppercase;
  color: rgb(255 255 255 / 88%);
}
.immersive-song-heading--compact {
  margin-bottom: clamp(6px, 1.5cqh, 25px);
  padding-bottom: clamp(12px, 2.4cqh, 36px);
  background: linear-gradient(to right, rgb(255 255 255 / 18%), transparent) bottom / 100% 1px no-repeat;
}
.immersive-song-heading--compact h2 {
  -webkit-line-clamp: 2;
  font-size: clamp(18px, min(1.85cqw, 3.5cqh), 36px);
  letter-spacing: -.01em;
}
.immersive-song-heading--compact .immersive-artists {
  margin-top: .35em;
  font-size: clamp(14px, 1.22cqw, 24px);
  color: rgb(255 255 255 / 76%);
}
.player-detail--immersive.player-detail--fullscreen .detail-columns { padding-top: clamp(0px, 3cqh, 48px); }

.cover-focus-content-enter-active {
  transition: opacity 450ms ease-out 150ms;
}

.cover-focus-content-leave-active {
  transition: opacity 450ms cubic-bezier(0.4, 0, 0.2, 1);
}

.cover-focus-content-enter-from,
.cover-focus-content-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .cover-focus-content-enter-active,
  .cover-focus-content-leave-active,
  .player-detail :deep(.reflection-reveal-enter-active) {
    transition: none;
  }
}

.fade-scale-enter-active,
.fade-scale-leave-active {
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.fade-scale-enter-from,
.fade-scale-leave-to {
  opacity: 0;
  transform: scale(0.97) translateY(10px);
}

/* 切歌时标题/歌手文字过渡 (PR #80 by @sherkent) */
.song-switch-text-enter-active,
.song-switch-text-leave-active {
  transition:
    opacity 300ms cubic-bezier(0.4, 0, 0.2, 1),
    transform 300ms cubic-bezier(0.4, 0, 0.2, 1);
}

.song-switch-text-enter-from {
  opacity: 0;
  transform: translateY(8px);
}

.song-switch-text-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

/* 切歌时歌曲元信息面板过渡 */
.song-switch-meta-enter-active,
.song-switch-meta-leave-active {
  transition:
    opacity 360ms cubic-bezier(0.4, 0, 0.2, 1),
    transform 360ms cubic-bezier(0.4, 0, 0.2, 1);
}

.song-switch-meta-enter-from {
  opacity: 0;
  transform: translateY(16px) scale(0.98);
}

.song-switch-meta-leave-to {
  opacity: 0;
  transform: translateY(-12px) scale(0.98);
}

.text-shadow-sm {
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
}

.immersive-cursor-hidden,
.immersive-cursor-hidden :deep(*) {
  cursor: none !important;
}
</style>
