import type { SongCardSettings } from './settings';
import type { Monitor } from '@tauri-apps/api/window';
import { SONG_NOTIFICATION_WINDOW_HEIGHT, SONG_NOTIFICATION_WINDOW_WIDTH } from './shared';

export function resolveSongNotificationBounds(monitor: Pick<Monitor, 'workArea' | 'scaleFactor'>, card?: SongCardSettings) {
  const { position, size } = monitor.workArea;
  const scale = monitor.scaleFactor;
  if (![position.x, position.y, size.width, size.height, scale].every(Number.isFinite)
    || size.width < 1 || size.height < 1 || scale <= 0) return null;

  const margin = Math.max(0, Math.min(
    Math.round(8 * scale),
    Math.floor((size.width - 1) / 2),
    Math.floor((size.height - 1) / 2),
  ));
  const factor = card ? card.size / 100 : 1;
  const width = Math.max(1, Math.min(Math.round((card ? 270 : SONG_NOTIFICATION_WINDOW_WIDTH) * scale * factor), size.width - margin * 2));
  const height = Math.max(1, Math.min(Math.round((card ? 84 : SONG_NOTIFICATION_WINDOW_HEIGHT) * scale * factor), size.height - margin * 2));
  return {
    x: Math.round(position.x + (card?.position.endsWith('left') ? margin : size.width - width - margin)),
    y: Math.round(position.y + (card?.position.startsWith('top') ? margin : size.height - height - margin)),
    width,
    height,
    scale,
  };
}
