import { ref } from 'vue';

import { normalizeForegroundStyle } from '../features/settings/store';
import { resolveCustomBackgroundMediaType, selectCustomBackgroundFile } from './customBackgroundMedia';
import { useThemeSettings } from './useThemeSettings';

export function useCustomThemeModal() {
  const { theme, patchTheme } = useThemeSettings();
  const preview = ref({
    ...theme.value.customBackground,
    foregroundStyle: normalizeForegroundStyle(theme.value.customBackground.foregroundStyle),
  });

  const handleSelectMedia = async () => {
    try {
      const selected = await selectCustomBackgroundFile(true);

      if (selected) {
        return {
          path: selected,
          mediaType: resolveCustomBackgroundMediaType(selected),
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

    patchTheme({
      mode: 'custom',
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
