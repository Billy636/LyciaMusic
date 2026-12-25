import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';

import { tauriInvoke } from '../../services/tauri/invoke';
import type {
  Song,
} from '../../types';
import {
  type AlbumListItem,
  type ArtistListItem,
} from './playerLibraryViewShared';

interface UseLibraryCollectionSelectorsOptions {
  canonicalSongPaths: Ref<string[]>;
  favoritePaths: Ref<string[]>;
  songLookup: ComputedRef<Map<string, Song>>;
}

export function useLibraryCollectionSelectors({
  canonicalSongPaths,
  favoritePaths,
  songLookup,
}: UseLibraryCollectionSelectorsOptions) {
  const favArtistList = ref<ArtistListItem[]>([]);
  const favAlbumList = ref<AlbumListItem[]>([]);
  let favoriteArtistRequestId = 0;
  let favoriteAlbumRequestId = 0;

  const favoriteSongPaths = computed(() => {
    const favoritePathSet = new Set(favoritePaths.value);
    return canonicalSongPaths.value.filter(path => favoritePathSet.has(path));
  });

  const favoriteSongList = computed(() =>
    favoriteSongPaths.value
      .map(path => songLookup.value.get(path))
      .filter((song): song is Song => !!song),
  );

  watch(
    favoriteSongPaths,
    async (paths) => {
      const requestId = ++favoriteArtistRequestId;

      if (paths.length === 0) {
        favArtistList.value = [];
        return;
      }

      try {
        const result = await tauriInvoke('get_favorite_artist_catalog', {
          favoritePaths: paths,
        });

        if (requestId !== favoriteArtistRequestId) {
          return;
        }

        favArtistList.value = result;
      } catch {
        if (requestId !== favoriteArtistRequestId) {
          return;
        }

        favArtistList.value = [];
      }
    },
    { immediate: true },
  );

  watch(
    favoriteSongPaths,
    async (paths) => {
      const requestId = ++favoriteAlbumRequestId;

      if (paths.length === 0) {
        favAlbumList.value = [];
        return;
      }

      try {
        const result = await tauriInvoke('get_favorite_album_catalog', {
          favoritePaths: paths,
        });

        if (requestId !== favoriteAlbumRequestId) {
          return;
        }

        favAlbumList.value = result;
      } catch {
        if (requestId !== favoriteAlbumRequestId) {
          return;
        }

        favAlbumList.value = [];
      }
    },
    { immediate: true },
  );

  return {
    favoriteSongPaths,
    favoriteSongList,
    favArtistList,
    favAlbumList,
  };
}
