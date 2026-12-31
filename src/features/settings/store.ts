import { normalizeSongCard } from '../songNotification/settings';
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import {
  TASKBAR_PLAYER_DEFAULT_BACKGROUND_OPACITY,
  TASKBAR_BACKGROUND_HIDE_DELAY,
  normalizeTaskbarHideDelay,
  TASKBAR_PLAYER_MAX_WIDTH,
  normalizeTaskbarWidth,
  normalizeTaskbarTextColor,
  normalizeTaskbarBackgroundMode,
  normalizeTaskbarBackgroundColor,
  normalizeTaskbarFrameShape,
  coerceCoverShapeForFrame,
  TASKBAR_PLAYER_DEFAULT_BACKGROUND_COLOR,
  normalizeTaskbarContentMode,
  normalizeTaskbarLyricEffect,
  normalizeTaskbarLyricHighlightColor,
  normalizeTaskbarCoverShape,
  normalizeTaskbarFreePosition,
  normalizeTaskbarLeftOffset,
} from '../taskbarPlayer/shared';

import type {
  AppSettings,
  AudioSettings,
  DesktopLyricsSettings,
  EqualizerPreset,
  ImportedLyricsFont,
  LyricsSettings,
  SidebarSettings,
  ThemeSettings,
} from '../../types';
import {
  createDefaultDesktopLyricsSettings,
  createDefaultLyricsSettings,
  mergeDesktopLyricsSettings,
  mergeLyricsSettings,
  normalizeImportedLyricsFonts,
} from '../../composables/lyrics/constants';
import {
  createDefaultShortcutSettings,
  mergeShortcutSettings,
  type ShortcutSettingsPatch,
} from './shortcuts';
import { playerStorage } from '../../services/storage/playerStorage';
import { normalizeFooterSettings } from './footer';
import { normalizePlayerBackgroundSettings } from './playerBackground';
import { getSidebarHomepageId, normalizeSidebarNavigationOrder } from './sidebarNavigation';

const createUserPresetId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? `user_${crypto.randomUUID()}`
    : `user_${Date.now()}_${Math.random().toString(36).slice(2)}`;

export type ThemeSettingsPatch = Partial<Omit<ThemeSettings, 'customBackground'>> & {
  customBackground?: Partial<ThemeSettings['customBackground']>;
};

export type SidebarSettingsPatch = Partial<SidebarSettings>;

export type LyricsSettingsPatch = Partial<LyricsSettings>;
export type DesktopLyricsSettingsPatch = Partial<DesktopLyricsSettings>;
type LegacyVolumeBalanceSettingsPatch = Partial<AudioSettings['volumeBalance']> & {
  targetLufs?: number;
};
export type AudioSettingsPatch = Partial<Omit<AudioSettings, 'volumeBalance'>> & {
  volumeBalance?: LegacyVolumeBalanceSettingsPatch | boolean;
};
export type ImportedLyricsFontsPatch = ImportedLyricsFont[];

export interface AppSettingsPatch
  extends Partial<Omit<AppSettings, 'theme' | 'sidebar' | 'shortcuts' | 'lyrics' | 'desktopLyrics' | 'audio' | 'customLyricsFonts'>> {
  theme?: ThemeSettingsPatch;
  sidebar?: SidebarSettingsPatch;
  shortcuts?: ShortcutSettingsPatch;
  lyrics?: LyricsSettingsPatch;
  desktopLyrics?: DesktopLyricsSettingsPatch;
  audio?: AudioSettingsPatch;
  customLyricsFonts?: ImportedLyricsFontsPatch;
}

export interface DeprecatedAppSettingsPatch extends AppSettingsPatch {
  minimizeToTray?: boolean;
  showMiniPlayerIcon?: boolean;
}

export const normalizeForegroundStyle = (
  foregroundStyle: string | null | undefined,
): ThemeSettings['customBackground']['foregroundStyle'] => (foregroundStyle === 'dark' ? 'dark' : 'light');

export const normalizeThemeMode = (
  mode: unknown,
  fallback: ThemeSettings['mode'] = 'system',
): ThemeSettings['mode'] => (
  mode === 'system' || mode === 'light' || mode === 'dark' || mode === 'custom'
    ? mode
    : fallback
);

export const defaultThemeSettings: ThemeSettings = {
  mode: 'system',
  solidColor: '#dce9e5',
  accentColor: '#ec4141',
  solidTheme: false,
  dynamicBgType: 'none',
  ...normalizePlayerBackgroundSettings({}),
  windowMaterial: 'none',
  retainMaterialOnUnfocus: false,
  flowColorBoost: 25,
  flowDepth: 30,
  flowSpeed: 52,
  flowTexture: 34,
  windowBlurTint: 50,
  windowTransparentOpacity: 50,
  customBgPath: '',
  opacity: 0.8,
  blur: 20,
  customBackground: {
    imagePath: '',
    mediaType: 'image',
    blur: 20,
    opacity: 1,
    maskColor: '#000000',
    maskAlpha: 0.4,
    scale: 1,
    foregroundStyle: 'light',
    translateX: 0,
    translateY: 0,
  },
};

export const defaultSidebarSettings: SidebarSettings = {
  navigationOrder: normalizeSidebarNavigationOrder(undefined),
  homepageId: 'localMusic',
  showLocalMusic: true,
  showPlaylistLibrary: true,
  showArtists: true,
  showAlbums: true,
  showGenres: true,
  showFavorites: true,
  showRecent: true,
  showFolders: true,
  showStatistics: true,
  showPlaylists: false,
};

export const defaultAudioSettings: AudioSettings = {
  outputMode: 'shared',
  playbackFadeEnabled: true,
  crossfadeEnabled: false,
  crossfadeSeconds: 5,
  trackIntervalSeconds: 0,
  volumeBalance: {
    enabled: false,
    gainOffsetDb: 0,
    preventClipping: true,
  },
  equalizer: {
    enabled: false,
    preamp: 0.0,
    gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  showEqualizerInFooter: true,
};

export const defaultAppSettings: AppSettings = {
  closeToTray: true,
  showDesktopLyrics: false,
  showSongNotification: false,
  songCard: normalizeSongCard(),
  showQualityBadges: true,
  showSongComments: true,
  doubleClickCurrentSongToPause: false,
  enableScrollToTopButton: true,
  libraryMinDurationSeconds: 0,
  folderIncludeSubfolders: false,
  preferFolderCover: false,
  artistImageFolder: '',
  // Deprecated compat field. Main folder-source behavior no longer depends on it.
  linkFoldersToLibrary: false,
  lyricsSyncOffset: 0,
  organizeRoot: 'D:\\Music',
  enableAutoOrganize: true,
  organizeRule: '{Artist}/{Album}/{Title}',
  audio: defaultAudioSettings,
  customLyricsFonts: [],
  lyrics: createDefaultLyricsSettings(),
  desktopLyrics: createDefaultDesktopLyricsSettings(),
  theme: defaultThemeSettings,
  sidebar: defaultSidebarSettings,
  shortcuts: createDefaultShortcutSettings(),
  showTaskbarPlayer: false,
  showTaskbarPlayerIcon: true,
  taskbarBackgroundOpacity: TASKBAR_PLAYER_DEFAULT_BACKGROUND_OPACITY,
  taskbarAutoHideBackground: false,
  taskbarBackgroundHideDelaySecs: TASKBAR_BACKGROUND_HIDE_DELAY.default,
  taskbarBackgroundMode: 'live' as const,
  taskbarBackgroundColor: TASKBAR_PLAYER_DEFAULT_BACKGROUND_COLOR,
  taskbarFrameShape: 'rounded' as const,
  taskbarAlwaysOnTop: true,
  taskbarWindowWidth: 280,
  taskbarTextColor: '#ffffff',
  taskbarPlayerCanDrag: false,
  // 沿用旧设置键记录是否停靠在任务栏，不限制拖动。
  taskbarPositionLocked: true,
  taskbarFreePosition: null,
  taskbarContentMode: 'adaptive',
  taskbarLyricEffect: 'karaoke',
  taskbarLyricHighlightColor: null,
  taskbarTranslationKaraoke: true,
  taskbarCoverShape: 'rounded' as const,
  taskbarCoverRotate: false,
  taskbarLeftOffset: null,
  gpuAcceleration: true,
  writeArtistAvatarToTags: false,
  autoScanLibraryOnStartup: false,
  autoCheckUpdatesOnStartup: true,
};

export const createDefaultThemeSettings = (): ThemeSettings => ({
  ...defaultThemeSettings,
  ...normalizePlayerBackgroundSettings(defaultThemeSettings),
  customBackground: {
    ...defaultThemeSettings.customBackground,
  },
});

export const createDefaultSidebarSettings = (): SidebarSettings => ({
  ...defaultSidebarSettings,
  navigationOrder: normalizeSidebarNavigationOrder(defaultSidebarSettings.navigationOrder),
});

export const createDefaultAudioSettings = (): AudioSettings => ({
  ...defaultAudioSettings,
  volumeBalance: {
    ...defaultAudioSettings.volumeBalance,
  },
  equalizer: {
    ...defaultAudioSettings.equalizer,
    gains: [...defaultAudioSettings.equalizer.gains],
  },
});

export const normalizeLibraryMinDurationSeconds = (
  value: number | null | undefined,
): number => {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return 0;
  }

  return Math.round(numericValue);
};

export const createDefaultAppSettings = (): AppSettings => ({
  ...defaultAppSettings,
  songCard: normalizeSongCard(),
  customLyricsFonts: [],
  lyrics: createDefaultLyricsSettings(),
  desktopLyrics: createDefaultDesktopLyricsSettings(),
  audio: createDefaultAudioSettings(),
  theme: createDefaultThemeSettings(),
  sidebar: createDefaultSidebarSettings(),
  shortcuts: createDefaultShortcutSettings(),
});

export const mergeThemeSettings = (
  base: ThemeSettings,
  patch: ThemeSettingsPatch,
): ThemeSettings => {
  const mergedCustomBackground = {
    ...base.customBackground,
    ...(patch.customBackground ?? {}),
  };

  const mediaType = mergedCustomBackground.mediaType === 'video' ? 'video' : 'image';
  const transparentOpacity = patch.windowTransparentOpacity ?? base.windowTransparentOpacity;

  return {
    ...base,
    ...patch,
    ...normalizePlayerBackgroundSettings({ ...base, ...patch, customBackground: mergedCustomBackground }),
    mode: normalizeThemeMode(patch.mode, base.mode),
    accentColor: /^#[0-9a-f]{6}$/i.test(patch.accentColor ?? '') ? patch.accentColor : base.accentColor,
    solidColor: /^#[0-9a-f]{6}$/i.test(patch.solidColor ?? '') ? patch.solidColor : base.solidColor,
    windowTransparentOpacity: Number.isFinite(transparentOpacity)
      ? Math.min(100, Math.max(0, Math.round(transparentOpacity)))
      : defaultThemeSettings.windowTransparentOpacity,
    customBackground: {
      ...mergedCustomBackground,
      mediaType,
      foregroundStyle: normalizeForegroundStyle(mergedCustomBackground.foregroundStyle),
    },
  };
};

export const mergeSidebarSettings = (
  base: SidebarSettings,
  patch: SidebarSettingsPatch,
): SidebarSettings => {
  const merged = {
    ...base,
    ...patch,
    navigationOrder: normalizeSidebarNavigationOrder(patch.navigationOrder ?? base.navigationOrder),
  };
  return { ...merged, homepageId: getSidebarHomepageId(merged) };
};

export const mergeAudioSettings = (
  base: AudioSettings,
  patch: AudioSettingsPatch,
): AudioSettings => {
  const volumeBalancePatch = patch.volumeBalance;
  let enabled = base.volumeBalance?.enabled ?? false;
  let gainOffsetDb = base.volumeBalance?.gainOffsetDb ?? 0;
  let preventClipping = base.volumeBalance?.preventClipping ?? true;

  if (typeof volumeBalancePatch === 'boolean') {
    enabled = volumeBalancePatch;
  } else if (volumeBalancePatch && typeof volumeBalancePatch === 'object') {
    enabled = volumeBalancePatch.enabled ?? enabled;
    gainOffsetDb = volumeBalancePatch.gainOffsetDb
      ?? (volumeBalancePatch.targetLufs !== undefined ? volumeBalancePatch.targetLufs - (-18) : gainOffsetDb);
    preventClipping = volumeBalancePatch.preventClipping ?? preventClipping;
  }

  const equalizerPatch = patch.equalizer;
  let eqEnabled = base.equalizer?.enabled ?? false;
  let eqPreamp = base.equalizer?.preamp ?? 0.0;
  let eqGains = base.equalizer?.gains ?? [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let eqCurrentPresetId = base.equalizer?.currentPresetId ?? null;

  if (equalizerPatch && typeof equalizerPatch === 'object') {
    eqEnabled = equalizerPatch.enabled ?? eqEnabled;
    eqPreamp = equalizerPatch.preamp ?? eqPreamp;
    eqGains = equalizerPatch.gains ? [...equalizerPatch.gains] : eqGains;
    if ('currentPresetId' in equalizerPatch) {
      eqCurrentPresetId = equalizerPatch.currentPresetId ?? null;
    }
  }

  const nextOutputMode =
    patch.outputMode === 'wasapiExclusive' || patch.outputMode === 'shared'
      ? patch.outputMode
      : base.outputMode ?? 'shared';

  return {
    ...base,
    outputMode: nextOutputMode,
    trackIntervalSeconds: typeof patch.trackIntervalSeconds === 'number' && Number.isFinite(patch.trackIntervalSeconds)
      ? Math.min(15, Math.max(0, Math.round(patch.trackIntervalSeconds)))
      : base.trackIntervalSeconds ?? 0,
    playbackFadeEnabled: typeof patch.playbackFadeEnabled === 'boolean'
      ? patch.playbackFadeEnabled : base.playbackFadeEnabled ?? true,
    crossfadeEnabled: typeof patch.crossfadeEnabled === 'boolean'
      ? patch.crossfadeEnabled : base.crossfadeEnabled ?? false,
    crossfadeSeconds: typeof patch.crossfadeSeconds === 'number' && Number.isFinite(patch.crossfadeSeconds)
      ? Math.min(12, Math.max(1, Math.round(patch.crossfadeSeconds)))
      : base.crossfadeSeconds ?? 5,
    volumeBalance: {
      enabled,
      gainOffsetDb,
      preventClipping,
    },
    equalizer: {
      enabled: eqEnabled,
      preamp: eqPreamp,
      gains: eqGains,
      currentPresetId: eqCurrentPresetId,
    },
    showEqualizerInFooter: patch.showEqualizerInFooter ?? base.showEqualizerInFooter ?? true,
  };
};

export const mergeAppSettings = (
  base: AppSettings,
  patch: DeprecatedAppSettingsPatch,
  mode: 'restore' | 'patch' = 'restore',
): AppSettings => {
  // Imported settings need full normalization. Live patches can share untouched branches.
  const unchanged = (key: keyof AppSettingsPatch) => mode === 'patch' && patch[key] === undefined;
  const {
    minimizeToTray: _deprecated,
    showMiniPlayerIcon: _removedIcon,
    libraryMinDurationSeconds,
    ...rest
  } = patch;

  const mergedFrameShape = normalizeTaskbarFrameShape(patch.taskbarFrameShape ?? base.taskbarFrameShape);
  const mergedCoverShape = coerceCoverShapeForFrame(
    normalizeTaskbarCoverShape(patch.taskbarCoverShape ?? base.taskbarCoverShape),
    mergedFrameShape,
  );

  return {
    // Ignore removed legacy fields that may still exist in persisted settings.
    ...base,
    ...rest,
    doubleClickCurrentSongToPause: typeof patch.doubleClickCurrentSongToPause === 'boolean'
      ? patch.doubleClickCurrentSongToPause : base.doubleClickCurrentSongToPause,
    songCard: unchanged('songCard') ? base.songCard : normalizeSongCard(patch.songCard ?? base.songCard),
    showSongNotification: typeof (patch.showSongNotification ?? base.showSongNotification) === 'boolean'
      ? (patch.showSongNotification ?? base.showSongNotification) : false,
    ...(!unchanged('footer') && (patch.footer || base.footer) ? { footer: normalizeFooterSettings(patch.footer ?? base.footer) } : {}),
    libraryMinDurationSeconds: normalizeLibraryMinDurationSeconds(
      libraryMinDurationSeconds ?? base.libraryMinDurationSeconds,
    ),
    folderIncludeSubfolders: typeof patch.folderIncludeSubfolders === 'boolean'
      ? patch.folderIncludeSubfolders : base.folderIncludeSubfolders,
    preferFolderCover: typeof patch.preferFolderCover === 'boolean'
      ? patch.preferFolderCover : base.preferFolderCover ?? false,
    artistImageFolder: typeof (patch.artistImageFolder ?? base.artistImageFolder) === 'string'
      ? (patch.artistImageFolder ?? base.artistImageFolder ?? '').trim() : '',
    lyrics: unchanged('lyrics') ? base.lyrics : mergeLyricsSettings(base.lyrics, patch.lyrics ?? {}),
    desktopLyrics: unchanged('desktopLyrics') ? base.desktopLyrics : mergeDesktopLyricsSettings(base.desktopLyrics, patch.desktopLyrics ?? {}),
    audio: unchanged('audio') ? base.audio : mergeAudioSettings(base.audio ?? createDefaultAudioSettings(), patch.audio ?? {}),
    taskbarBackgroundOpacity: typeof (patch.taskbarBackgroundOpacity ?? base.taskbarBackgroundOpacity) === 'number'
      && Number.isFinite(patch.taskbarBackgroundOpacity ?? base.taskbarBackgroundOpacity)
      ? Math.min(100, Math.max(0, Math.round(patch.taskbarBackgroundOpacity ?? base.taskbarBackgroundOpacity))) : TASKBAR_PLAYER_DEFAULT_BACKGROUND_OPACITY,
    taskbarAutoHideBackground: (patch.taskbarAutoHideBackground ?? base.taskbarAutoHideBackground) === true,
    taskbarBackgroundHideDelaySecs: normalizeTaskbarHideDelay(
      patch.taskbarBackgroundHideDelaySecs ?? base.taskbarBackgroundHideDelaySecs,
    ),
    taskbarBackgroundMode: normalizeTaskbarBackgroundMode(
      patch.taskbarBackgroundMode ?? base.taskbarBackgroundMode,
    ),
    taskbarBackgroundColor: normalizeTaskbarBackgroundColor(
      patch.taskbarBackgroundColor ?? base.taskbarBackgroundColor,
    ),
    taskbarFrameShape: mergedFrameShape,
    taskbarAlwaysOnTop: typeof (patch.taskbarAlwaysOnTop ?? base.taskbarAlwaysOnTop) === 'boolean'
      ? (patch.taskbarAlwaysOnTop ?? base.taskbarAlwaysOnTop) : true,
    taskbarWindowWidth: normalizeTaskbarWidth(patch.taskbarWindowWidth ?? base.taskbarWindowWidth, TASKBAR_PLAYER_MAX_WIDTH),
    taskbarTextColor: normalizeTaskbarTextColor(patch.taskbarTextColor ?? base.taskbarTextColor),
    taskbarPlayerCanDrag: typeof (patch.taskbarPlayerCanDrag ?? base.taskbarPlayerCanDrag) === 'boolean'
      ? (patch.taskbarPlayerCanDrag ?? base.taskbarPlayerCanDrag) : false,
    // Keep the historical key to restore the last drop mode across upgrades.
    taskbarPositionLocked: typeof (patch.taskbarPositionLocked ?? base.taskbarPositionLocked) === 'boolean'
      ? (patch.taskbarPositionLocked ?? base.taskbarPositionLocked) : true,
    taskbarFreePosition: unchanged('taskbarFreePosition') ? base.taskbarFreePosition : normalizeTaskbarFreePosition(
      patch.taskbarFreePosition === undefined ? base.taskbarFreePosition : patch.taskbarFreePosition,
    ),
    taskbarContentMode: normalizeTaskbarContentMode(patch.taskbarContentMode ?? base.taskbarContentMode),
    taskbarLyricEffect: normalizeTaskbarLyricEffect(patch.taskbarLyricEffect ?? base.taskbarLyricEffect),
    taskbarLyricHighlightColor: normalizeTaskbarLyricHighlightColor(
      patch.taskbarLyricHighlightColor === undefined ? base.taskbarLyricHighlightColor : patch.taskbarLyricHighlightColor,
    ),
    taskbarTranslationKaraoke: typeof (patch.taskbarTranslationKaraoke ?? base.taskbarTranslationKaraoke) === 'boolean'
      ? (patch.taskbarTranslationKaraoke ?? base.taskbarTranslationKaraoke) : true,
    taskbarCoverShape: mergedCoverShape,
    taskbarCoverRotate: typeof (patch.taskbarCoverRotate ?? base.taskbarCoverRotate) === 'boolean'
      ? (patch.taskbarCoverRotate ?? base.taskbarCoverRotate) : false,
    taskbarLeftOffset: (patch.taskbarLeftOffset ?? base.taskbarLeftOffset) == null
      ? null : normalizeTaskbarLeftOffset(patch.taskbarLeftOffset ?? base.taskbarLeftOffset),
    customLyricsFonts: unchanged('customLyricsFonts') ? base.customLyricsFonts : normalizeImportedLyricsFonts(patch.customLyricsFonts ?? base.customLyricsFonts),
    theme: unchanged('theme') ? base.theme : mergeThemeSettings(base.theme, patch.theme ?? {}),
    sidebar: unchanged('sidebar') ? base.sidebar : mergeSidebarSettings(base.sidebar, patch.sidebar ?? {}),
    shortcuts: unchanged('shortcuts') ? base.shortcuts : mergeShortcutSettings(base.shortcuts, patch.shortcuts ?? {}),
  };
};

export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<AppSettings>(createDefaultAppSettings());
  const audioDelay = computed(() => settings.value.lyricsSyncOffset);
  const theme = computed<ThemeSettings>({
    get: () => settings.value.theme,
    set: nextTheme => {
      settings.value = {
        ...settings.value,
        theme: mergeThemeSettings(createDefaultThemeSettings(), nextTheme),
      };
    },
  });
  const sidebar = computed<SidebarSettings>({
    get: () => settings.value.sidebar,
    set: nextSidebar => {
      settings.value = {
        ...settings.value,
        sidebar: mergeSidebarSettings(createDefaultSidebarSettings(), nextSidebar),
      };
    },
  });

  const replaceSettings = (nextSettings: AppSettings) => {
    settings.value = mergeAppSettings(createDefaultAppSettings(), nextSettings);
  };

  const patchSettings = (partialSettings: AppSettingsPatch) => {
    settings.value = mergeAppSettings(settings.value, partialSettings, 'patch');
  };

  const resetSettings = () => {
    settings.value = createDefaultAppSettings();
  };

  const replaceTheme = (nextTheme: ThemeSettingsPatch) => {
    theme.value = mergeThemeSettings(createDefaultThemeSettings(), nextTheme);
  };

  const patchTheme = (partialTheme: ThemeSettingsPatch) => {
    settings.value = {
      ...settings.value,
      theme: mergeThemeSettings(settings.value.theme, partialTheme),
    };
  };

  const replaceSidebar = (nextSidebar: SidebarSettings) => {
    sidebar.value = nextSidebar;
  };

  const patchSidebar = (partialSidebar: SidebarSettingsPatch) => {
    settings.value = {
      ...settings.value,
      sidebar: mergeSidebarSettings(settings.value.sidebar, partialSidebar),
    };
  };

  // 均衡器预设管理
  const equalizerPresets = ref<EqualizerPreset[]>(
    playerStorage.readEqualizerPresets()
  );
  
  const userPresets = computed(() => 
    equalizerPresets.value.filter(p => !p.isBuiltin)
  );
  
  const saveEqualizerPreset = (name: string) => {
    const newPreset: EqualizerPreset = {
      id: createUserPresetId(),
      name,
      preamp: settings.value.audio.equalizer.preamp,
      gains: [...settings.value.audio.equalizer.gains],
      isBuiltin: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    
    equalizerPresets.value.push(newPreset);
    playerStorage.writeEqualizerPresets(userPresets.value);
    
    // 使用patchSettings替换整个equalizer对象
    patchSettings({
      audio: {
        equalizer: {
          ...settings.value.audio.equalizer,
          currentPresetId: newPreset.id,
        },
      },
    });
    
    return newPreset;
  };
  
  const updateEqualizerPreset = (presetId: string, name: string) => {
    const preset = equalizerPresets.value.find(p => p.id === presetId);
    if (preset && !preset.isBuiltin) {
      preset.name = name;
      preset.preamp = settings.value.audio.equalizer.preamp;
      preset.gains = [...settings.value.audio.equalizer.gains];
      preset.updatedAt = Date.now();
      playerStorage.writeEqualizerPresets(userPresets.value);
    }
  };
  
  const deleteEqualizerPreset = (presetId: string) => {
    const index = equalizerPresets.value.findIndex(p => p.id === presetId);
    if (index !== -1 && !equalizerPresets.value[index].isBuiltin) {
      equalizerPresets.value.splice(index, 1);
      playerStorage.writeEqualizerPresets(userPresets.value);
      
      // 如果删除的是当前预设，清除当前预设ID
      if (settings.value.audio.equalizer.currentPresetId === presetId) {
        patchSettings({
          audio: {
            equalizer: {
              ...settings.value.audio.equalizer,
              currentPresetId: null,
            },
          },
        });
      }
    }
  };
  
  const loadEqualizerPreset = (presetId: string) => {
    const preset = equalizerPresets.value.find(p => p.id === presetId);
    if (preset) {
      patchSettings({
        audio: {
          equalizer: {
            enabled: true,
            preamp: preset.preamp,
            gains: [...preset.gains],
            currentPresetId: presetId,
          },
        },
      });
    }
  };

  return {
    settings,
    audioDelay,
    theme,
    sidebar,
    equalizerPresets,
    userPresets,
    replaceSettings,
    patchSettings,
    resetSettings,
    replaceTheme,
    patchTheme,
    replaceSidebar,
    patchSidebar,
    saveEqualizerPreset,
    updateEqualizerPreset,
    deleteEqualizerPreset,
    loadEqualizerPreset,
  };
});
