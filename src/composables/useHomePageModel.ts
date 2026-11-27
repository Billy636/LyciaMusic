import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import type { Song } from '../types';

import { useHomeArtistAlbums } from './useHomeArtistAlbums';
import { useHomeBatchActions } from './useHomeBatchActions';
import { useHomeFolderManagement } from './useHomeFolderManagement';
import { useHomeNavigation } from './useHomeNavigation';
import { useHomePlaylistRename } from './useHomePlaylistRename';
import { useScopedBatchSelection } from './useScopedBatchSelection';

import { useHomeViewState } from './useHomeViewState';
import { usePlayerViewState } from './usePlayerViewState';
import { useSongContextActions } from './useSongContextActions';
import { useSongDrag } from './useSongDrag';
import { useToast } from './toast';
import { useAddToPlaylistDialog } from '../features/collections/addToPlaylistDialog';
import { useLibraryCollections } from '../features/collections/useLibraryCollections';
import { useLibraryRuntimeActions } from '../features/library/useLibraryRuntimeActions';
import { usePlayerLibraryView } from '../features/library/usePlayerLibraryView';
import { useFolderSongScope } from '../features/library/useFolderSongScope';
import { usePlaybackController } from '../features/playback/usePlaybackController';
import { useLibraryStore } from '../features/library/store';
import { useLibrarySongResolver } from './useLibrarySongResolver';
import { useLibraryAllSongPathCache } from './useLibraryAllSongPathCache';
import { useLibraryFolderSongPathCache } from './useLibraryFolderSongPathCache';

export function useHomePageModel() {
  const route = useRoute();
  const router = useRouter();
  const { openHomeAlbum } = useHomeNavigation(router);
  const { showToast } = useToast();
  const { openAddToPlaylistDialog } = useAddToPlaylistDialog();

  const libraryStore = useLibraryStore();
  const {
    canonicalSongPaths,
    sourceSongPaths,
    albumCatalog,
    albumSortMode,
  } = storeToRefs(libraryStore);

  const {
    currentViewMode,
    localSortMode,
    folderSortMode,
    activeRootPath,
    currentFolderFilter,
    filterCondition,
    currentArtistBrowseMode,
  } = usePlayerViewState();
  const {
    displaySongList,
    currentViewSongPaths,
    librarySongs,
    folderTree,
    searchQuery,
  } = usePlayerLibraryView();
  const { playSong } = usePlaybackController();
  const { loadSong } = useLibrarySongResolver();
  const { loadAllViewSongPaths } = useLibraryAllSongPathCache();
  const { loadFolderViewSongPaths } = useLibraryFolderSongPathCache();
  const {
    moveFilesToFolder,
    refreshAllFolders,
    deleteFromDisk,
    addLibraryFolder,
    createFolder,
    deleteFolder,
    expandFolderPath,
    ensureFolderChildrenLoaded,
    fetchFolderTree,
    removeLibraryFolderLinked,
    refreshFolder,
  } = useLibraryRuntimeActions();
  const {
    createPlaylist,
    favoritePaths,
    removeFromHistory,
    playlists,
  } = useLibraryCollections();
  const isManagementMode = ref(false);
  const songTableRef = ref<any>(null);
  const setSongTableRef = (instance: any | null) => {
    songTableRef.value = instance;
  };

  const {
    localViewMode,
    localFilterCondition,
    artistActiveTab,
    genreActiveTab,
    viewTransitionKey: baseViewTransitionKey,
  } = useHomeViewState({
    currentViewMode,
    filterCondition,
    isManagementMode,
  });

  const viewTransitionKey = computed(() => localViewMode.value === 'artist'
    ? `${baseViewTransitionKey.value}:${currentArtistBrowseMode.value}`
    : baseViewTransitionKey.value);

  const localSongList = computed(() => displaySongList.value);
  const localSongPaths = computed(() => currentViewSongPaths.value);
  const selectedAlbumSong = computed<Song | null>(() => {
    const loadedSong = localSongList.value[0];
    if (loadedSong) return loadedSong;
    const album = albumCatalog.value.find(item => item.key === filterCondition.value);
    if (!album) return null;
    return {
      path: album.firstSongPath,
      name: album.name,
      title: album.name,
      artist: album.artist,
      artist_names: album.artist ? [album.artist] : [],
      effective_artist_names: album.artist ? [album.artist] : [],
      album: album.name,
      album_artist: album.artist,
      album_key: album.key,
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: 0,
    };
  });
  const { includeSubfolders } = useFolderSongScope();
  const batchSelectionScopeKey = computed(() =>
    [
      route.path,
      currentViewMode.value,
      filterCondition.value,
      currentViewMode.value === 'artist' ? currentArtistBrowseMode.value : '',
      currentFolderFilter.value,
      currentViewMode.value === 'folder' && includeSubfolders.value,
    ].join('::'),
  );
  const {
    isBatchMode,
    selectedPaths,
    clearSelection,
  } = useScopedBatchSelection(batchSelectionScopeKey);

  const {
    showContextMenu,
    contextMenuX,
    contextMenuY,
    contextMenuTargetSong,
    showSongPhysicalDeleteConfirm,
    songToPhysicalDelete,
    handleContextMenu,
    handleSongPhysicalDelete,
    executeSongPhysicalDelete,
  } = useSongContextActions({
    isBatchMode,
    deleteFromDisk,
  });

  const {
    showMoveToFolderModal,
    pendingMovePaths,
    isMovingSongs,
    requestSongDrop,
    showConfirm,
    confirmType,
    confirmTitle,
    confirmButtonText,
    confirmMessage,
    requestBatchDelete,
    handleFolderBatchDelete,
    executeConfirmAction,
    handleBatchMove,
    confirmBatchMove,
    openConfirm,
  } = useHomeBatchActions({
    currentViewMode,
    filterCondition,
    selectedPaths,
    isBatchMode,
    isManagementMode,
    selectionScope: batchSelectionScopeKey,
    canonicalSongPaths,
    sourceSongPaths,
    favoritePaths,
    playlists,
    moveFilesToFolder,
    removeFromHistory,
    showToast,
    getRoutePath: () => route.path,
  });

  const { handleTableDragStart } = useSongDrag(
    localSongList,
    isBatchMode,
    selectedPaths,
    songTableRef,
    localSongPaths,
    {
      canDropToFolder: () => currentViewMode.value === 'folder' && isManagementMode.value && !isMovingSongs.value,
      onDropToFolder: requestSongDrop,
      expandFolder: async path => {
        await ensureFolderChildrenLoaded(path);
        await expandFolderPath(path);
      },
    },
  );

  const {
    showCreateFolderModal,
    showFolderDeleteConfirm,
    folderToDeletePath,
    handleActiveRootChange,
    confirmCreateFolder,
    executeDeleteFolder,
    handleAddFolder,
    handleRootCreateFolderRequest,
    handleRootDeleteFolderRequest,
    handleRefreshFolder,
    handleRemoveFolderWithConfirm,
  } = useHomeFolderManagement({
    isManagementMode,
    activeRootPath,
    currentFolderFilter,
    libraryHierarchy: folderTree,
    sourceSongPaths,
    refreshFolder,
    fetchFolderTree,
    createFolder,
    deleteFolder,
    expandFolderPath,
    addLibraryFolder,
    removeLibraryFolderLinked,
    showToast,
    openConfirm,
  });


  const {
    showRenameModal,
    renameInitialValue,
    handleRenamePlaylist,
    confirmRename,
  } = useHomePlaylistRename({
    currentViewMode,
    filterCondition,
    playlists,
    showToast,
  });

  const playlistDetail = computed(() => {
    if (localViewMode.value !== 'playlist') {
      return null;
    }

    const playlist = playlists.value.find(item => item.id === localFilterCondition.value);
    if (!playlist) {
      return null;
    }

    return {
      name: playlist.name,
      date: (playlist as any).createdAt || '',
    };
  });

  const { artistAlbumList } = useHomeArtistAlbums({
    localFilterCondition,
    filterCondition,
    currentArtistBrowseMode,
    librarySongs,
    albumSortMode,
  });

  const handlePlayAll = async () => {
    const song = await loadSong(localSongPaths.value[0] ?? '');
    if (song) {
      await playSong(song);
    }
  };

  const handlePlaySong = (song: Song) => {
    const shouldInsertAfterCurrent =
      searchQuery.value.trim().length > 0 &&
      ['all', 'artist', 'album', 'folder', 'genre'].includes(currentViewMode.value);

    void playSong(song, shouldInsertAfterCurrent ? { insertAfterCurrent: true } : undefined);
  };

  const selectAllPaths = ref<string[]>([]);
  const isSelectingAll = ref(false);
  const canCancelSelectAll = computed(() =>
    isSelectingAll.value || (
      selectAllPaths.value.length > 0 &&
      selectAllPaths.value.every(path => selectedPaths.value.has(path))
    ),
  );

  watch([batchSelectionScopeKey, isBatchMode, searchQuery], () => {
    selectAllPaths.value = [];
  }, { flush: 'sync' });

  let selectAllRequest = 0;
  watch([batchSelectionScopeKey, isBatchMode, searchQuery, localSortMode, folderSortMode, selectedPaths], () => {
    selectAllRequest++;
    isSelectingAll.value = false;
  }, { flush: 'sync' });

  const handleSelectAll = async () => {
    if (!isBatchMode.value) return;
    if (canCancelSelectAll.value) {
      clearSelection();
      return;
    }

    const request = ++selectAllRequest;
    const query = searchQuery.value;
    const sortMode = localSortMode.value;

    try {
      let paths = localSongPaths.value;
      if (currentViewMode.value === 'all' && query.trim() && sortMode !== 'custom') {
        isSelectingAll.value = true;
        paths = await loadAllViewSongPaths({ query, artistFilter: '', albumFilter: '', sortMode });
      } else if (currentViewMode.value === 'folder' && currentFolderFilter.value && folderSortMode.value !== 'custom') {
        isSelectingAll.value = true;
        paths = await loadFolderViewSongPaths({
          folderPath: currentFolderFilter.value,
          query,
          sortMode: folderSortMode.value,
          includeSubfolders: includeSubfolders.value,
        });
      }
      if (request !== selectAllRequest) return;
      selectAllPaths.value = paths;
      selectedPaths.value = new Set(paths);
    } catch {
      if (request === selectAllRequest) {
        isSelectingAll.value = false;
        showToast('全选失败，请稍后重试', 'error');
      }
    }
  };

  const handleBatchPlay = async () => {
    const firstSelectedPath = localSongPaths.value.find(path => selectedPaths.value.has(path));
    const song = await loadSong(firstSelectedPath ?? '');
    if (song) {
      await playSong(song);
    }
  };

  const handleAddToPlaylistRequest = () => {
    const songPaths = isBatchMode.value
      ? Array.from(selectedPaths.value)
      : (contextMenuTargetSong.value ? [contextMenuTargetSong.value.path] : []);

    openAddToPlaylistDialog(songPaths, {
      onAdded: () => {
        if (isBatchMode.value) {
          isBatchMode.value = false;
        }
      },
    });
  };

  const handleRefreshAll = async () => {
    try {
      const summary = await refreshAllFolders();
      if (summary && typeof summary === 'object' && 'removedCount' in summary) {
        const removedCount = Number(summary.removedCount) || 0;
        showToast(
          removedCount > 0
            ? `刷新成功，检测到少了 ${removedCount} 首歌曲`
            : '刷新成功',
          'success',
        );
        return;
      }

      showToast('刷新成功', 'success');
    } catch (error: any) {
      showToast(`刷新失败: ${error?.message || error}`, 'error');
    }
  };

  const handleRootCreatePlaylistRequest = async (folderPath: string, folderName: string) => {
    try {
      // Query all paths: song details may only be loaded for the visible rows.
      const songPaths = await loadFolderViewSongPaths({
        folderPath,
        sortMode: 'title',
        includeSubfolders: false,
      });
      if (songPaths.length === 0) {
        showToast('该文件夹下没有可用于创建歌单的歌曲', 'info');
        return;
      }

      createPlaylist(folderName, songPaths);
      showToast(`已根据文件夹创建歌单，共 ${songPaths.length} 首歌曲`, 'success');
    } catch (error) {
      showToast(`创建歌单失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  };

  const handleArtistAlbumClick = (albumKey: string) => {
    void openHomeAlbum(albumKey);
  };

  return {
    viewTransitionKey,
    localViewMode,
    isBatchMode,
    isManagementMode,
    activeRootPath,
    selectedPaths,
    folderTree,
    currentFolderFilter,
    playlistDetail,
    localSongList,
    localSongPaths,
    artistActiveTab,
    genreActiveTab,
    localFilterCondition,
    selectedAlbumSong,
    artistAlbumList,
    songTableRef,
    setSongTableRef,
    handlePlayAll,
    handleBatchPlay,
    handleSelectAll,
    canCancelSelectAll,
    handleAddToPlaylistRequest,
    requestBatchDelete,
    handleFolderBatchDelete,
    handleBatchMove,
    handleRootCreatePlaylistRequest,
    handleAddFolder,
    handleRefreshFolder,
    handleRemoveFolderWithConfirm,
    handleRootCreateFolderRequest,
    handleRootDeleteFolderRequest,
    handleActiveRootChange,
    handleRenamePlaylist,
    handleRefreshAll,
    playSong: handlePlaySong,
    handleContextMenu,
    handleTableDragStart,
    handleArtistAlbumClick,
    showMoveToFolderModal,
    pendingMovePaths,
    isMovingSongs,
    confirmBatchMove,
    showContextMenu,
    contextMenuX,
    contextMenuY,
    contextMenuTargetSong,
    showConfirm,
    confirmType,
    confirmTitle,
    confirmMessage,
    confirmButtonText,
    executeConfirmAction,
    showSongPhysicalDeleteConfirm,
    songToPhysicalDelete,
    handleSongPhysicalDelete,
    executeSongPhysicalDelete,
    showFolderDeleteConfirm,
    folderToDeletePath,
    executeDeleteFolder,
    showCreateFolderModal,
    confirmCreateFolder,
    showRenameModal,
    renameInitialValue,
    confirmRename,
  };
}
