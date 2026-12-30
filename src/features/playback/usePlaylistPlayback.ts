import { onScopeDispose, ref } from 'vue';
import { useLibrarySongResolver } from '../../composables/useLibrarySongResolver';
import { useToast } from '../../composables/toast';
import type { Playlist } from '../../types';
import { useCollectionsStore } from '../collections/store';
import { usePlaybackController } from './usePlaybackController';

export function usePlaylistPlayback() {
  const collections = useCollectionsStore();
  const { currentSong, playSong, clearQueue, addSongPathsToQueue } = usePlaybackController();
  const { loadSongs } = useLibrarySongResolver();
  const { showToast } = useToast();
  const playingId = ref<string | null>(null);
  let playbackRequest = 0;
  onScopeDispose(() => { playbackRequest += 1; });

  const playPlaylist = async (playlist: Playlist) => {
    if (playingId.value || !playlist.songPaths.length) return;
    const request = ++playbackRequest;
    const previousSong = currentSong.value;
    const stillCurrent = () => request === playbackRequest && collections.playlists.some(item => item.id === playlist.id);
    playingId.value = playlist.id;
    try {
      // 曲库按需加载，不能依赖内存 songList 覆盖整个歌单。
      let firstSong = null;
      for (let offset = 0; offset < playlist.songPaths.length && !firstSong; offset += 32) {
        firstSong = (await loadSongs(playlist.songPaths.slice(offset, offset + 32)))[0] ?? null;
        if (!stillCurrent() || currentSong.value !== previousSong) return;
      }
      if (!firstSong) {
        showToast('歌单中的歌曲暂不可用，请检查音乐文件是否存在', 'info');
        return;
      }
      await clearQueue();
      if (!stillCurrent()) return;
      addSongPathsToQueue(playlist.songPaths);
      await playSong(firstSong, { preserveQueue: true, playlistId: playlist.id });
    } catch {
      if (stillCurrent()) showToast('歌单播放失败，请稍后重试', 'error');
    } finally {
      playingId.value = null;
    }
  };

  const addPlaylistsToQueue = (playlists: Playlist[]) => {
    const paths = playlists.flatMap(playlist => playlist.songPaths);
    if (paths.length) addSongPathsToQueue(paths);
    else showToast('所选歌单中还没有歌曲', 'info');
  };

  return { playPlaylist, playingId, addPlaylistsToQueue };
}
