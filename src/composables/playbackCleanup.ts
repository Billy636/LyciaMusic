import type { Ref } from 'vue';
import type { Song } from '../types';
import { normalizePathForScope } from './libraryRemovalCleanup';

export const matchesPlaybackFile = (song: Song | null, path: string) => {
  if (!song) return false;
  const key = normalizePathForScope(path);
  return [song.path, song.cue_source_path].some(value => value && normalizePathForScope(value) === key);
};

interface PlaybackSongRefs {
  playQueuePaths: Ref<string[]>;
  tempQueuePaths: Ref<string[]>;
  currentSong: Ref<Song | null>;
}

export const removeSongPathsFromPlaybackState = (
  { playQueuePaths, tempQueuePaths, currentSong }: PlaybackSongRefs,
  paths: Iterable<string>,
) => {
  const removedPaths = new Set(paths);
  if (removedPaths.size === 0) {
    return;
  }

  playQueuePaths.value = playQueuePaths.value.filter(path => !removedPaths.has(path));
  tempQueuePaths.value = tempQueuePaths.value.filter(path => !removedPaths.has(path));

  if (currentSong.value && removedPaths.has(currentSong.value.path)) {
    currentSong.value = null;
  }
};
