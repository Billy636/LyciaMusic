<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute, useRouter } from 'vue-router';

import ModernInputModal from '../common/ModernInputModal.vue';
import ModernModal from '../common/ModernModal.vue';
import PlaylistContextMenu from '../overlays/PlaylistContextMenu.vue';
import { useCoverCache } from '../../composables/useCoverCache';
import { useHomeNavigation } from '../../composables/useHomeNavigation';
import { useSidebarNavigationPath } from '../../composables/useSidebarNavigationPath';
import { useLibraryCollections } from '../../features/collections/useLibraryCollections';
import { usePlaylistLibraryStore } from '../../features/collections/playlistLibrary';
import { usePlaylistPlayback } from '../../features/playback/usePlaylistPlayback';
import { usePlaybackController } from '../../features/playback/usePlaybackController';
import { usePlayerLibraryView } from '../../features/library/usePlayerLibraryView';
import { dragSession } from '../../composables/dragState';
import { usePlayerViewState } from '../../composables/usePlayerViewState';
import { useSettings } from '../../features/settings/useSettings';
import { useSidebarPlaylistContextMenu } from '../../composables/useSidebarPlaylistContextMenu';
import { useSidebarPlaylistCovers } from '../../composables/useSidebarPlaylistCovers';
import { useSidebarPlaylistDragDrop } from '../../composables/useSidebarPlaylistDragDrop';
import { useSidebarPlaylistSelection } from '../../composables/useSidebarPlaylistSelection';
import { SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH, useUiStore } from '../../shared/stores/ui';
import SidebarBrand from './SidebarBrand.vue';
import SidebarNavigation from './SidebarNavigation.vue';
import SidebarPlaylists from './SidebarPlaylists.vue';
import type { Playlist } from '../../types';

const { artistList, albumList } = usePlayerLibraryView();
const { addSongsToQueue } = usePlaybackController();
const { playPlaylist } = usePlaylistPlayback();
const { settings } = useSettings();

const {
  currentViewMode,
  filterCondition,
  currentFolderFilter,
} = usePlayerViewState();

const {
  playlists,
  createPlaylist,
  deletePlaylist,
  reorderPlaylists,
  getSongsFromPlaylist,
} = useLibraryCollections();
const { shortcutPlaylists, pinnedIds } = storeToRefs(usePlaylistLibraryStore());

const route = useRoute();
const sidebarNavigationPath = useSidebarNavigationPath(() => route.path);
const router = useRouter();
const {
  openHomeAll,
  openHomeFolder,
  openHomeGenre,
  openHomePlaylist,
  openHomeStatistics,
  openArtists,
  openAlbums,
  openPlaylists,
  openFavorites,
  openRecent,
} = useHomeNavigation(router);
const { preloadCovers, loadCover } = useCoverCache();

const isPlaylistOpen = ref(true);
const showCreateModal = ref(false);
const activePlaylistId = ref<string>();
watch([() => route.path, () => route.query.view, () => route.query.filter], ([path, view, filter]) => {
  // Settings must not clear shortcut highlighting while the music sidebar leaves.
  if (path !== sidebarNavigationPath.value) return;
  activePlaylistId.value = path === '/' && view === 'playlist' && typeof filter === 'string'
    ? filter
    : undefined;
}, { immediate: true });
const visibleShortcutPlaylists = computed(() =>
  settings.value.sidebar.showPlaylists && isPlaylistOpen.value ? shortcutPlaylists.value : [],
);

const SIDEBAR_KEYBOARD_STEP = 16;
const uiStore = useUiStore();
const { sidebarWidth } = storeToRefs(uiStore);
const { setSidebarWidth } = uiStore;
const isResizing = ref(false);
let resizeStartX = 0;
let resizeStartWidth = SIDEBAR_MIN_WIDTH;

const handleSidebarResize = (event: PointerEvent) => {
  if (!isResizing.value) {
    return;
  }

  setSidebarWidth(
    resizeStartWidth + event.clientX - resizeStartX,
  );
};

const stopSidebarResize = () => {
  if (!isResizing.value) {
    return;
  }

  isResizing.value = false;
  window.removeEventListener('pointermove', handleSidebarResize);
  window.removeEventListener('pointerup', stopSidebarResize);
  window.removeEventListener('pointercancel', stopSidebarResize);
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
};

const startSidebarResize = (event: PointerEvent) => {
  if (event.pointerType === 'mouse' && event.button !== 0) {
    return;
  }

  event.preventDefault();
  isResizing.value = true;
  resizeStartX = event.clientX;
  resizeStartWidth = sidebarWidth.value;
  window.addEventListener('pointermove', handleSidebarResize);
  window.addEventListener('pointerup', stopSidebarResize);
  window.addEventListener('pointercancel', stopSidebarResize);
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
};

const resizeSidebarBy = (delta: number) => {
  setSidebarWidth(sidebarWidth.value + delta);
};

onBeforeUnmount(stopSidebarResize);

const handleHoverArtists = () => {
  if (artistList.value.length > 0) {
    preloadCovers(artistList.value.slice(0, 30).map(artist => artist.firstSongPath).filter(Boolean));
  }
};

const handleHoverAlbums = () => {
  if (albumList.value.length > 0) {
    preloadCovers(albumList.value.slice(0, 30).map(album => album.firstSongPath).filter(Boolean));
  }
};

const {
  selectedPlaylistIds,
  allShortcutsSelected,
  toggleAllShortcuts,
  ensurePlaylistSelected,
  handlePlaylistClick,
  handleBackgroundClick,
} = useSidebarPlaylistSelection({
  playlists: shortcutPlaylists,
  currentViewMode,
  filterCondition,
  openHomePlaylist,
});

const clearPlaylistSelection = () => {
  selectedPlaylistIds.value.clear();
};

watch(activePlaylistId, (id) => {
  if (!id || !shortcutPlaylists.value.some(playlist => playlist.id === id)) {
    clearPlaylistSelection();
  } else if (!selectedPlaylistIds.value.has(id)) {
    clearPlaylistSelection();
    selectedPlaylistIds.value.add(id);
  }
}, { immediate: true });

const {
  showContextMenu,
  contextMenuX,
  contextMenuY,
  targetPlaylist,
  showDeleteModal,
  deleteModalContent,
  handleDeletePlaylist,
  confirmDeletePlaylist,
  handlePlaylistContextMenu,
  handleMenuPlay,
  handleMenuAddToQueue,
  handleMenuDelete,
} = useSidebarPlaylistContextMenu({
  selectedPlaylistIds,
  ensurePlaylistSelected,
  getSongsFromPlaylist,
  addSongsToQueue,
  playPlaylist,
  openHomePlaylist,
  deletePlaylist,
  clearSelection: clearPlaylistSelection,
});

const handleMenuToggleAll = () => {
  toggleAllShortcuts();
  showContextMenu.value = false;
};

watch(visibleShortcutPlaylists, shortcuts => {
  if (!shortcuts.some(playlist => playlist.id === targetPlaylist.value?.id)) showContextMenu.value = false;
});

const {
  dragOverId,
  dragPosition,
  handlePointerDown,
  handleItemPointerMove,
} = useSidebarPlaylistDragDrop({
  playlists,
  dragSession,
  reorderPlaylists,
});

const handleShortcutPointerDown = (event: PointerEvent, _index: number, playlist: Playlist) => {
  // 快捷列表按置顶重排并截取，拖拽必须使用完整歌单列表中的索引。
  const sourceIndex = playlists.value.findIndex(item => item.id === playlist.id);
  if (sourceIndex !== -1) {
    handlePointerDown(event, sourceIndex, playlist);
  }
};

const { playlistCoverCacheVersion, getPlaylistCover } = useSidebarPlaylistCovers({
  playlists: visibleShortcutPlaylists,
  loadCover,
});

const handleCreatePlaylist = () => {
  showCreateModal.value = true;
};

const confirmCreatePlaylist = (name: string) => {
  if (name) {
    createPlaylist(name);
  }
};

const handleOpenAllView = () => {
  void openHomeAll();
};

const handleOpenArtistsView = () => {
  void openArtists();
};

const handleOpenAlbumsView = () => {
  void openAlbums();
};

const handleOpenGenresView = () => {
  void openHomeGenre();
};

const handleOpenPlaylistsView = () => {
  void openPlaylists();
};

const handleOpenFavoritesView = () => {
  void openFavorites();
};

const handleOpenRecentView = () => {
  void openRecent();
};

const handleOpenFolderView = () => {
  void openHomeFolder(currentFolderFilter.value || undefined);
};

const handleOpenStatisticsView = () => {
  void openHomeStatistics();
};
</script>

<template>
  <aside
    class="bg-transparent flex shrink-0 flex-col border-r border-transparent h-full select-none overflow-hidden relative transition-colors duration-600"
    :style="{ width: `${sidebarWidth}px` }"
  >
    <div
      class="absolute right-0 top-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors hover:bg-[#EC4141]"
      :class="{ 'bg-[#EC4141]': isResizing }"
      role="separator"
      aria-label="调整首页侧边栏宽度"
      aria-orientation="vertical"
      :aria-valuemin="SIDEBAR_MIN_WIDTH"
      :aria-valuemax="SIDEBAR_MAX_WIDTH"
      :aria-valuenow="sidebarWidth"
      tabindex="0"
      @pointerdown="startSidebarResize"
      @keydown.left.prevent="resizeSidebarBy(-SIDEBAR_KEYBOARD_STEP)"
      @keydown.right.prevent="resizeSidebarBy(SIDEBAR_KEYBOARD_STEP)"
    ></div>

    <SidebarBrand />

    <nav data-song-drop-scroll class="flex-1 overflow-y-auto custom-scrollbar px-2 pb-4" @click="handleBackgroundClick">
      <SidebarNavigation
        :sidebar="settings.sidebar"
        :currentViewMode="currentViewMode"
        :currentPath="sidebarNavigationPath"
        :isDragActive="dragSession.active"
        @openAll="handleOpenAllView"
        @openArtists="handleOpenArtistsView"
        @openAlbums="handleOpenAlbumsView"
        @openGenres="handleOpenGenresView"
        @openPlaylists="handleOpenPlaylistsView"
        @openFavorites="handleOpenFavoritesView"
        @openRecent="handleOpenRecentView"
        @openFolder="handleOpenFolderView"
        @openStatistics="handleOpenStatisticsView"
        @hoverArtists="handleHoverArtists"
        @hoverAlbums="handleHoverAlbums"
      />

      <SidebarPlaylists
        v-if="settings.sidebar.showPlaylists"
        v-model:isOpen="isPlaylistOpen"
        :playlists="shortcutPlaylists"
        :totalCount="playlists.length"
        :pinnedIds="pinnedIds"
        :activeId="activePlaylistId"
        :selectedPlaylistIds="selectedPlaylistIds"
        :playlistCoverCacheVersion="playlistCoverCacheVersion"
        :getPlaylistCover="getPlaylistCover"
        :dragState="dragSession"
        :dragOverId="dragOverId"
        :dragPosition="dragPosition"
        @createPlaylist="handleCreatePlaylist"
        @openAll="handleOpenPlaylistsView"
        @pointerDown="handleShortcutPointerDown"
        @itemPointerMove="handleItemPointerMove"
        @playlistClick="handlePlaylistClick"
        @playlistContextMenu="handlePlaylistContextMenu"
        @deletePlaylist="handleDeletePlaylist"
      />
    </nav>

    <PlaylistContextMenu
      :visible="showContextMenu"
      :x="contextMenuX"
      :y="contextMenuY"
      :playlist-name="targetPlaylist?.name || ''"
      :selected-count="selectedPlaylistIds.size"
      :all-selected="allShortcutsSelected"
      @close="showContextMenu = false"
      @cancel="showContextMenu = false"
      @play="handleMenuPlay"
      @add-to-queue="handleMenuAddToQueue"
      @toggle-all="handleMenuToggleAll"
      @delete="handleMenuDelete"
    />

    <ModernModal
      v-model:visible="showDeleteModal"
      title="删除播放列表"
      :content="deleteModalContent"
      type="danger"
      confirm-text="删除"
      @confirm="confirmDeletePlaylist"
    />

    <ModernInputModal
      v-model:visible="showCreateModal"
      title="新建播放列表"
      placeholder="请输入播放列表名称"
      confirm-text="创建"
      @confirm="confirmCreatePlaylist"
    />
  </aside>
</template>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: rgba(0, 0, 0, 0.1);
  border-radius: 10px;
}
.dark .custom-scrollbar::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.1);
}
</style>
