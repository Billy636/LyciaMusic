import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import { useLibraryStore } from './store';
import { appendSearchPage } from './searchPages';
import { useFolderSongScope } from './useFolderSongScope';
import { storeToRefs } from 'pinia';
import { useNavigationStore } from '../../shared/stores/navigation';
import { tauriInvoke } from '../../services/tauri/invoke';

import {
  isStaleLibraryPathRequestError,
  useLibraryAllSongPathCache,
} from '../../composables/useLibraryAllSongPathCache';
import { useLibraryCollectionSongPathCache } from '../../composables/useLibraryCollectionSongPathCache';
import { useLibraryDetailSongPathCache } from '../../composables/useLibraryDetailSongPathCache';
import { useLibraryFolderSongPathCache } from '../../composables/useLibraryFolderSongPathCache';
import type { AlbumDetailSortMode, FolderSortMode, LocalSortMode, PlaylistSortMode } from '../../services/storage/playerStorage';
import type { HistoryItem, Playlist, Song } from '../../types';
import { isProfilingEnabled } from '../../utils/profiling';
import {
  compareSongPathsByTrackNumber,
  getSongArtistSearchText,
  sortSongPathsByArtist,
} from './playerLibraryViewShared';

interface UseLibraryCurrentViewSongsOptions {
  canonicalSongPaths: Ref<string[]>;
  playlists: Ref<Playlist[]>;
  recentSongs: Ref<HistoryItem[]>;
  songLookup: ComputedRef<Map<string, Song>>;
  favoriteSongPaths: ComputedRef<string[]>;
  currentFolderSongPaths: ComputedRef<string[]>;
  currentViewMode: Ref<string>;
  searchQuery: Ref<string>;
  localMusicTab: Ref<'default' | 'artist' | 'album'>;
  currentArtistFilter: Ref<string>;
  currentAlbumFilter: Ref<string>;
  currentFolderFilter: Ref<string>;
  filterCondition: Ref<string>;
  favTab: Ref<'songs' | 'artists' | 'albums'>;
  favDetailFilter: Ref<{ type: 'artist' | 'album'; name: string } | null>;
  folderSortMode: Ref<FolderSortMode>;
  localSortMode: Ref<LocalSortMode>;
  albumDetailSortMode: Ref<AlbumDetailSortMode>;
  localCustomOrder: Ref<string[]>;
  playlistSortMode: Ref<PlaylistSortMode>;
  debugOwnerId?: number;
}

export function useLibraryCurrentViewSongs({
  canonicalSongPaths,
  playlists,
  recentSongs,
  songLookup,
  favoriteSongPaths,
  currentFolderSongPaths,
  currentViewMode,
  searchQuery,
  localMusicTab,
  currentArtistFilter,
  currentAlbumFilter,
  currentFolderFilter,
  filterCondition,
  favTab,
  favDetailFilter,
  folderSortMode,
  localSortMode,
  albumDetailSortMode,
  localCustomOrder,
  playlistSortMode,
  debugOwnerId = 0,
}: UseLibraryCurrentViewSongsOptions) {
  const libraryStore = useLibraryStore();
  const { includeSubfolders } = useFolderSongScope(currentFolderFilter);
  const { searchRevision, currentArtistBrowseMode, recentTab } = storeToRefs(useNavigationStore());

  const { loadAllViewSongPaths } = useLibraryAllSongPathCache();
  const { loadFavoriteSongPaths, loadRecentSongPaths } = useLibraryCollectionSongPathCache();
  const { loadAlbumSongPaths, loadGenreSongPaths } = useLibraryDetailSongPathCache();
  const { loadFolderViewSongPaths, libraryFolderSongPathCacheVersion } = useLibraryFolderSongPathCache();
  const allViewSongPaths = ref<string[]>([]);
  const allSearchTotal = ref(0);
  const allSearchLoadingMore = ref(false);
  const activeAllSearchKey = ref('');
  const favoriteViewSongPaths = ref<string[]>([]);
  const recentViewSongPaths = ref<string[]>([]);
  const folderViewSongPaths = ref<string[]>([]);
  const playlistViewSongPaths = ref<string[]>([]);
  const detailViewSongPaths = ref<string[]>([]);
  const genreViewSongPaths = ref<string[]>([]);
  const favoriteSearchHasMore = ref(false);
  const folderSearchHasMore = ref(false);
  const playlistSearchHasMore = ref(false);
  const detailSearchHasMore = ref(false);
  let loadingMoreFor: string[] | undefined;
  let allViewRequestId = 0;
  let favoriteViewRequestId = 0;
  let recentViewRequestId = 0;
  let folderViewRequestId = 0;
  let playlistViewRequestId = 0;
  let detailViewRequestId = 0;
  let genreViewRequestId = 0;
  const canonicalPathSet = computed(() => new Set(canonicalSongPaths.value));
  const isWholeLibrary = computed(() => !searchQuery.value.trim()
    && !(localMusicTab.value === 'artist' && currentArtistFilter.value)
    && !(localMusicTab.value === 'album' && currentAlbumFilter.value));
  const currentPlaylistPaths = computed(() => playlists.value.find(item => item.id === filterCondition.value)
    ?.songPaths.filter(path => canonicalPathSet.value.has(path)) ?? []);

  const loadCompletePlaylistPaths = async (paths: string[], query: string, sortMode: PlaylistSortMode) => {
    const matches = await loadFavoriteSongPaths({
      favoritePaths: paths, query, sortMode: sortMode === 'custom' ? 'title' : sortMode,
    });
    if (sortMode !== 'custom') return matches;
    const matchedPaths = new Set(matches);
    return paths.filter(path => matchedPaths.has(path));
  };

  watch(
    [
      currentViewMode,
      searchQuery,
      localMusicTab,
      currentArtistFilter,
      currentAlbumFilter,
      localSortMode,
      canonicalSongPaths,
      searchRevision,
      () => libraryStore.syncingSongPaths,
    ],
    async ([viewMode, query, musicTab, artistFilter, albumFilter, sortMode]) => {
      const requestId = ++allViewRequestId;
      allSearchLoadingMore.value = false;
      const profileStart = isProfilingEnabled() ? performance.now() : 0;

      if (isProfilingEnabled()) {
        console.log(
          `[Profiling] useLibraryCurrentViewSongs#${debugOwnerId} all-view watcher#${requestId} start (view: ${viewMode}, sort: ${sortMode}, query: ${query ? 'yes' : 'no'}, canonical paths: ${canonicalSongPaths.value.length})`,
        );
      }

      if (viewMode !== 'all') {
        // Retain the last ordering for an immediate return from artist details.
        activeAllSearchKey.value = '';
        if (isProfilingEnabled()) {
          console.log(
            `[Profiling] useLibraryCurrentViewSongs#${debugOwnerId} all-view watcher#${requestId} skipped in ${(performance.now() - profileStart).toFixed(2)}ms`,
          );
        }
        return;
      }

      if (canonicalSongPaths.value.length === 0) {
        allViewSongPaths.value = [];
        activeAllSearchKey.value = '';
        allSearchTotal.value = 0;
        return;
      }

      const nextQueryKey = `${musicTab}\u0001${artistFilter}\u0001${albumFilter}\u0001${sortMode}\u0001${query}`;

      // 查询/过滤条件变化时保留旧结果渲染，直到新结果到达（实时输入时不闪烁）；
      // 过期响应由 requestId 与 activeAllSearchKey 双守卫拦截，不会错误落地
      if (query.trim() && sortMode !== 'custom') {
        activeAllSearchKey.value = nextQueryKey;
        // Keep old rows visible but do not paginate them under the new filter.
        allSearchLoadingMore.value = true;
        try {
          const page = await tauriInvoke('get_library_song_path_page_for_all_view', {
            query,
            artistFilter: musicTab === 'artist' ? artistFilter : '',
            albumFilter: musicTab === 'album' ? albumFilter : '',
            sortMode,
            offset: 0,
            limit: 256,
          });
          if (requestId === allViewRequestId && activeAllSearchKey.value === nextQueryKey) {
            allViewSongPaths.value = page.paths;
            allSearchTotal.value = page.total;
          }
        } catch {
          if (requestId === allViewRequestId) {
            allViewSongPaths.value = [];
            allSearchTotal.value = 0;
          }
        } finally {
          if (requestId === allViewRequestId) allSearchLoadingMore.value = false;
        }
        return;
      }

      activeAllSearchKey.value = '';
      allSearchTotal.value = 0;

      // Render the live path list while batches arrive. The sync flag changes
      // even when the last batch and final snapshot have identical paths.
      if (libraryStore.syncingSongPaths && isWholeLibrary.value) return;

      const loadCurrentAllViewPaths = () => loadAllViewSongPaths({
        query,
        artistFilter: musicTab === 'artist' ? artistFilter : '',
        albumFilter: musicTab === 'album' ? albumFilter : '',
        sortMode: sortMode === 'custom' ? 'title' : sortMode,
      });

      try {
        const paths = await loadCurrentAllViewPaths();

        if (requestId !== allViewRequestId) {
          return;
        }

        allViewSongPaths.value = paths;
        if (isProfilingEnabled()) {
          console.log(
            `[Profiling] useLibraryCurrentViewSongs#${debugOwnerId} all-view watcher#${requestId} loaded paths in ${(performance.now() - profileStart).toFixed(2)}ms (paths: ${paths.length})`,
          );
        }
      } catch (error) {
        if (requestId !== allViewRequestId) {
          return;
        }
        if (isStaleLibraryPathRequestError(error)) {
          try {
            const paths = await loadCurrentAllViewPaths();
            if (requestId !== allViewRequestId) {
              return;
            }
            allViewSongPaths.value = paths;
            if (isProfilingEnabled()) {
              console.log(
                `[Profiling] useLibraryCurrentViewSongs#${debugOwnerId} all-view watcher#${requestId} retry loaded paths in ${(performance.now() - profileStart).toFixed(2)}ms (paths: ${paths.length})`,
              );
            }
          } catch (retryError) {
            if (requestId === allViewRequestId && !isStaleLibraryPathRequestError(retryError)) {
              allViewSongPaths.value = [];
            }
          }
          return;
        }
        allViewSongPaths.value = [];
        if (isProfilingEnabled()) {
          console.log(
            `[Profiling] useLibraryCurrentViewSongs#${debugOwnerId} all-view watcher#${requestId} failed in ${(performance.now() - profileStart).toFixed(2)}ms`,
          );
        }
      }
    },
    { immediate: true },
  );

  watch(
    [
      currentViewMode,
      favoriteSongPaths,
      searchQuery,
      favTab,
      favDetailFilter,
      localSortMode,
      canonicalSongPaths,
      searchRevision,
    ],
    async ([viewMode, paths, query, currentFavTab, detailFilter, sortMode]) => {
      const requestId = ++favoriteViewRequestId;
      favoriteSearchHasMore.value = false;

      if (viewMode !== 'favorites') {
        favoriteViewSongPaths.value = [];
        return;
      }

      const effectiveDetailFilter = currentFavTab === 'songs' ? null : detailFilter;
      if (paths.length === 0 || (currentFavTab !== 'songs' && !effectiveDetailFilter)) {
        favoriteViewSongPaths.value = [];
        return;
      }

      try {
        const resolvedDetailFilter = currentFavTab === 'songs'
          ? null
          : effectiveDetailFilter?.type === 'album'
            ? { type: 'album' as const, name: effectiveDetailFilter.name }
            : { type: 'artist' as const, name: effectiveDetailFilter!.name };
        if (query.trim() && sortMode !== 'custom') {
          const nextPaths = await tauriInvoke('get_favorite_song_paths_view', {
            favoritePaths: paths,
            query,
            sortMode,
            detailFilterType: resolvedDetailFilter?.type,
            detailFilterValue: resolvedDetailFilter?.name,
            offset: 0,
            limit: 256,
          });
          if (requestId === favoriteViewRequestId) {
            favoriteViewSongPaths.value = nextPaths;
            favoriteSearchHasMore.value = nextPaths.length === 256;
          }
          return;
        }
        const nextPaths = await loadFavoriteSongPaths({
          favoritePaths: paths,
          query,
          sortMode: sortMode === 'custom' ? 'title' : sortMode,
          detailFilter: resolvedDetailFilter,
        });

        if (requestId !== favoriteViewRequestId) {
          return;
        }

        favoriteViewSongPaths.value = nextPaths;
      } catch {
        if (requestId !== favoriteViewRequestId) {
          return;
        }

        favoriteViewSongPaths.value = [];
      }
    },
    { deep: true, immediate: true },
  );

  // Recent history is capped at 200 tracks. The library sort and custom drag
  // order do not apply here, including while searching and selecting all.
  watch(
    [currentViewMode, recentTab, recentSongs, searchQuery, canonicalSongPaths, searchRevision],
    async ([viewMode, tab, items, query]) => {
      const requestId = ++recentViewRequestId;
      if (viewMode !== 'recent' || tab !== 'songs' || !items.length) {
        recentViewSongPaths.value = [];
        return;
      }
      try {
        const paths = await loadRecentSongPaths({ recentSongs: items, query });
        if (requestId === recentViewRequestId) recentViewSongPaths.value = paths;
      } catch (error) {
        if (requestId !== recentViewRequestId) return;
        recentViewSongPaths.value = [];
        console.warn('Failed to load recent tracks', error);
      }
    },
    { immediate: true },
  );

  watch(
    [
      currentViewMode,
      currentFolderFilter,
      searchQuery,
      folderSortMode,
      includeSubfolders,
      currentFolderSongPaths,
      canonicalSongPaths,
      libraryFolderSongPathCacheVersion,
      searchRevision,
    ],
    async ([viewMode, folderFilter, query, sortMode, recursive], previous) => {
      const requestId = ++folderViewRequestId;
      // Cache fills and metadata hydration can re-run this watcher for the same folder.
      // Keep its visible rows until the replacement is ready; never carry rows into another folder.
      if (viewMode !== previous?.[0] || folderFilter !== previous?.[1]) {
        folderViewSongPaths.value = [];
      }
      folderSearchHasMore.value = false;

      if (viewMode !== 'folder' || !folderFilter) {
        folderViewSongPaths.value = [];
        folderSearchHasMore.value = false;
        return;
      }

      try {
        if (query.trim() && sortMode !== 'custom') {
          const nextPaths = await tauriInvoke('get_library_song_paths_for_folder_view', {
            folderPath: folderFilter,
            includeSubfolders: recursive,
            query,
            sortMode,
            offset: 0,
            limit: 256,
          });
          if (requestId === folderViewRequestId) {
            folderViewSongPaths.value = nextPaths;
            folderSearchHasMore.value = nextPaths.length === 256;
          }
          return;
        }
        folderSearchHasMore.value = false;
        const nextPaths = await loadFolderViewSongPaths({
          folderPath: folderFilter,
          includeSubfolders: recursive,
          query,
          sortMode: sortMode === 'custom' ? 'title' : sortMode,
        });

        if (requestId !== folderViewRequestId) {
          return;
        }

        folderViewSongPaths.value = nextPaths;
      } catch {
        if (requestId !== folderViewRequestId) {
          return;
        }

        folderViewSongPaths.value = [];
      }
    },
    { immediate: true },
  );

  watch(
    [currentViewMode, playlists, filterCondition, searchQuery, playlistSortMode, canonicalSongPaths, searchRevision],
    async ([viewMode, , , query, sortMode]) => {
      const requestId = ++playlistViewRequestId;
      playlistSearchHasMore.value = false;
      if (viewMode !== 'playlist') {
        playlistViewSongPaths.value = [];
        return;
      }

      const paths = currentPlaylistPaths.value;
      if (paths.length === 0) {
        playlistViewSongPaths.value = [];
        return;
      }

      try {
        if (query.trim() && sortMode !== 'custom') {
          const resolvedPaths = await tauriInvoke('get_favorite_song_paths_view', {
            favoritePaths: paths,
            query,
            sortMode,
            offset: 0,
            limit: 256,
          });
          if (requestId === playlistViewRequestId) {
            playlistViewSongPaths.value = resolvedPaths;
            playlistSearchHasMore.value = resolvedPaths.length === 256;
          }
          return;
        }
        const resolvedPaths = await loadCompletePlaylistPaths(paths, query, sortMode);
        if (requestId === playlistViewRequestId) {
          playlistViewSongPaths.value = resolvedPaths;
        }
      } catch {
        if (requestId === playlistViewRequestId) {
          playlistViewSongPaths.value = paths;
        }
      }
    },
    { deep: true, immediate: true },
  );

  watch(
    [
      currentViewMode,
      filterCondition,
      searchQuery,
      localSortMode,
      albumDetailSortMode,
      canonicalSongPaths,
      searchRevision,
      currentArtistBrowseMode,
    ],
    async ([viewMode, filter, query, currentLocalSortMode, currentAlbumSortMode]) => {
      const requestId = ++detailViewRequestId;
      detailSearchHasMore.value = false;
      const albumArtist = viewMode === 'artist' && currentArtistBrowseMode.value === 'albumArtist';

      if (!filter || (viewMode !== 'artist' && viewMode !== 'album')) {
        detailViewSongPaths.value = [];
        return;
      }

      try {
        if (query.trim() && !(viewMode === 'artist' && currentLocalSortMode === 'custom')) {
          const sortMode = viewMode === 'artist'
            ? currentLocalSortMode === 'custom' ? 'title' : currentLocalSortMode
            : currentAlbumSortMode;
          const page = await tauriInvoke('get_library_song_path_page_for_all_view', {
            query,
            artistFilter: viewMode === 'artist' ? filter : '',
            albumFilter: viewMode === 'album' ? filter : '',
            ...(albumArtist ? { albumArtist: true } : {}),
            sortMode,
            offset: 0,
            limit: 256,
          });
          if (requestId === detailViewRequestId) {
            detailViewSongPaths.value = page.paths;
            detailSearchHasMore.value = page.paths.length < page.total;
          }
          return;
        }
        const paths = viewMode === 'artist'
          ? currentLocalSortMode === 'custom'
            ? await loadAllViewSongPaths({
                query,
                artistFilter: filter,
                sortMode: 'title',
                ...(albumArtist ? { albumArtist: true } : {}),
              })
            : await loadAllViewSongPaths({
                query,
                artistFilter: filter,
                sortMode: currentLocalSortMode,
                ...(albumArtist ? { albumArtist: true } : {}),
              })
          : currentAlbumSortMode === 'track_number' || currentAlbumSortMode === 'track_number_desc'
            ? await loadAlbumSongPaths(filter, currentAlbumSortMode)
            : await loadAllViewSongPaths({
                query,
                albumFilter: filter,
                sortMode: currentAlbumSortMode,
              });

        if (requestId !== detailViewRequestId) {
          return;
        }

        detailViewSongPaths.value = paths;
      } catch {
        if (requestId !== detailViewRequestId) {
          return;
        }

        detailViewSongPaths.value = [];
      }
    },
    { immediate: true },
  );

  watch(
    [
      currentViewMode,
      filterCondition,
      searchQuery,
      localSortMode,
      canonicalSongPaths,
      searchRevision,
      () => libraryStore.genreCatalog,
    ],
    async ([viewMode, filter, query, sortMode], previous) => {
      const requestId = ++genreViewRequestId;

      if (viewMode !== 'genre' || !filter) {
        genreViewSongPaths.value = [];
        return;
      }

      // A different selection must never briefly play or display the previous genre.
      if (filter !== previous?.[1] || viewMode !== previous?.[0]) {
        genreViewSongPaths.value = [];
      }

      try {
        const paths = await loadGenreSongPaths(filter, query, sortMode === 'custom' ? 'title' : sortMode);
        if (requestId !== genreViewRequestId) {
          return;
        }
        // 库同步窗口内过滤掉已不存在的路径，避免残留幽灵行。
        genreViewSongPaths.value = paths.filter(path => canonicalPathSet.value.has(path));
      } catch {
        if (requestId !== genreViewRequestId) {
          return;
        }
        genreViewSongPaths.value = [];
      }
    },
    { immediate: true },
  );

  const materializeSongPaths = (paths: string[]) => {
    const lookup = songLookup.value;
    const songs: Song[] = [];
    if (!lookup.size) return songs;
    for (const path of paths) {
      const song = lookup.get(path);
      if (song) songs.push(song);
    }
    return songs;
  };

  const sortSongPathsByLocalMode = (paths: string[], mode: LocalSortMode) => {
    const sortedPaths = [...paths];
    if (songLookup.value.size === 0) {
      return sortedPaths;
    }

    if (mode === 'title') {
      sortedPaths.sort((left, right) =>
        (songLookup.value.get(left)?.title || songLookup.value.get(left)?.name || '').localeCompare(
          songLookup.value.get(right)?.title || songLookup.value.get(right)?.name || '',
          'zh-CN',
        ),
      );
    } else if (mode === 'artist') {
      return sortSongPathsByArtist(paths, path => songLookup.value.get(path));
    } else if (mode === 'added_at') {
      sortedPaths.sort((left, right) =>
        (songLookup.value.get(right)?.added_at || 0) - (songLookup.value.get(left)?.added_at || 0),
      );
    } else if (mode === 'added_at_asc') {
      sortedPaths.sort((left, right) =>
        (songLookup.value.get(left)?.added_at || 0) - (songLookup.value.get(right)?.added_at || 0),
      );
    } else if (mode === 'file_modified_at') {
      sortedPaths.sort((left, right) =>
        (songLookup.value.get(right)?.file_modified_at || 0) - (songLookup.value.get(left)?.file_modified_at || 0),
      );
    } else if (mode === 'file_modified_at_asc') {
      sortedPaths.sort((left, right) =>
        (songLookup.value.get(left)?.file_modified_at || 0) - (songLookup.value.get(right)?.file_modified_at || 0),
      );
    }

    return sortedPaths;
  };

  const sortSongPathsByAlbumDetailMode = (paths: string[], mode: AlbumDetailSortMode) => {
    if (songLookup.value.size === 0) {
      return [...paths];
    }
    if (mode !== 'track_number' && mode !== 'track_number_desc') {
      return sortSongPathsByLocalMode(paths, mode as LocalSortMode);
    }

    const sortedPaths = [...paths];
    sortedPaths.sort((left, right) => {
      const result = compareSongPathsByTrackNumber(left, right, songLookup.value);
      return mode === 'track_number_desc' ? -result : result;
    });

    return sortedPaths;
  };

  const applyCustomPathOrder = (paths: string[], customOrder: string[]) => {
    const orderMap = new Map(customOrder.map((path, index) => [path, index]));
    return [...paths].sort((left, right) => {
      const leftIndex = orderMap.get(left) ?? Number.MAX_SAFE_INTEGER;
      const rightIndex = orderMap.get(right) ?? Number.MAX_SAFE_INTEGER;
      return leftIndex - rightIndex;
    });
  };

  const currentViewSongPaths = computed(() => {
    searchRevision.value;
    const profileStart = isProfilingEnabled() ? performance.now() : 0;
    const result = (() => {
    if (searchQuery.value.trim()) {
      const query = searchQuery.value.toLowerCase();

      if (currentViewMode.value === 'all' && localSortMode.value !== 'custom') {
        return allViewSongPaths.value;
      }

      const matchesQuery = (path: string) => {
        const song = songLookup.value.get(path);
        if (!song) {
          return false;
        }
        return song.name.toLowerCase().includes(query)
          || getSongArtistSearchText(song).includes(query)
          || song.album.toLowerCase().includes(query);
      };

      if (currentViewMode.value === 'favorites') {
        return localSortMode.value === 'custom'
          ? applyCustomPathOrder(favoriteViewSongPaths.value, localCustomOrder.value)
          : favoriteViewSongPaths.value;
      }

      if (currentViewMode.value === 'recent') {
        return recentViewSongPaths.value;
      }

      if (currentViewMode.value === 'all') {
        return localSortMode.value === 'custom'
          ? applyCustomPathOrder(allViewSongPaths.value, localCustomOrder.value)
          : allViewSongPaths.value;
      }

      if (currentViewMode.value === 'folder') {
        return folderSortMode.value === 'custom'
          ? applyCustomPathOrder(
              folderViewSongPaths.value,
              currentFolderSongPaths.value,
            )
          : folderViewSongPaths.value;
      }

      if (currentViewMode.value === 'artist') {
        return localSortMode.value === 'custom'
          ? applyCustomPathOrder(detailViewSongPaths.value, localCustomOrder.value)
          : detailViewSongPaths.value;
      }

      if (currentViewMode.value === 'album') {
        return detailViewSongPaths.value;
      }

      if (currentViewMode.value === 'playlist') {
        return playlistViewSongPaths.value;
      }

      if (currentViewMode.value === 'genre') {
        return genreViewSongPaths.value;
      }

      return canonicalSongPaths.value.filter(matchesQuery);
    }

    if (currentViewMode.value === 'all') {
      const sortMode = localSortMode.value;
      const canonical = canonicalSongPaths.value;
      let paths = allViewSongPaths.value;
      // For the unfiltered library, a query only determines order, never
      // membership. Avoid sorting the entire library for each scan batch.
      if (isWholeLibrary.value && (paths.length !== canonical.length || paths.some(path => !canonicalPathSet.value.has(path)))) {
        if (libraryStore.syncingSongPaths) return canonical;
        paths = sortMode === 'custom' ? canonical : sortSongPathsByLocalMode(canonical, sortMode);
      } else if (!isWholeLibrary.value) {
        paths = paths.filter(path => canonicalPathSet.value.has(path));
      }
      return sortMode === 'custom' ? applyCustomPathOrder(paths, localCustomOrder.value) : paths;
    }

    if (currentViewMode.value === 'folder') {
      if (folderSortMode.value !== 'custom') {
        return folderViewSongPaths.value;
      }

      return currentFolderSongPaths.value;
    }

    if (currentViewMode.value === 'artist') {
      // Artist grouping is ordered by the backend across the complete result.
      // The metadata window can be sparse, so sorting it again would move unloaded songs.
      return localSortMode.value === 'custom' || localSortMode.value === 'artist'
        ? detailViewSongPaths.value
        : sortSongPathsByLocalMode(detailViewSongPaths.value, localSortMode.value);
    }

    if (currentViewMode.value === 'album') {
      if (albumDetailSortMode.value === 'artist') {
        return detailViewSongPaths.value;
      }
      return sortSongPathsByAlbumDetailMode(detailViewSongPaths.value, albumDetailSortMode.value);
    }

    if (currentViewMode.value === 'genre') {
      if (!filterCondition.value) {
        return [];
      }
      // Query and ordering cover the complete genre, independent of the metadata window.
      return genreViewSongPaths.value;
    }

    if (currentViewMode.value === 'recent') {
      return recentViewSongPaths.value;
    }

    if (currentViewMode.value === 'favorites') {
      if (localSortMode.value !== 'custom') {
        return favoriteViewSongPaths.value;
      }

      return applyCustomPathOrder(favoriteViewSongPaths.value, localCustomOrder.value);
    }

    if (currentViewMode.value === 'playlist') {
      return playlistViewSongPaths.value;
    }

    return [];
    })();

    if (isProfilingEnabled()) {
      console.log(
        `[Profiling] useLibraryCurrentViewSongs#${debugOwnerId} currentViewSongPaths computed in ${(performance.now() - profileStart).toFixed(2)}ms (view: ${currentViewMode.value}, sort: ${localSortMode.value}/${folderSortMode.value}, paths: ${result.length}, canonical: ${canonicalSongPaths.value.length}, query: ${searchQuery.value.trim() ? 'yes' : 'no'})`,
      );
    }

    return result;
  });

  const currentViewSongs = computed(() => {
    const profileStart = isProfilingEnabled() ? performance.now() : 0;
    canonicalSongPaths.value;
    const paths = currentViewSongPaths.value;
    const songs = materializeSongPaths(paths);

    if (isProfilingEnabled()) {
      console.log(
        `[Profiling] useLibraryCurrentViewSongs#${debugOwnerId} currentViewSongs computed in ${(performance.now() - profileStart).toFixed(2)}ms (paths: ${paths.length}, songs: ${songs.length})`,
      );
    }

    return songs;
  });

  const loadMoreCurrentSearchResults = async () => {
    if (!searchQuery.value.trim()) {
      return;
    }

    if (currentViewMode.value === 'all') {
      if (
        localSortMode.value === 'custom'
        || allSearchLoadingMore.value
        || allViewSongPaths.value.length >= allSearchTotal.value
      ) {
        return;
      }
      const queryKey = activeAllSearchKey.value;
      const requestId = allViewRequestId;
      const offset = allViewSongPaths.value.length;
      allSearchLoadingMore.value = true;
      try {
        const page = await tauriInvoke('get_library_song_path_page_for_all_view', {
          query: searchQuery.value,
          artistFilter: localMusicTab.value === 'artist' ? currentArtistFilter.value : '',
          albumFilter: localMusicTab.value === 'album' ? currentAlbumFilter.value : '',
          sortMode: localSortMode.value,
          offset,
          limit: 256,
        });
        if (requestId === allViewRequestId && queryKey === activeAllSearchKey.value && offset === allViewSongPaths.value.length) {
          allViewSongPaths.value = appendSearchPage(allViewSongPaths.value, page.paths);
          allSearchTotal.value = page.paths.length ? page.total : offset;
        }
      } finally {
        if (requestId === allViewRequestId) {
          allSearchLoadingMore.value = false;
        }
      }
      return;
    }

    // A slow request for a previous list must not block pagination of a new one.
    const previousPaths = currentViewSongPaths.value;
    if (loadingMoreFor === previousPaths) return;
    const query = searchQuery.value;
    const viewMode = currentViewMode.value;
    loadingMoreFor = previousPaths;
    try {
      if (viewMode === 'favorites' && favoriteSearchHasMore.value && localSortMode.value !== 'custom') {
        const requestId = favoriteViewRequestId;
        const offset = favoriteViewSongPaths.value.length;
        const effectiveDetailFilter = favTab.value === 'songs' ? null : favDetailFilter.value;
        const paths = await tauriInvoke('get_favorite_song_paths_view', {
          favoritePaths: favoriteSongPaths.value,
          query,
          sortMode: localSortMode.value,
          detailFilterType: effectiveDetailFilter?.type,
          detailFilterValue: effectiveDetailFilter?.name,
          offset,
          limit: 256,
        });
        if (requestId === favoriteViewRequestId && query === searchQuery.value && viewMode === currentViewMode.value
          && offset === favoriteViewSongPaths.value.length) {
          favoriteViewSongPaths.value = appendSearchPage(favoriteViewSongPaths.value, paths);
          favoriteSearchHasMore.value = paths.length === 256;
        }
      } else if (viewMode === 'folder' && folderSearchHasMore.value && folderSortMode.value !== 'custom') {
        const requestId = folderViewRequestId;
        const folderPath = currentFolderFilter.value;
        const recursive = includeSubfolders.value;
        const offset = folderViewSongPaths.value.length;
        const paths = await tauriInvoke('get_library_song_paths_for_folder_view', {
          folderPath,
          includeSubfolders: recursive,
          query,
          sortMode: folderSortMode.value,
          offset,
          limit: 256,
        });
        if (requestId === folderViewRequestId && query === searchQuery.value && viewMode === currentViewMode.value
          && folderPath === currentFolderFilter.value && recursive === includeSubfolders.value
          && offset === folderViewSongPaths.value.length) {
          folderViewSongPaths.value = appendSearchPage(folderViewSongPaths.value, paths);
          folderSearchHasMore.value = paths.length === 256;
        }
      } else if (viewMode === 'playlist' && playlistSearchHasMore.value && playlistSortMode.value !== 'custom') {
        const requestId = playlistViewRequestId;
        const playlistId = filterCondition.value;
        const offset = playlistViewSongPaths.value.length;
        const paths = await tauriInvoke('get_favorite_song_paths_view', {
          favoritePaths: currentPlaylistPaths.value,
          query,
          sortMode: playlistSortMode.value,
          offset,
          limit: 256,
        });
        if (requestId === playlistViewRequestId && query === searchQuery.value && viewMode === currentViewMode.value
          && playlistId === filterCondition.value && offset === playlistViewSongPaths.value.length) {
          playlistViewSongPaths.value = appendSearchPage(playlistViewSongPaths.value, paths);
          playlistSearchHasMore.value = paths.length === 256;
        }
      } else if ((viewMode === 'artist' || viewMode === 'album') && detailSearchHasMore.value) {
        if (viewMode === 'artist' && localSortMode.value === 'custom') {
          return;
        }
        const requestId = detailViewRequestId;
        const filter = filterCondition.value;
        const artistMode = currentArtistBrowseMode.value;
        const offset = detailViewSongPaths.value.length;
        const page = await tauriInvoke('get_library_song_path_page_for_all_view', {
          query,
          artistFilter: viewMode === 'artist' ? filter : '',
          albumFilter: viewMode === 'album' ? filter : '',
          ...(viewMode === 'artist' && artistMode === 'albumArtist' ? { albumArtist: true } : {}),
          sortMode: viewMode === 'artist'
            ? localSortMode.value === 'custom' ? 'title' : localSortMode.value
            : albumDetailSortMode.value,
          offset,
          limit: 256,
        });
        if (requestId === detailViewRequestId && query === searchQuery.value && viewMode === currentViewMode.value
          && filter === filterCondition.value && artistMode === currentArtistBrowseMode.value
          && offset === detailViewSongPaths.value.length) {
          detailViewSongPaths.value = appendSearchPage(detailViewSongPaths.value, page.paths);
          detailSearchHasMore.value = page.paths.length > 0 && detailViewSongPaths.value.length < page.total;
        }
      }
    } finally {
      if (loadingMoreFor === previousPaths) loadingMoreFor = undefined;
    }
  };

  const hasMoreCurrentSearchResults = computed(() => {
    if (!searchQuery.value.trim()) return false;
    if (currentViewMode.value === 'all') return allViewSongPaths.value.length < allSearchTotal.value;
    if (currentViewMode.value === 'favorites') return favoriteSearchHasMore.value;
    if (currentViewMode.value === 'recent') return false;
    if (currentViewMode.value === 'folder') return folderSearchHasMore.value;
    if (currentViewMode.value === 'playlist') return playlistSearchHasMore.value;
    if (currentViewMode.value === 'artist' || currentViewMode.value === 'album') return detailSearchHasMore.value;
    return false;
  });

  // SongTable pages search results. Batch operations need the matching paths
  // without forcing those rows (or their metadata) into the rendered list.
  const loadCompleteCurrentViewSongPaths = async (): Promise<string[]> => {
    const query = searchQuery.value;
    const view = currentViewMode.value;
    const sortMode = localSortMode.value === 'custom' ? 'title' : localSortMode.value;
    const filter = filterCondition.value;
    if (view === 'playlist') {
      return loadCompletePlaylistPaths(currentPlaylistPaths.value, query, playlistSortMode.value);
    }
    if (view === 'folder') {
      const sort = folderSortMode.value;
      if (sort === 'custom' && !query.trim()) return currentFolderSongPaths.value;
      const paths = await loadFolderViewSongPaths({
        folderPath: currentFolderFilter.value, query,
        sortMode: sort === 'custom' ? 'title' : sort, includeSubfolders: includeSubfolders.value,
      });
      return sort === 'custom' ? applyCustomPathOrder(paths, currentFolderSongPaths.value) : paths;
    }
    if (view === 'album') {
      if (!filter) return [];
      const sort = albumDetailSortMode.value;
      if (sort === 'track_number' || sort === 'track_number_desc') {
        return query.trim()
          ? tauriInvoke('get_library_song_paths_for_all_view', { albumFilter: filter, query, sortMode: sort })
          : loadAlbumSongPaths(filter, sort);
      }
      return loadAllViewSongPaths({ albumFilter: filter, query, sortMode: sort });
    }

    let paths: string[];
    if (view === 'favorites') {
      const detailFilter = favTab.value === 'songs' ? null : favDetailFilter.value;
      if (favTab.value !== 'songs' && !detailFilter) return [];
      paths = await loadFavoriteSongPaths({ favoritePaths: favoriteSongPaths.value, query, sortMode, detailFilter });
    } else if (view === 'recent') {
      return recentTab.value === 'songs' ? loadRecentSongPaths({ recentSongs: recentSongs.value, query }) : [];
    } else if (view === 'artist' || view === 'all') {
      if (view === 'artist' && !filter) return [];
      paths = await loadAllViewSongPaths({
        query, sortMode,
        artistFilter: view === 'artist' ? filter : localMusicTab.value === 'artist' ? currentArtistFilter.value : '',
        albumFilter: view === 'all' && localMusicTab.value === 'album' ? currentAlbumFilter.value : '',
        albumArtist: view === 'artist' && currentArtistBrowseMode.value === 'albumArtist',
      });
      if (view === 'artist' && !query.trim()) return paths;
      if (view === 'all' && !query.trim() && localSortMode.value !== 'custom') {
        return paths.filter(path => canonicalPathSet.value.has(path));
      }
    } else {
      return currentViewSongPaths.value;
    }
    return localSortMode.value === 'custom' ? applyCustomPathOrder(paths, localCustomOrder.value) : paths;
  };

  return {
    currentViewSongPaths,
    currentViewSongs,
    loadCompleteCurrentViewSongPaths,
    loadMoreCurrentSearchResults,
    hasMoreCurrentSearchResults,
    currentSearchResultTotal: computed(() => (
      currentViewMode.value === 'all' && searchQuery.value.trim()
        ? allSearchTotal.value
        : currentViewSongPaths.value.length
    )),
  };
}
