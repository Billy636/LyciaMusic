import { computed, onMounted, ref } from 'vue';
import { useThemeSettings } from './useThemeSettings';
import { useWindowMaterial, type WindowMaterialMode } from './windowMaterial';
import type { ThemeSettings } from '../types';

export type Material = Exclude<WindowMaterialMode, 'none'>;
export type BaseMode = Exclude<ThemeSettings['mode'], 'custom'>;
export type BackgroundChoice = 'default' | 'solid' | 'custom' | 'flow' | 'mist' | 'static' | Material;

export function useSettingsThemeControls() {
  const { theme, patchTheme, isDarkTheme } = useThemeSettings();
  const { capabilities, loadWindowMaterialCapabilities } = useWindowMaterial();
  onMounted(() => { void loadWindowMaterialCapabilities(); });

  const showCustomModal = ref(false);
  const baseMode = computed(() => theme.value.mode === 'custom'
    ? theme.value.baseMode ?? (isDarkTheme.value ? 'dark' : 'light')
    : theme.value.mode);
  const background = computed<BackgroundChoice>(() => {
    const { mode, dynamicBgType, windowMaterial } = theme.value;
    if (mode === 'custom') return 'custom';
    if (windowMaterial !== 'none') return windowMaterial;
    if (dynamicBgType === 'blur') return 'static';
    if (dynamicBgType !== 'none') return dynamicBgType;
    return theme.value.solidTheme ? 'solid' : 'default';
  });

  const selectTheme = (mode: BaseMode) => {
    if (theme.value.mode === 'custom') {
      patchTheme({
        baseMode: mode, solidTheme: false, customFollowsSystem: mode === 'system',
        customBackground: { foregroundStyle: mode === 'dark' ? 'light' : 'dark' },
      });
    } else {
      patchTheme({ mode });
    }
  };

  function disabledReason(mode: BackgroundChoice) {
    if (mode !== 'acrylic' && mode !== 'mica' && mode !== 'blur' && mode !== 'transparent') return '';
    const caps = capabilities.value;
    if (!caps.isWindows) return '此材质仅适用于 Windows';
    if (mode === 'transparent') return '';
    if (mode !== 'blur' && (caps.windowsBuildNumber ?? 0) < 22000) return '需要 Windows 11 及以上系统';
    if (mode === 'blur' && !caps.supportsBlur) return '毛玻璃支持 Windows 10 1809 起及 Windows 11 21H2，不支持 Windows 11 22H2 及更新版本';
    if ((mode === 'mica' && !caps.supportsMica) || (mode === 'acrylic' && !caps.supportsAcrylic)) return '当前系统不支持此材质';
    if (caps.systemTransparencyEnabled === false) return '请先在 Windows 个性化设置中开启透明效果';
    return '';
  }

  function selectBackground(choice: BackgroundChoice) {
    if (disabledReason(choice)) return;
    if (choice === 'custom') {
      showCustomModal.value = true;
      return;
    }
    const dynamic = choice === 'flow' || choice === 'mist' || choice === 'static';
    patchTheme({
      mode: baseMode.value,
      solidTheme: choice === 'solid',
      dynamicBgType: dynamic ? (choice === 'static' ? 'blur' : choice) : 'none',
      windowMaterial: dynamic || choice === 'default' || choice === 'solid' ? 'none' : choice,
    });
  }

  return { theme, patchTheme, showCustomModal, selectedTheme: baseMode, background, selectTheme, selectBackground, disabledReason };
}
