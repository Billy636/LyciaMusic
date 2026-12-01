import type { Ref } from 'vue';
import type { Song } from '../../types';

export const APP_TRAY_MENU_EVENT = 'app:tray-menu';
export const APP_TRAY_MENU_OPEN_EVENT = 'app:tray-menu-open';
export { TRAY_MENU_WINDOW_LABEL } from '../../windowLabels';
export const TRAY_MENU_STATE_EVENT = 'tray-menu:state';
export const TRAY_MENU_READY_EVENT = 'tray-menu:ready';
export const TRAY_MENU_PING_EVENT = 'tray-menu:ping';
export const TRAY_MENU_PANEL_WIDTH = 190;
export const TRAY_MENU_SUBMENU_WIDTH = 132;
export const TRAY_MENU_SUBMENU_GAP = 8;
export const TRAY_MENU_WINDOW_WIDTH = TRAY_MENU_PANEL_WIDTH + TRAY_MENU_SUBMENU_WIDTH + TRAY_MENU_SUBMENU_GAP;
export const TRAY_MENU_WINDOW_HEIGHT = 333;

export type TrayMenuSubmenuPlacement = 'left' | 'right';

export type TrayMenuAction =
  | 'prev-song'
  | 'toggle-play'
  | 'next-song'
  | 'play-mode-list-loop'
  | 'play-mode-single-loop'
  | 'play-mode-shuffle'
  | 'toggle-mini-player'
  | 'unlock-desktop-lyrics'
  | 'toggle-desktop-lyrics'
  | 'toggle-taskbar-player'
  | 'open-settings'
  | 'quit';

export interface TrayMenuOpenPayload {
  x: number;
  y: number;
}

export interface TrayMenuStatePayload {
  currentSong: Song | null;
  isPlaying: boolean;
  isDarkTheme: boolean;
  playMode: number;
  isMiniMode: boolean;
  desktopLyricsLocked: boolean;
  showDesktopLyrics: boolean;
  showTaskbarPlayer: boolean;
  submenuPlacement: TrayMenuSubmenuPlacement;
}

export interface TrayMenuActionDeps {
  prevSong: () => void;
  togglePlay: () => void | Promise<unknown>;
  nextSong: () => void;
  playMode: Ref<number>;
  isMiniMode: Ref<boolean>;
  unlockDesktopLyrics: () => void;
  showDesktopLyrics: Ref<boolean>;
  showTaskbarPlayer: Ref<boolean>;
  revealMainWindow: () => Promise<unknown>;
  openSettings: () => Promise<unknown>;
  quitApp: () => Promise<unknown>;
}

export function formatTraySongLabel(song: Song | null): string {
  if (!song) return '';
  const title = song.title || song.name.replace(/\.[^/.]+$/, '');
  return song.artist ? `${title} - ${song.artist}` : title;
}

export async function handleTrayMenuAction(action: TrayMenuAction, deps: TrayMenuActionDeps) {
  switch (action) {
    case 'prev-song':
      deps.prevSong();
      break;
    case 'toggle-play':
      await deps.togglePlay();
      break;
    case 'next-song':
      deps.nextSong();
      break;
    case 'play-mode-list-loop':
      deps.playMode.value = 0;
      break;
    case 'play-mode-single-loop':
      deps.playMode.value = 1;
      break;
    case 'play-mode-shuffle':
      deps.playMode.value = 2;
      break;
    case 'toggle-mini-player': {
      const nextIsMiniMode = !deps.isMiniMode.value;
      deps.isMiniMode.value = nextIsMiniMode;
      if (!nextIsMiniMode) {
        await deps.revealMainWindow();
      }
      break;
    }
    case 'unlock-desktop-lyrics':
      deps.unlockDesktopLyrics();
      break;
    case 'toggle-desktop-lyrics':
      deps.showDesktopLyrics.value = !deps.showDesktopLyrics.value;
      break;
    case 'toggle-taskbar-player':
      deps.showTaskbarPlayer.value = !deps.showTaskbarPlayer.value;
      break;
    case 'open-settings':
      deps.isMiniMode.value = false;
      await deps.openSettings();
      await deps.revealMainWindow();
      break;
    case 'quit':
      await deps.quitApp();
      break;
    default:
      break;
  }
}
