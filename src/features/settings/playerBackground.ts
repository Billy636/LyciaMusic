import type { ThemeSettings } from '../../types';

export type PlayerBackgroundSettings = Required<Pick<ThemeSettings,
  'playerBackgroundMode' | 'playerBackgroundPalette' | 'playerBackgroundMotion' | 'playerBackgroundImagePath'
>>;

export const PLAYER_BACKGROUND_MODE_LABELS: Record<PlayerBackgroundSettings['playerBackgroundMode'], string> = {
  original: '原背景',
  soft: '柔光流动',
  gradient: '静态渐变',
  custom: '自定义图片',
};

const defaults: PlayerBackgroundSettings = {
  playerBackgroundMode: 'original',
  playerBackgroundPalette: 'indigo',
  playerBackgroundMotion: true,
  playerBackgroundImagePath: '',
};

/** Preserve the original player background until a new mode is selected. */
export function normalizePlayerBackgroundSettings(theme: Partial<ThemeSettings>): PlayerBackgroundSettings {
  const mode = theme.playerBackgroundMode;
  const palette = theme.playerBackgroundPalette;
  const imagePath = typeof theme.playerBackgroundImagePath === 'string' && theme.playerBackgroundImagePath.trim()
    ? theme.playerBackgroundImagePath : defaults.playerBackgroundImagePath;
  return {
    playerBackgroundMode: mode === 'original' || mode === 'soft' || mode === 'gradient' || (mode === 'custom' && imagePath)
      ? mode : defaults.playerBackgroundMode,
    playerBackgroundPalette: palette === 'indigo' || palette === 'rose' || palette === 'teal' || palette === 'cover'
      ? palette : defaults.playerBackgroundPalette,
    playerBackgroundMotion: typeof theme.playerBackgroundMotion === 'boolean'
      ? theme.playerBackgroundMotion : defaults.playerBackgroundMotion,
    playerBackgroundImagePath: imagePath,
  };
}
