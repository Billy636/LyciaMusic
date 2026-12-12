import { emitTo } from '@tauri-apps/api/event';
import { ref, type ObjectDirective } from 'vue';
import { MAIN_WINDOW_LABEL } from '../../windowLabels';
import type { Direction, PlaybackSource } from './settings';

export const testSongCard = ref(0);
export const HOVER_EVENT = 'song-notification:hover';
export interface SwitchHover {
  source: PlaybackSource;
  direction: Direction | null;
}

// A menu can unmount while the pointer is still inside the button.
export const vSwitchHover: ObjectDirective<HTMLElement, [PlaybackSource, string]> = {
  mounted(el, { value: [source, direction] }) {
    if (direction !== 'previous' && direction !== 'next') return;
    const send = (value: Direction | null) => {
      void emitTo(MAIN_WINDOW_LABEL, HOVER_EVENT, { source, direction: value });
    };
    el.onpointerenter = () => send(direction);
    el.onpointerleave = () => send(null);
  },
  beforeUnmount(el) {
    if (el.onpointerleave && el.matches(':hover')) el.onpointerleave(new PointerEvent('pointerleave'));
    el.onpointerenter = el.onpointerleave = null;
  },
};
