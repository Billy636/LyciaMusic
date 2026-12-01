import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { usePlaylistSort } from '../features/collections/usePlaylistSort';
import { useLibraryStore } from '../features/library/store';
import { usePlayerLibraryView } from '../features/library/usePlayerLibraryView';
import { useNavigationStore } from '../shared/stores/navigation';
import { useToast } from './toast';

export function useSongSelectAll(isBatchMode: Ref<boolean>, selectedPaths: Ref<Set<string>>, scopeKey: Ref<string>) {
  const { searchQuery, currentViewSongPaths, hasMoreCurrentSearchResults, loadCompleteCurrentViewSongPaths } = usePlayerLibraryView();
  const navigation = useNavigationStore();
  const library = useLibraryStore();
  const { playlistSortMode } = usePlaylistSort();
  const { showToast } = useToast();
  const completePaths = shallowRef<string[] | null>(null);
  const loading = ref(false);
  let requestId = 0;

  const canCancelSelectAll = computed(() => {
    if (loading.value) return true;
    const paths = hasMoreCurrentSearchResults.value ? completePaths.value : currentViewSongPaths.value;
    return !!paths?.length && selectedPaths.value.size > 0 && paths.every(path => selectedPaths.value.has(path));
  });

  const cancelRequest = () => {
    requestId++;
    loading.value = false;
  };
  watch([scopeKey, searchQuery, () => navigation.searchRevision], () => {
    cancelRequest();
    completePaths.value = null;
    if (selectedPaths.value.size) selectedPaths.value = new Set();
  }, { flush: 'sync' });
  watch([isBatchMode, () => library.libraryDataVersion], () => {
    cancelRequest();
    completePaths.value = null;
  }, { flush: 'sync' });
  watch([
    selectedPaths, () => selectedPaths.value.size,
    () => library.localSortMode, () => library.folderSortMode, () => library.albumDetailSortMode, playlistSortMode,
  ], cancelRequest, { flush: 'sync' });
  onScopeDispose(cancelRequest);

  const handleSelectAll = async () => {
    if (!isBatchMode.value) return;
    if (canCancelSelectAll.value) {
      cancelRequest();
      selectedPaths.value = new Set();
      return;
    }

    const request = ++requestId;
    loading.value = true;
    try {
      const paths = await loadCompleteCurrentViewSongPaths();
      if (request !== requestId) return;
      completePaths.value = paths;
      selectedPaths.value = new Set(paths);
    } catch {
      if (request === requestId) showToast('全选失败，请稍后重试', 'error');
    } finally {
      if (request === requestId) loading.value = false;
    }
  };

  return { canCancelSelectAll, handleSelectAll };
}
