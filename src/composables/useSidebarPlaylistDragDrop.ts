import { onMounted, onUnmounted, ref, type Ref } from 'vue';

import type { Playlist } from '../types';
import { isDirectPointer } from '../utils/touchClickSupport';

interface DragSessionState {
  active: boolean;
  type: 'song' | 'playlist' | 'folder' | 'artist' | 'album';
  data: any;
}

interface UseSidebarPlaylistDragDropOptions {
  playlists: Ref<Playlist[]>;
  dragSession: DragSessionState;
  reorderPlaylists: (from: number, to: number) => void;
}

export function useSidebarPlaylistDragDrop({
  playlists,
  dragSession,
  reorderPlaylists,
}: UseSidebarPlaylistDragDropOptions) {
  const dragOverId = ref<string | null>(null);
  const dragPosition = ref<'top' | 'bottom' | null>(null);
  let pointerDownInfo: { pointerId: number; direct: boolean; x: number; y: number; index: number; playlist: Playlist } | null = null;

  const handlePointerDown = (event: PointerEvent, index: number, playlist: Playlist) => {
    if (!event.isPrimary || event.button !== 0) return;
    const direct = isDirectPointer(event);
    if (direct && !(event.target instanceof Element && event.target.closest('[data-playlist-drag-handle]'))) return;
    pointerDownInfo = { pointerId: event.pointerId, direct, x: event.clientX, y: event.clientY, index, playlist };
  };

  // With implicit touch capture the event target stays on the original handle.
  const updateDirectTarget = (event: PointerEvent) => {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-playlist-id]');
    dragOverId.value = row?.dataset.playlistId ?? null;
    dragPosition.value = null;
    if (!row) return;
    const rect = row.getBoundingClientRect();
    dragPosition.value = event.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
  };

  const handleGlobalPointerMove = (event: PointerEvent) => {
    if (!pointerDownInfo || pointerDownInfo.pointerId !== event.pointerId) return;
    if (!dragSession.active) {
      if (pointerDownInfo.direct && event.cancelable) event.preventDefault();
      if (Math.hypot(event.clientX - pointerDownInfo.x, event.clientY - pointerDownInfo.y) <= 5) return;
      dragSession.active = true;
      dragSession.type = 'playlist';
      dragSession.data = {
        index: pointerDownInfo.index,
        id: pointerDownInfo.playlist.id,
        name: pointerDownInfo.playlist.name,
      };
    }
    if (pointerDownInfo.direct && dragSession.type === 'playlist') updateDirectTarget(event);
  };

  const resetPlaylistDrag = () => {
    pointerDownInfo = null;
    if (dragSession.type === 'playlist') {
      dragSession.active = false;
      dragSession.type = 'song';
      dragSession.data = null;
      dragOverId.value = null;
      dragPosition.value = null;
    }
  };

  const handleGlobalPointerEnd = (cancelled = false) => {
    if (!cancelled && dragSession.active && dragSession.type === 'playlist' && dragOverId.value && pointerDownInfo) {
      const fromIndex = pointerDownInfo.index;
      const targetIndex = playlists.value.findIndex(playlist => playlist.id === dragOverId.value);

      if (targetIndex !== -1) {
        let toIndex = targetIndex;
        if (dragPosition.value === 'bottom') {
          toIndex += 1;
        }
        if (fromIndex < toIndex) {
          toIndex -= 1;
        }
        if (fromIndex !== toIndex) {
          reorderPlaylists(fromIndex, toIndex);
        }
      }
    }

    resetPlaylistDrag();
  };

  const handleGlobalPointerUp = (event: PointerEvent) => {
    if (pointerDownInfo?.pointerId !== event.pointerId) return;
    if (pointerDownInfo.direct && dragSession.active && dragSession.type === 'playlist') updateDirectTarget(event);
    handleGlobalPointerEnd(false);
  };
  const handleGlobalPointerCancel = (event: PointerEvent) => { if (pointerDownInfo?.pointerId === event.pointerId) handleGlobalPointerEnd(true); };

  const handleItemPointerMove = (event: PointerEvent, playlistId: string) => {
    if (pointerDownInfo?.pointerId !== event.pointerId || pointerDownInfo.direct
      || !(dragSession.active && dragSession.type === 'playlist')) {
      return;
    }

    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const midpoint = rect.top + rect.height / 2;

    dragOverId.value = playlistId;
    dragPosition.value = event.clientY < midpoint ? 'top' : 'bottom';
  };

  onMounted(() => {
    window.addEventListener('pointermove', handleGlobalPointerMove);
    window.addEventListener('pointerup', handleGlobalPointerUp);
    window.addEventListener('pointercancel', handleGlobalPointerCancel);
  });

  onUnmounted(() => {
    window.removeEventListener('pointermove', handleGlobalPointerMove);
    window.removeEventListener('pointerup', handleGlobalPointerUp);
    window.removeEventListener('pointercancel', handleGlobalPointerCancel);
  });

  return {
    dragOverId,
    dragPosition,
    handlePointerDown,
    handleItemPointerMove,
  };
}
