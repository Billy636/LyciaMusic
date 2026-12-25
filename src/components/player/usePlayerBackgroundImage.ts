import { convertFileSrc } from '@tauri-apps/api/core';
import { computed, ref, shallowRef, watch } from 'vue';
import {
  cancelCustomBackgroundImage,
  customBackgroundCacheResetVersion,
  isCustomBackgroundRequestSuperseded,
  prepareCustomBackgroundImage,
  selectCustomBackgroundFile,
} from '../../composables/customBackgroundMedia';
import { useToast } from '../../composables/toast';
import { useThemeSettings } from '../../composables/useThemeSettings';

const consumerId = 'player-background';

export function usePlayerBackgroundImage() {
  const { theme, patchTheme } = useThemeSettings();
  const { showToast } = useToast();
  const savedPath = computed(() => theme.value.playerBackgroundMode === 'custom'
    ? theme.value.playerBackgroundImagePath ?? '' : '');
  const preparedImage = shallowRef<{ path: string; src: string; revision: number } | null>(null);
  const pendingPath = ref('');
  const choosing = ref(false);
  const error = ref('');
  const busy = computed(() => choosing.value || Boolean(pendingPath.value));
  const src = computed(() => preparedImage.value?.path === savedPath.value ? preparedImage.value.src : '');

  watch(() => theme.value.playerBackgroundMode, () => { error.value = ''; });

  watch([savedPath, pendingPath, customBackgroundCacheResetVersion], async ([saved, pending, revision], _, onCleanup) => {
    const path = pending || saved;
    if (!path) {
      preparedImage.value = null;
      return;
    }
    if (!pending && preparedImage.value?.path === path && preparedImage.value.revision === revision) return;

    let preparing = true;
    onCleanup(() => {
      if (!preparing) return;
      preparing = false;
      void cancelCustomBackgroundImage(consumerId).catch(() => {});
    });

    try {
      const image = await prepareCustomBackgroundImage(path, { consumerId });
      if (!preparing || revision !== customBackgroundCacheResetVersion.value) return;

      const preview = new Image();
      preview.src = convertFileSrc(image.displayPath);
      await preview.decode();
      if (!preparing || revision !== customBackgroundCacheResetVersion.value) return;

      preparedImage.value = { path, src: preview.src, revision };
      error.value = '';
      if (pending) {
        patchTheme({ playerBackgroundMode: 'custom', playerBackgroundImagePath: path });
      }
    } catch (cause) {
      if (!preparing || revision !== customBackgroundCacheResetVersion.value || isCustomBackgroundRequestSuperseded(cause)) return;
      if (pending) {
        error.value = '无法加载背景图片，请检查文件或重新选择。';
      } else if (savedPath.value === path) {
        preparedImage.value = null;
        patchTheme({ playerBackgroundMode: 'original', playerBackgroundImagePath: '' });
        showToast('播放页背景图片无法加载，已恢复原背景。', 'info');
      }
    } finally {
      if (preparing && revision === customBackgroundCacheResetVersion.value && pending) pendingPath.value = '';
      preparing = false;
    }
  }, { immediate: true });

  async function selectImage() {
    if (busy.value) return;
    choosing.value = true;
    error.value = '';
    try {
      const path = await selectCustomBackgroundFile();
      if (path) {
        pendingPath.value = path;
      }
    } catch {
      error.value = '无法打开图片选择窗口。';
    } finally {
      choosing.value = false;
    }
  }

  return { src, busy, error, selectImage };
}
