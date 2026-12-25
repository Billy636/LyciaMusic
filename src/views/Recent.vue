<template>
  <div class="flex flex-col h-full">
    <RecentHeader
      v-model:isBatchMode="isBatchMode"
      :selectedCount="selectedPaths.size"
      :all-selected="canCancelSelectAll"
      :can-select-all="canCancelSelectAll || localSongPaths.length > 0"
      @selectAll="handleSelectAll"
      @playAll="handlePlayAll"
      @batchPlay="handleBatchPlay"
      @addToPlaylist="openAddToPlaylistSelection"
      @batchDelete="requestBatchDelete"
      @clearHistory="handleClearHistory"
      @addAllToQueue="handleAddAllToQueue"
    />
    
    <div class="flex-1 flex overflow-hidden relative">
      
      <RecentCollectionsGrid v-if="recentTab !== 'songs'" :key="recentTab" :tab="recentTab" />
      <section v-else class="flex-1 flex overflow-hidden">
        <SongTable
          ref="songTableRef"
          :songs="localSongList"
          :songPaths="localSongPaths"
          :isBatchMode="isBatchMode"
          :selectedPaths="selectedPaths"
          memoryScopeKey="recent-view"
          @play="handlePlaySong"
          @contextmenu="handleContextMenu"
          @update:selectedPaths="selectedPaths = $event"
          @drag-start="handleTableDragStart"
        />
      </section>
    </div>
    
    <!-- 弹窗组件 -->
    <DragGhost />
    
    <SongContextMenu 
      :visible="showContextMenu" 
      :x="contextMenuX" 
      :y="contextMenuY" 
      :song="contextMenuTargetSong" 
      :is-playlist-view="false" 
      @close="showContextMenu = false" 
      @add-to-playlist="openAddToPlaylistSelection"
    />
    
    <ModernModal 
      :visible="showConfirm" 
      :title="confirmTitle"
      :content="confirmMessage" 
      type="danger" 
      confirm-text="删除" 
      @confirm="executeConfirmAction" 
      @cancel="showConfirm = false" 
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Song } from '../types';
import { useAddToPlaylistDialog } from '../features/collections/addToPlaylistDialog';
import { useLibraryCollections } from '../features/collections/useLibraryCollections';
import { usePlaybackController } from '../features/playback/usePlaybackController';
import { usePlayerLibraryView } from '../features/library/usePlayerLibraryView';

// 组件导入
import RecentCollectionsGrid from '../components/common/RecentCollectionsGrid.vue';
import RecentHeader from '../components/headers/RecentHeader.vue';
import SongTable from '../components/song-list/SongTable.vue';
import DragGhost from '../components/common/DragGhost.vue';
import SongContextMenu from '../components/overlays/SongContextMenu.vue';
import ModernModal from '../components/common/ModernModal.vue';
import { useSongDrag } from '../composables/useSongDrag';
import { usePlayerViewState } from '../composables/usePlayerViewState';
import { useScopedBatchSelection } from '../composables/useScopedBatchSelection';
import { useSongSelectAll } from '../composables/useSongSelectAll';
import { useLibrarySongResolver } from '../composables/useLibrarySongResolver';

const { currentViewSongPaths, displaySongList, searchQuery } = usePlayerLibraryView();
const { playSong, addSongPathsToQueue } = usePlaybackController();
const { loadSong } = useLibrarySongResolver();
const { openAddToPlaylistDialog } = useAddToPlaylistDialog();
const {
  removeFromHistory,
  clearHistory,
} = useLibraryCollections();

const localSongList = computed(() => displaySongList.value);
const localSongPaths = computed(() => currentViewSongPaths.value);

// ========== 状态管理 ==========
const { recentTab } = usePlayerViewState();
const { isBatchMode, selectedPaths } = useScopedBatchSelection(recentTab);
const { canCancelSelectAll, handleSelectAll } = useSongSelectAll(isBatchMode, selectedPaths, recentTab);
const songTableRef = ref<any>(null);

// 初始化拖拽逻辑
const { handleTableDragStart } = useSongDrag(localSongList, isBatchMode, selectedPaths, songTableRef, localSongPaths);

// 弹窗状态
const showConfirm = ref(false);
const confirmTitle = ref('删除记录');
const confirmMessage = ref('');
const confirmAction = ref<() => void>(() => {});
const showContextMenu = ref(false);
const contextMenuX = ref(0);
const contextMenuY = ref(0);
const contextMenuTargetSong = ref<Song | null>(null);

// ========== 业务逻辑处理 ==========

// 播放全部
const handlePlayAll = async () => {
  const song = await loadSong(localSongPaths.value[0] ?? '');
  if (song) {
    await playSong(song);
  }
};

const handlePlaySong = (song: Song) => {
  const shouldInsertAfterCurrent = searchQuery.value.trim().length > 0;
  void playSong(song, shouldInsertAfterCurrent ? { insertAfterCurrent: true } : undefined);
};

const handleAddAllToQueue = () => {
  addSongPathsToQueue(localSongPaths.value);
};

// 批量播放
const handleBatchPlay = async () => {
  const firstSelectedPath = localSongPaths.value.find(path => selectedPaths.value.has(path));
  const song = await loadSong(firstSelectedPath ?? '');
  if (song) {
    await playSong(song);
  }
};

// 批量删除（从最近播放移除）
const executeBatchDelete = async () => {
  const newPathSet = new Set(selectedPaths.value);
  await removeFromHistory(Array.from(newPathSet));
  selectedPaths.value.clear();
  showConfirm.value = false;
};

const requestBatchDelete = () => {
  if (selectedPaths.value.size === 0) return;
  confirmTitle.value = '删除记录';
  confirmMessage.value = `确定要删除选中的 ${selectedPaths.value.size} 条播放记录吗？`;
  confirmAction.value = executeBatchDelete;
  showConfirm.value = true;
};

const executeConfirmAction = async () => {
  await confirmAction.value();
  showConfirm.value = false;
};

// 清空历史
const handleClearHistory = () => {
  confirmTitle.value = '清空最近播放';
  confirmMessage.value = '将清空单曲、歌单和专辑的最近播放记录，保留音乐文件、歌单和听歌统计。';
  confirmAction.value = async () => {
    await clearHistory();
    showConfirm.value = false;
  };
  showConfirm.value = true;
};

const openAddToPlaylistSelection = () => {
  const songPaths = isBatchMode.value
    ? Array.from(selectedPaths.value)
    : (contextMenuTargetSong.value ? [contextMenuTargetSong.value.path] : []);
  openAddToPlaylistDialog(songPaths);
};

// 右键菜单
const handleContextMenu = (e: MouseEvent, song: Song) => {
  if (isBatchMode.value) return; 
  contextMenuTargetSong.value = song;
  contextMenuX.value = e.clientX;
  contextMenuY.value = e.clientY;
  showContextMenu.value = true;
};

// ========== 路由监听 ==========
</script>
