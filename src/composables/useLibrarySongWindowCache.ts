import { computed, shallowRef } from 'vue';

import { extendsSearchPage } from '../features/library/searchPages';
import { tauriInvoke } from '../services/tauri/invoke';
import type { LibrarySong } from '../types';
import { resolveSongPageCachePolicy } from '../utils/songPageCachePolicy';

interface EnsureSongWindowOptions {
  paths: string[];
  start: number;
  end: number;
  viewportHeight: number;
  rowHeight: number;
  scrollVelocityPxPerSecond?: number;
  memoryBudgetBytes?: number;
}

export function useLibrarySongWindowCache() {
  const songsByIndex = shallowRef(new Map<number, LibrarySong>());
  const loadedPageCount = shallowRef(0);
  const lastError = shallowRef<unknown>(null);
  const loadedPages = new Set<number>();
  const pageLastAccess = new Map<number, number>();
  const inFlightPages = new Map<number, Promise<void>>();

  let activePaths: string[] | null = null;
  let activePageSize = 0;
  let protectedPages = new Set<number>();
  let maxCachedPages = 0;
  let accessSequence = 0;

  const reset = (paths: string[] | null = null, pageSize = 0) => {
    protectedPages.clear();
    activePaths = paths;
    activePageSize = pageSize;
    songsByIndex.value = new Map();
    loadedPages.clear();
    pageLastAccess.clear();
    inFlightPages.clear();
    loadedPageCount.value = 0;
    lastError.value = null;
  };

  const removePage = (pageIndex: number) => {
    inFlightPages.delete(pageIndex);
    pageLastAccess.delete(pageIndex);
    if (!loadedPages.delete(pageIndex)) {
      return;
    }
    const firstIndex = pageIndex * activePageSize;
    const nextSongs = new Map(songsByIndex.value);
    for (let index = firstIndex; index < firstIndex + activePageSize; index += 1) {
      nextSongs.delete(index);
    }
    songsByIndex.value = nextSongs;
    loadedPageCount.value = loadedPages.size;
  };

  const prunePages = () => {
    if (loadedPages.size <= maxCachedPages) {
      return;
    }

    const evictionCandidates = Array.from(loadedPages)
      .filter(pageIndex => !protectedPages.has(pageIndex))
      .sort((left, right) => (pageLastAccess.get(left) ?? 0) - (pageLastAccess.get(right) ?? 0));

    while (loadedPages.size > maxCachedPages && evictionCandidates.length > 0) {
      removePage(evictionCandidates.shift()!);
    }
  };

  const loadPage = (pageIndex: number, paths: string[]) => {
    pageLastAccess.set(pageIndex, ++accessSequence);
    if (loadedPages.has(pageIndex)) {
      return Promise.resolve();
    }

    const existingRequest = inFlightPages.get(pageIndex);
    if (existingRequest) {
      return existingRequest;
    }

    const offset = pageIndex * activePageSize;
    const pagePaths = paths.slice(offset, offset + activePageSize);
    if (pagePaths.length === 0) {
      return Promise.resolve();
    }

    const request = tauriInvoke('get_library_songs_by_paths', { paths: pagePaths })
      .then((songs) => {
        if (inFlightPages.get(pageIndex) !== request) {
          return;
        }

        const songsByPath = new Map(songs.map(song => [song.path, song] as const));
        const nextSongs = new Map(songsByIndex.value);
        pagePaths.forEach((path, relativeIndex) => {
          const song = songsByPath.get(path);
          if (song) {
            nextSongs.set(offset + relativeIndex, song);
          }
        });
        songsByIndex.value = nextSongs;
        loadedPages.add(pageIndex);
        loadedPageCount.value = loadedPages.size;
        lastError.value = null;
        // A previous viewport can finish after the current one. Always use
        // the latest window and budget, even if scrolling has already stopped.
        prunePages();
      })
      .catch((error) => {
        if (inFlightPages.get(pageIndex) === request) {
          pageLastAccess.delete(pageIndex);
          lastError.value = error;
        }
      })
      .finally(() => {
        if (inFlightPages.get(pageIndex) === request) {
          inFlightPages.delete(pageIndex);
        }
      });

    inFlightPages.set(pageIndex, request);
    return request;
  };

  const ensureWindow = async ({
    paths,
    start,
    end,
    viewportHeight,
    rowHeight,
    scrollVelocityPxPerSecond = 0,
    memoryBudgetBytes,
  }: EnsureSongWindowOptions) => {
    const policy = resolveSongPageCachePolicy({
      librarySize: paths.length,
      viewportHeight,
      rowHeight,
      scrollVelocityPxPerSecond,
      memoryBudgetBytes,
    });

    if (activePaths !== paths || activePageSize !== policy.pageSize) {
      if (activePaths && activePageSize === policy.pageSize && extendsSearchPage(activePaths, paths)) {
        // An old partial last page no longer covers all of its indices.
        if (activePaths.length % activePageSize) removePage(Math.floor(activePaths.length / activePageSize));
        activePaths = paths;
      } else {
        reset(paths, policy.pageSize);
      }
    }
    if (paths.length === 0 || policy.pageSize === 0) {
      return;
    }

    const firstVisiblePage = Math.floor(Math.max(0, start) / policy.pageSize);
    const lastVisiblePage = Math.floor(Math.max(start, end - 1) / policy.pageSize);
    const lastLibraryPage = Math.max(0, Math.ceil(paths.length / policy.pageSize) - 1);
    const firstRequestedPage = Math.max(0, firstVisiblePage - policy.prefetchPages);
    const lastRequestedPage = Math.min(lastLibraryPage, lastVisiblePage + policy.prefetchPages);
    maxCachedPages = policy.maxCachedPages;
    protectedPages = new Set<number>();
    const requests: Promise<void>[] = [];

    for (let pageIndex = firstRequestedPage; pageIndex <= lastRequestedPage; pageIndex += 1) {
      protectedPages.add(pageIndex);
      requests.push(loadPage(pageIndex, paths));
    }

    prunePages();
    await Promise.all(requests);
  };

  return {
    ensureWindow,
    getSongAt: (index: number) => songsByIndex.value.get(index),
    clearSongWindowCache: () => reset(),
    cachedSongCount: computed(() => songsByIndex.value.size),
    loadedPageCount: computed(() => loadedPageCount.value),
    lastError: computed(() => lastError.value),
  };
}
