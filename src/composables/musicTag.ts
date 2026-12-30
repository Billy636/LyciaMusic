import { open } from '@tauri-apps/plugin-dialog';
import { localStore } from '../services/storage/localStore';
import { fileApi } from '../services/tauri/fileApi';
import { useToast } from './toast';

export const MUSICTAG_PATH_KEY = 'toolbox_musictag_path';

export function getSavedMusicTagPath(): string | null {
  return localStore.getString(MUSICTAG_PATH_KEY);
}

export function setSavedMusicTagPath(path: string) {
  localStore.setString(MUSICTAG_PATH_KEY, path);
}

/** 更换程序时，只有通过校验的新路径才会覆盖已有配置。 */
export async function selectMusicTagPath(): Promise<string | null> {
  const toast = useToast();
  const selected = await open({
    multiple: false,
    directory: false,
    title: '选择 MusicTag 可执行文件',
    filters: [{ name: '可执行文件', extensions: ['exe'] }],
  });

  if (!selected || typeof selected !== 'string') {
    toast.showToast('已取消选择 MusicTag', 'info');
    return null;
  }

  if (!(await fileApi.fileExists(selected))) {
    toast.showToast('MusicTag 路径无效', 'error');
    return null;
  }
  setSavedMusicTagPath(selected);
  return selected;
}

export async function ensureMusicTagPath(): Promise<string | null> {
  const path = getSavedMusicTagPath();
  if (path) {
    if (await fileApi.fileExists(path)) return path;
    localStore.remove(MUSICTAG_PATH_KEY);
    useToast().showToast('MusicTag 路径无效，请重新选择', 'error');
  }
  return selectMusicTagPath();
}
