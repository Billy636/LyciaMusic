import { watch } from 'vue';
import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { useNavigationStore } from '../shared/stores/navigation';
import { useLibrarySongResolver } from './useLibrarySongResolver';
import { useSongDetailCache } from './useSongDetailCache';
import { useSongRuntimeMetadata } from './useSongRuntimeMetadata';
import { useCoverCache } from './useCoverCache';

export function useScannedMetadata() {
  const library = useLibraryStore();
  const playback = usePlaybackStore();
  const navigation = useNavigationStore();
  const { loadSongs, clearResolvedSongCache } = useLibrarySongResolver();
  const { clearSongDetailCache } = useSongDetailCache();
  const { clearSongRuntimeMetadataCache } = useSongRuntimeMetadata();
  const { invalidateSongCovers } = useCoverCache();
  let pendingSearch = false;

  // Recompute ordering once the scanner has installed its final snapshot.
  watch(() => library.syncingSongPaths, syncing => {
    if (!syncing && pendingSearch) {
      pendingSearch = false;
      navigation.refreshSearch();
    }
  });

  return (paths: string[]) => {
    const retained: string[] = [];
    const active = playback.currentSongPath;
    const playbackId = playback.currentPlaybackId;
    invalidateSongCovers(paths);
    for (const path of paths) {
      clearResolvedSongCache(path);
      clearSongDetailCache(path);
      clearSongRuntimeMetadataCache(path);
      if (path === active || library.songLookup.has(path)) retained.push(path);
    }
    // Visible rows use this revision to fetch their own window, even when the
    // order and membership of the library have stayed exactly the same.
    library.libraryDataVersion++;
    pendingSearch = library.syncingSongPaths;
    if (!pendingSearch) navigation.refreshSearch();
    if (!retained.length) return;
    void loadSongs(retained).then(songs => {
      for (const song of songs) {
        if (library.songLookup.has(song.path)) library.setSongRecord(song);
        if (active === song.path && playback.currentSongPath === active && playback.currentPlaybackId === playbackId) {
          playback.currentSong = song;
        }
      }
    }).catch(error => console.warn('Failed to refresh scanned metadata:', error));
  };
}
