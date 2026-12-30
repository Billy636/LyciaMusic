import type { ThemeSettings } from '../../types';

export type PlayerBackgroundSettings = Required<Pick<ThemeSettings,
  'playerBackgroundMode' | 'playerBackgroundPalette' | 'playerBackgroundMotion'
  | 'playerBackgroundBrightness' | 'playerBackgroundBrightnessOverrides'
  | 'playerBackgroundImagePath' | 'playerBackgroundImageOptions'
>>;

export const PLAYER_BACKGROUND_BRIGHTNESS = { min: 0.1, max: 1, step: 0.01, defaultValue: 1 } as const;
export const PLAYER_IMAGE_BLUR = { min: 0, max: 50, step: 1, defaultValue: 0 } as const;
export const PLAYER_IMAGE_BRIGHTNESS = { ...PLAYER_BACKGROUND_BRIGHTNESS, defaultValue: 0.45 } as const;

function normalizeAdjustment(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value)) : fallback;
}

function normalizeBrightness(value: unknown) {
  const { min, max, defaultValue } = PLAYER_BACKGROUND_BRIGHTNESS;
  return normalizeAdjustment(value, min, max, defaultValue);
}

function normalizeBrightnessOverrides(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .filter(([path, brightness]) => path.trim() && Number.isFinite(brightness))
    .map(([path, brightness]) => [path, normalizeBrightness(brightness)]));
}

export function getSongBackgroundBrightness(background: PlayerBackgroundSettings, songPath?: string) {
  const overrides = background.playerBackgroundBrightnessOverrides;
  return songPath && Object.prototype.hasOwnProperty.call(overrides, songPath) ? overrides[songPath] : undefined;
}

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
  playerBackgroundBrightness: PLAYER_BACKGROUND_BRIGHTNESS.defaultValue,
  playerBackgroundBrightnessOverrides: {},
  playerBackgroundImagePath: '',
  playerBackgroundImageOptions: {
    blur: PLAYER_IMAGE_BLUR.defaultValue, opacity: PLAYER_IMAGE_BRIGHTNESS.defaultValue,
    scale: 1, translateX: 0, translateY: 0, maskColor: '#000000', maskAlpha: 0,
  },
};

/** Preserve the original player background until a new mode is selected. */
export function normalizePlayerBackgroundSettings(theme: Partial<ThemeSettings>): PlayerBackgroundSettings {
  const mode = theme.playerBackgroundMode;
  const palette = theme.playerBackgroundPalette;
  const image = theme.playerBackgroundImageOptions ?? defaults.playerBackgroundImageOptions;
  const imagePath = typeof theme.playerBackgroundImagePath === 'string' && theme.playerBackgroundImagePath.trim()
    ? theme.playerBackgroundImagePath : defaults.playerBackgroundImagePath;
  return {
    playerBackgroundMode: mode === 'original' || mode === 'soft' || mode === 'gradient' || (mode === 'custom' && imagePath)
      ? mode : defaults.playerBackgroundMode,
    playerBackgroundPalette: palette === 'indigo' || palette === 'rose' || palette === 'teal' || palette === 'cover'
      ? palette : defaults.playerBackgroundPalette,
    playerBackgroundMotion: typeof theme.playerBackgroundMotion === 'boolean'
      ? theme.playerBackgroundMotion : defaults.playerBackgroundMotion,
    playerBackgroundBrightness: normalizeBrightness(theme.playerBackgroundBrightness),
    playerBackgroundBrightnessOverrides: normalizeBrightnessOverrides(theme.playerBackgroundBrightnessOverrides),
    playerBackgroundImagePath: imagePath,
    playerBackgroundImageOptions: {
      blur: normalizeAdjustment(image.blur, PLAYER_IMAGE_BLUR.min, PLAYER_IMAGE_BLUR.max, PLAYER_IMAGE_BLUR.defaultValue),
      opacity: normalizeAdjustment(image.opacity, PLAYER_IMAGE_BRIGHTNESS.min, PLAYER_IMAGE_BRIGHTNESS.max, PLAYER_IMAGE_BRIGHTNESS.defaultValue),
      scale: normalizeAdjustment(image.scale, 1, 2, 1),
      translateX: Number.isFinite(image.translateX) ? image.translateX : 0,
      translateY: Number.isFinite(image.translateY) ? image.translateY : 0,
      maskColor: typeof image.maskColor === 'string' && /^#[0-9a-f]{6}$/i.test(image.maskColor) ? image.maskColor : '#000000',
      maskAlpha: normalizeAdjustment(image.maskAlpha, 0, 1, 0),
    },
  };
}
