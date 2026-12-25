import type { DesktopLyricsSettings } from '../../types';

type Background = Pick<DesktopLyricsSettings,
  'backgroundShape' | 'backgroundColorMode' | 'customBackgroundColor' | 'backgroundOpacity'>;

export function desktopBackgroundStyle(settings: Background) {
  const { backgroundShape, backgroundColorMode, customBackgroundColor, backgroundOpacity } = settings;
  const color = backgroundColorMode === 'custom' ? customBackgroundColor
    : backgroundColorMode === 'light' ? '#ececec' : '#101018';
  return {
    backgroundColor: `color-mix(in srgb, ${color} ${backgroundOpacity}%, transparent)`,
    borderRadius: backgroundShape === 'pill' ? '9999px' : backgroundShape === 'rounded' ? '24px' : '0',
    boxShadow: `inset 0 0 0 1px rgb(255 255 255 / ${Math.min(0.16, backgroundOpacity / 100)})`,
  };
}
