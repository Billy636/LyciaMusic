import { ref, watch } from 'vue';
import { defineStore } from 'pinia';

import type { PlaylistSortMode } from '../../services/storage/playerStorage';
import type { HistoryItem, Playlist, Song } from '../../types';
import { useLibraryStore } from '../library/store';
import { playerStorage, playerStorageKeys } from '../../services/storage/playerStorage';
import { localStore } from '../../services/storage/localStore';
import { tauriInvoke } from '../../services/tauri/invoke';
import { isPlaylistSortMode } from './playlistSort';

const formatPlaylistDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;
};

function readPlaylistSortOverrides(): Record<string, PlaylistSortMode> {
  let stored: Record<string, unknown> | null;
  try {
    stored = playerStorage.readObject(playerStorageKeys.playlistSortOverrides);
  } catch {
    return {};
  }
  return Object.fromEntries(
    Object.entries(stored ?? {}).filter((entry): entry is [string, PlaylistSortMode] =>
      !!entry[0] && isPlaylistSortMode(entry[1])),
  );
}

export const useCollectionsStore = defineStore('collections', () => {
  const RECENT_SONG_LIMIT = 200;
  const favoritePaths = ref<string[]>([]);
  const playlists = ref<Playlist[]>([]);
  const coverRequests = new WeakMap<Playlist, symbol>();
  const initialized = ref(false);
  const recentSongs = ref<HistoryItem[]>([]);
  const playlistSortMode = ref<PlaylistSortMode>('custom');
  const playlistSortOverrides = ref(readPlaylistSortOverrides());
  watch(playlistSortOverrides, value => {
    try {
      localStore.setJson(playerStorageKeys.playlistSortOverrides, value);
    } catch {
      // Keep per-playlist sorting available for this session when storage is blocked or full.
    }
  }, { deep: true, flush: 'sync' });

  const getPlaylistSortOverride = (id: string): PlaylistSortMode | undefined =>
    Object.prototype.hasOwnProperty.call(playlistSortOverrides.value, id) ? playlistSortOverrides.value[id] : undefined;
  const setPlaylistSortOverride = (id: string, mode: PlaylistSortMode | null) => {
    if (!playlists.value.some(playlist => playlist.id === id)) return;
    if (mode === null) delete playlistSortOverrides.value[id];
    else playlistSortOverrides.value = { ...playlistSortOverrides.value, [id]: mode };
  };
  const resetPlaylistSortOverrides = () => { playlistSortOverrides.value = {}; };

  const setFavoritePaths = (paths: string[]) => {
    favoritePaths.value = paths;
  };

  const setPlaylists = (nextPlaylists: Playlist[]) => {
    playlists.value = nextPlaylists;
    initialized.value = true;
  };

  const setRecentSongs = (historyItems: HistoryItem[]) => {
    recentSongs.value = historyItems;
  };

  const createPlaylist = (name: string, initialSongs: string[] = []) => {
    if (!name.trim()) {
      return null;
    }

    const playlist: Playlist = {
      id: Date.now().toString() + Math.random().toString().slice(2),
      name,
      songPaths: [...initialSongs],
      createdAt: formatPlaylistDate(),
    };

    playlists.value.push(playlist);
    return playlist.id;
  };

  const getPlaylistById = (playlistId: string) =>
    playlists.value.find(item => item.id === playlistId);

  const discardCover = (path?: string) => {
    if (!path || playlists.value.some(playlist => playlist.customCoverPath === path)) return;
    void tauriInvoke('remove_playlist_cover', { path }).catch(error => {
      console.warn('清理歌单封面失败', error);
    });
  };

  const setPlaylistCover = async (id: string, imagePath: string | null) => {
    const playlist = getPlaylistById(id);
    if (!playlist) return false;
    const request = Symbol();
    coverRequests.set(playlist, request);
    const path = imagePath === null ? undefined : await tauriInvoke('import_playlist_cover', { imagePath });
    if (coverRequests.get(playlist) !== request || getPlaylistById(id) !== playlist) {
      discardCover(path);
      return false;
    }

    const previous = playlist.customCoverPath;
    try {
      // Publish the new path only after storage has accepted it, then retire the old file.
      localStore.setJson(playerStorageKeys.playlists, playlists.value.map(item =>
        item === playlist ? { ...item, customCoverPath: path } : item));
    } catch (error) {
      discardCover(path);
      throw error;
    }
    playlist.customCoverPath = path;
    discardCover(previous);
    return true;
  };

  const deletePlaylist = (id: string) => {
    const playlist = getPlaylistById(id);
    if (!playlist) return false;
    const remaining = playlists.value.filter(item => item.id !== id);
    if (playlist.customCoverPath) localStore.setJson(playerStorageKeys.playlists, remaining);
    delete playlistSortOverrides.value[id];
    playlists.value = remaining;
    discardCover(playlist.customCoverPath);
    return true;
  };

  const addToPlaylist = (playlistId: string, path: string) => {
    const playlist = getPlaylistById(playlistId);
    if (playlist && !playlist.importData?.linked && !playlist.songPaths.includes(path)) {
      playlist.songPaths.push(path);
      return true;
    }

    return false;
  };

  const removeFromPlaylist = (playlistId: string, path: string) => {
    const playlist = getPlaylistById(playlistId);
    if (!playlist || playlist.importData?.linked) {
      return false;
    }

    const beforeLength = playlist.songPaths.length;
    playlist.songPaths = playlist.songPaths.filter(songPath => songPath !== path);
    return beforeLength !== playlist.songPaths.length;
  };

  const addSongsToPlaylist = (playlistId: string, songPaths: string[]) => {
    const playlist = getPlaylistById(playlistId);
    if (!playlist || playlist.importData?.linked) {
      return 0;
    }

    let addedCount = 0;
    for (const path of songPaths) {
      if (!playlist.songPaths.includes(path)) {
        playlist.songPaths.push(path);
        addedCount += 1;
      }
    }

    return addedCount;
  };

  const reorderPlaylists = (from: number, to: number) => {
    const list = [...playlists.value];
    const [removed] = list.splice(from, 1);
    if (!removed) {
      return;
    }

    list.splice(to, 0, removed);
    playlists.value = list;
  };

  const getSongsFromPlaylist = (playlistId: string): Song[] => {
    const libraryStore = useLibraryStore();
    const playlist = getPlaylistById(playlistId);
    if (!playlist) {
      return [];
    }

    const songMap = new Map<string, Song>();
    libraryStore.songList.forEach(song => {
      songMap.set(song.path, song);
    });

    return playlist.songPaths
      .map(path => songMap.get(path))
      .filter((song): song is Song => !!song);
  };

  const isFavoritePath = (path: string | null | undefined) => {
    if (!path) {
      return false;
    }

    return favoritePaths.value.includes(path);
  };

  const toggleFavoritePath = (path: string) => {
    if (isFavoritePath(path)) {
      favoritePaths.value = favoritePaths.value.filter(item => item !== path);
      return false;
    }

    favoritePaths.value.push(path);
    return true;
  };

  const removeFavoritePaths = (paths: string[]) => {
    if (paths.length === 0) {
      return;
    }

    const blocked = new Set(paths);
    favoritePaths.value = favoritePaths.value.filter(path => !blocked.has(path));
  };

  const clearFavorites = () => {
    favoritePaths.value = [];
  };

  const addRecentSong = (song: Song) => {
    recentSongs.value = [
      { path: song.path, playedAt: Date.now() },
      ...recentSongs.value.filter(item => item.path !== song.path),
    ].slice(0, RECENT_SONG_LIMIT);
  };

  const removeRecentSongs = (songPaths: string[]) => {
    if (songPaths.length === 0) {
      return;
    }

    const blocked = new Set(songPaths);
    recentSongs.value = recentSongs.value.filter(item => !blocked.has(item.path));
  };

  const clearRecentSongs = () => {
    recentSongs.value = [];
  };

  return {
    initialized,
    favoritePaths,
    playlists,
    recentSongs,
    playlistSortMode,
    playlistSortOverrides,
    getPlaylistSortOverride,
    setPlaylistSortOverride,
    resetPlaylistSortOverrides,
    setFavoritePaths,
    setPlaylists,
    setRecentSongs,
    createPlaylist,
    setPlaylistCover,
    deletePlaylist,
    getPlaylistById,
    addToPlaylist,
    removeFromPlaylist,
    addSongsToPlaylist,
    reorderPlaylists,
    getSongsFromPlaylist,
    isFavoritePath,
    toggleFavoritePath,
    removeFavoritePaths,
    clearFavorites,
    addRecentSong,
    removeRecentSongs,
    clearRecentSongs,
  };
});
