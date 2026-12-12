export const sourceLabels = {
  main: '底部播放栏', taskbar: '任务栏播控', desktopLyrics: '桌面歌词',
  tray: '托盘菜单', keyboard: '快捷键与媒体键', direct: '直接点播', auto: '自动切歌',
};
export type PlaybackSource = keyof typeof sourceLabels;
export type Direction = 'previous' | 'next';

export interface SongCardSettings {
  shape: 'rounded' | 'pill' | 'square';
  background: 'cover' | 'dark' | 'light' | 'custom';
  color: string;
  position: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  size: number;
  opacity: number;
  blur: number;
  duration: number;
  hover: boolean;
  hoverDelay: number;
  upcoming: boolean;
  lead: number;
  sources: Record<PlaybackSource, boolean>;
}

export function normalizeSongCard(input?: Partial<SongCardSettings>): SongCardSettings {
  const value = input ?? {};
  const number = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  const choice = <T extends string>(v: T | undefined, options: T[]) =>
    v && options.includes(v) ? v : options[0];
  const sources = {} as SongCardSettings['sources'];
  for (const key of Object.keys(sourceLabels) as PlaybackSource[]) {
    sources[key] = value.sources?.[key] !== false;
  }
  return {
    shape: choice(value.shape, ['rounded', 'pill', 'square']),
    background: choice(value.background, ['cover', 'dark', 'light', 'custom']),
    color: typeof value.color === 'string' && /^#[0-9a-f]{6}$/i.test(value.color) ? value.color : '#294463',
    position: choice(value.position, ['bottom-right', 'bottom-left', 'top-right', 'top-left']),
    size: number(value.size, 75, 160, 100),
    opacity: number(value.opacity, 30, 100, 85),
    blur: number(value.blur, 0, 60, 30),
    duration: number(value.duration, 1, 15, 3),
    hover: value.hover === true,
    hoverDelay: number(value.hoverDelay, 0, 1500, 300),
    upcoming: value.upcoming === true,
    lead: number(value.lead, 1, 15, 3),
    sources,
  };
}
