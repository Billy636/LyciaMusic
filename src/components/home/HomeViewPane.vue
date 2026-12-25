<script setup lang="ts">
import { computed } from 'vue';
import type { FolderNode, Song } from '../../types';
import HomeContentPanel from './HomeContentPanel.vue';
import HomeHeaderPanel from './HomeHeaderPanel.vue';

interface PlaylistDetail {
  name: string;
  date: string;
}

interface ArtistAlbumItem {
  key: string;
  name: string;
  count: number;
  artist: string;
  firstSongPath: string;
}

interface Props {
  viewTransitionKey: string;
  localViewMode: string;
  isBatchMode: boolean;
  isManagementMode: boolean;
  activeRootPath: string;
  selectedCount: number;
  canCancelSelectAll: boolean;
  folderTree: FolderNode[];
  currentFolderFilter: string;
  playlistDetail: PlaylistDetail | null;
  localSongList: Song[];
  localSongPaths: string[];
  artistActiveTab: 'songs' | 'albums' | 'details';
  genreActiveTab: 'songs' | 'albums' | 'artists';
  localFilterCondition: string;
  selectedAlbumSong: Song | null;
  artistAlbumList: ArtistAlbumItem[];
  selectedPaths: Set<string>;
  setSongTableRef?: (instance: any | null) => void;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (event: 'update:isBatchMode', value: boolean): void;
  (event: 'update:isManagementMode', value: boolean): void;
  (event: 'update:artistActiveTab', value: 'songs' | 'albums' | 'details'): void;
  (event: 'update:genreActiveTab', value: 'songs' | 'albums' | 'artists'): void;
  (event: 'update:selectedPaths', value: Set<string>): void;
  (event: 'playAll'): void;
  (event: 'batchPlay'): void;
  (event: 'selectAll'): void;
  (event: 'showAddToPlaylist'): void;
  (event: 'batchDelete'): void;
  (event: 'folderBatchDelete'): void;
  (event: 'batchMove'): void;
  (event: 'rootCreatePlaylist', path: string, name: string): void;
  (event: 'addFolder'): void;
  (event: 'refreshFolder'): void;
  (event: 'removeFolder', path: string, name?: string): void;
  (event: 'rootCreateFolder', path: string): void;
  (event: 'rootDeleteFolder', path: string): void;
  (event: 'activeRootChange', value: string): void;
  (event: 'renamePlaylist'): void;
  (event: 'refreshAll'): void;
  (event: 'playSong', song: Song): void;
  (event: 'contextMenuSong', nativeEvent: MouseEvent, song: Song): void;
  (event: 'tableDragStart', ...args: any[]): void;
  (event: 'artistAlbumClick', albumKey: string): void;
}>();

const handleContentContextMenu = (nativeEvent: MouseEvent, song: Song) => {
  emit('contextMenuSong', nativeEvent, song);
};

const handleTableDragStart = (...args: any[]) => {
  emit('tableDragStart', ...args);
};

const songTableMemoryScopeKey = computed(() =>
  (() => {
    switch (props.localViewMode) {
      case 'folder':
        return [
          'folder',
          props.currentFolderFilter || '',
          props.activeRootPath || '',
        ].join('::');
      case 'artist':
      case 'album':
      case 'playlist':
      case 'genre':
        return [
          props.localViewMode,
          props.localFilterCondition || '',
        ].join('::');
      case 'statistics':
        return 'statistics';
      default:
        return 'all';
    }
  })(),
);
</script>

<template>
  <transition name="home-view-fade" mode="out-in">
    <div :key="localViewMode === 'genre' ? 'genre' : viewTransitionKey" class="flex flex-1 flex-col min-h-0 min-w-0">
      <HomeHeaderPanel
        :localViewMode="localViewMode"
        :hasSongs="localSongPaths.length > 0"
        :isBatchMode="isBatchMode"
        :isManagementMode="isManagementMode"
        :activeRootPath="activeRootPath"
        :selectedCount="selectedCount"
        :folderTree="folderTree"
        :currentFolderFilter="currentFolderFilter"
        :playlistDetail="playlistDetail"
        :localSongList="localSongList"
        @update:isBatchMode="$emit('update:isBatchMode', $event)"
        @update:isManagementMode="$emit('update:isManagementMode', $event)"
        @playAll="$emit('playAll')"
        @batchPlay="$emit('batchPlay')"
        @showAddToPlaylist="$emit('showAddToPlaylist')"
        @rootCreatePlaylist="(path, name) => $emit('rootCreatePlaylist', path, name)"
        @batchDelete="$emit('batchDelete')"
        @folderBatchDelete="$emit('folderBatchDelete')"
        @batchMove="$emit('batchMove')"
        @addFolder="$emit('addFolder')"
        @refreshFolder="$emit('refreshFolder')"
        @removeFolder="(path, name) => $emit('removeFolder', path, name)"
        @rootCreateFolder="(path) => $emit('rootCreateFolder', path)"
        @rootDeleteFolder="(path) => $emit('rootDeleteFolder', path)"
        @activeRootChange="$emit('activeRootChange', $event)"
        @renamePlaylist="$emit('renamePlaylist')"
        :canCancelSelectAll="canCancelSelectAll"
        @selectAll="$emit('selectAll')"
        @refreshAll="$emit('refreshAll')"
      />

      <HomeContentPanel
        :localViewMode="localViewMode"
        :canCancelSelectAll="canCancelSelectAll"
        @selectAll="$emit('selectAll')"
        :isBatchMode="isBatchMode"
        :isManagementMode="isManagementMode"
        :artistActiveTab="artistActiveTab"
        :genreActiveTab="genreActiveTab"
        :localFilterCondition="localFilterCondition"
        :songTableMemoryScopeKey="songTableMemoryScopeKey"
        :localSongList="localSongList"
        :localSongPaths="localSongPaths"
        :selectedCount="selectedCount"
        :selectedAlbumSong="selectedAlbumSong"
        :artistAlbumList="artistAlbumList"
        :selectedPaths="selectedPaths"
        :setSongTableRef="setSongTableRef"
        @update:isBatchMode="$emit('update:isBatchMode', $event)"
        @update:artistActiveTab="$emit('update:artistActiveTab', $event)"
        @update:genreActiveTab="$emit('update:genreActiveTab', $event)"
        @update:selectedPaths="$emit('update:selectedPaths', $event)"
        @playAll="$emit('playAll')"
        @batchPlay="$emit('batchPlay')"
        @showAddToPlaylist="$emit('showAddToPlaylist')"
        @batchDelete="$emit('batchDelete')"
        @batchMove="$emit('batchMove')"
        @playSong="$emit('playSong', $event)"
        @contextMenuSong="handleContentContextMenu"
        @tableDragStart="handleTableDragStart"
        @artistAlbumClick="$emit('artistAlbumClick', $event)"
      />
    </div>
  </transition>
</template>
