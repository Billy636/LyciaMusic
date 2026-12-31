import { ref } from 'vue';

import { normalizeForegroundStyle } from '../features/settings/store';
import { normalizePlayerBackgroundSettings } from '../features/settings/playerBackground';
import { resolveCustomBackgroundMediaType, selectCustomBackgroundFile } from './customBackgroundMedia';
import { useThemeSettings } from './useThemeSettings';

export function useCustomThemeModal(target: 'home' | 'player' = 'home') {
  const { theme, patchTheme } = useThemeSettings();
  const player = normalizePlayerBackgroundSettings(theme.value);
  const preview = ref(target === 'player' ? {
    ...player.playerBackgroundImageOptions,
    imagePath: player.playerBackgroundImagePath,
    mediaType: 'image' as const,
    foregroundStyle: 'light' as const,
    imageWidth: 0,
    imageHeight: 0,
  } : {
    ...theme.value.customBackground,
    foregroundStyle: normalizeForegroundStyle(theme.value.customBackground.foregroundStyle),
  });

  const handleSelectMedia = async () => {
    try {
      const selected = await selectCustomBackgroundFile(target === 'home');

      if (selected) {
        return {
          path: selected,
          mediaType: resolveCustomBackgroundMediaType(selected, target === 'player' ? 'image' : undefined),
        };
      }
    } catch {
      // Ignore dialog cancellation.
    }

    return null;
  };

  const handleSave = () => {
    if (!preview.value.imagePath) {
      return;
    }

    if (target === 'player') {
      const { imagePath, blur, opacity, maskColor, maskAlpha, scale, translateX = 0, translateY = 0 } = preview.value;
      patchTheme({
        playerBackgroundMode: 'custom',
        playerBackgroundImagePath: imagePath,
        playerBackgroundImageOptions: { blur, opacity, maskColor, maskAlpha, scale, translateX, translateY },
      });
      return;
    }
    patchTheme({
      mode: 'custom',
      solidTheme: false,
      baseMode: theme.value.mode === 'custom' ? theme.value.baseMode : theme.value.mode,
      customFollowsSystem: false,
      dynamicBgType: 'none',
      windowMaterial: 'none',
      customBackground: { ...preview.value },
    });
  };

  return {
    preview,
    handleSelectMedia,
    handleCancel: () => undefined,
    handleSave,
  };
}
