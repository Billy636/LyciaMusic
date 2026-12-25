import { ref } from 'vue';
import { open } from '@tauri-apps/plugin-dialog';
import { useToast } from '../../composables/toast';
import { useCollectionsStore } from './store';

const coverBusy = ref(false);

export function usePlaylistCoverActions() {
  const collections = useCollectionsStore();
  const { showToast } = useToast();

  async function changeCover(id: string, mode: 'choose' | 'reset') {
    if (coverBusy.value) return;
    coverBusy.value = true;
    try {
      let path: string | null = null;
      if (mode === 'choose') {
        path = await open({
          title: '选择歌单封面',
          multiple: false,
          directory: false,
          filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
        });
        if (!path) return;
      }
      if (await collections.setPlaylistCover(id, path)) {
        showToast(mode === 'choose' ? '已更换歌单封面' : '已恢复自动封面', 'success');
      }
    } catch (error) {
      showToast(`更新歌单封面失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      coverBusy.value = false;
    }
  }

  return { coverBusy, changeCover };
}
