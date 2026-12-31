import { storeToRefs } from 'pinia';
import { playerStorage, type PlayerStateField } from '../services/storage/playerStorage';
import { useCollectionsStore } from '../features/collections/store';
import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { useSettingsStore } from '../features/settings/store';

interface PlayerPersistenceKeys {
  playerPlaylistPaths: string;
  playerQueuePaths: string;
  legacyPlayerPlaylist: string;
  legacyPlayerQueue: string;
}

export const createPlayerPersistence = ({ keys }: { keys: PlayerPersistenceKeys }) => {
  const collectionsStore = useCollectionsStore();
  const libraryStore = useLibraryStore();
  const playbackStore = usePlaybackStore();
  const settingsStore = useSettingsStore();
  const {
    folderCustomOrder,
    localCustomOrder,
    sourceSongPaths,
  } = storeToRefs(libraryStore);
  const { playQueuePaths } = storeToRefs(playbackStore);
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  let dirty = new Set<PlayerStateField>();

  const persist = (fields?: ReadonlySet<PlayerStateField>) => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }

    dirty = playerStorage.writePlayerState({
      playlistPathKey: keys.playerPlaylistPaths,
      queuePathKey: keys.playerQueuePaths,
      legacyPlaylistKey: keys.legacyPlayerPlaylist,
      legacyQueueKey: keys.legacyPlayerQueue,
      sourceSongPaths: sourceSongPaths.value,
      watchedFolders: libraryStore.watchedFolders,
      favoritePaths: collectionsStore.favoritePaths,
      playlists: collectionsStore.playlists,
      settings: settingsStore.settings,
      playQueuePaths: playQueuePaths.value,
      folderCustomOrder: folderCustomOrder.value,
      localCustomOrder: localCustomOrder.value,
    }, fields);
  };

  // Explicit saves also cover mutations whose Vue watchers have not run yet.
  const flushPersistedState = () => persist();

  const schedulePersistedState = (field: PlayerStateField) => {
    dirty.add(field);
    if (persistTimer) {
      clearTimeout(persistTimer);
    }
    persistTimer = setTimeout(() => persist(dirty), 200);
  };

  const dispose = () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
  };

  return {
    flushPersistedState,
    schedulePersistedState,
    dispose,
  };
};
