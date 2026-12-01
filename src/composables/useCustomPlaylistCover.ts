import { convertFileSrc } from '@tauri-apps/api/core';
import { reactive } from 'vue';

export function useCustomPlaylistCover() {
  const failedPaths = reactive(new Set<string>());

  const getCustomCoverUrl = (path?: string) =>
    path && !failedPaths.has(path) ? convertFileSrc(path) : undefined;

  const markCustomCoverFailed = (path?: string) => {
    if (path) failedPaths.add(path);
  };

  return { getCustomCoverUrl, markCustomCoverFailed };
}
