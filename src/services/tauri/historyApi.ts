import { tauriInvoke } from './invoke';
import type { RecentHistoryImportRecord, RecentHistoryRecord } from './contracts';

// Serialize history writes so a rapid play / remove / clear cannot land out of order.
let pendingWrite: Promise<void> | undefined;
function writeHistory(write: () => Promise<void>) {
  const task = pendingWrite ? pendingWrite.then(write) : Promise.resolve(write());
  const settled = task.catch(() => {});
  pendingWrite = settled;
  void settled.then(() => {
    if (pendingWrite === settled) pendingWrite = undefined;
  });
  return task;
}

export const historyApi = {
  async getRecentPlaylists() {
    await pendingWrite;
    return tauriInvoke('get_recent_playlist_catalog');
  },
  addToHistory: (songPath: string, playlistId?: string) =>
    writeHistory(() => tauriInvoke('add_to_history', { songPath, playlistId })),
  removeFromRecentHistory: (songPaths: string[]) =>
    writeHistory(() => tauriInvoke('remove_from_recent_history', { songPaths })),
  removeSongsFromHistoryAndStatistics: (songPaths: string[]) =>
    writeHistory(() => tauriInvoke('remove_songs_from_history_and_statistics', { songPaths })),
  clearRecentHistory: () =>
    writeHistory(() => tauriInvoke('clear_recent_history')),
  getRecentHistory: (limit: number) =>
    tauriInvoke('get_recent_history', { limit }) as Promise<RecentHistoryRecord[]>,
  importRecentHistory: (entries: RecentHistoryImportRecord[]) =>
    writeHistory(() => tauriInvoke('import_recent_history', { entries })),
};
