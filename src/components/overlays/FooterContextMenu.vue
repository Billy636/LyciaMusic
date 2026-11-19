<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed, watch, nextTick, type Component } from 'vue';
import { useRouter } from 'vue-router';
import { ChevronDown, Disc3, Folder, Info, Plus, RefreshCw, UserRound } from 'lucide-vue-next';

import { usePlayer } from '../../composables/player';
import { useHomeNavigation } from '../../composables/useHomeNavigation';
import { useSongInfoDialog } from '../../composables/useSongInfoDialog';
import { useToast } from '../../composables/toast';
import { useAddToPlaylistDialog } from '../../features/collections/addToPlaylistDialog';
import { getSongAlbumKey, getSongArtistNavigationNames } from '../../features/library/playerLibraryViewShared';
import { usePlaybackController } from '../../features/playback/usePlaybackController';
import type { Song } from '../../types';
import { isRemoteSong } from '../../utils/remoteSong';

type FooterMenuAction =
  | 'addToPlaylist'
  | 'viewArtist'
  | 'viewAlbum'
  | 'openFolder'
  | 'viewSongInfo'
  | 'refreshSongInfo';

type FooterMenuEntry =
  | { type: 'divider'; key: string }
  | { type: 'action'; key: FooterMenuAction; label: string; icon: Component };

const props = defineProps<{
  visible: boolean,
  x: number,
  y: number,
  song: Song | null
}>();

const emit = defineEmits(['close']);

const { openInFinder, refreshSongMetadata } = usePlayer();
const { closePlayerDetail } = usePlaybackController();
const { openAddToPlaylistDialog } = useAddToPlaylistDialog();
const { openSongInfo } = useSongInfoDialog();
const { showToast } = useToast();
const router = useRouter();
const { openHomeArtist, openHomeAlbum } = useHomeNavigation(router);
const menuRef = ref<HTMLElement | null>(null);
const isRefreshingSongInfo = ref(false);
const artistNames = computed(() => props.song ? getSongArtistNavigationNames(props.song) : []);
const showArtistChoices = ref(false);

// 存储菜单尺寸
const menuSize = ref({ width: 0, height: 0 });

const menuEntries: FooterMenuEntry[] = [
  { type: 'action', key: 'addToPlaylist', label: '收藏到歌单', icon: Plus },
  { type: 'action', key: 'viewArtist', label: '查看歌手', icon: UserRound },
  { type: 'action', key: 'viewAlbum', label: '查看专辑', icon: Disc3 },
  { type: 'divider', key: 'divider-file' },
  { type: 'action', key: 'openFolder', label: '打开文件所在目录', icon: Folder },
  { type: 'action', key: 'refreshSongInfo', label: '刷新歌曲信息', icon: RefreshCw },
  { type: 'action', key: 'viewSongInfo', label: '查看歌曲信息', icon: Info },
];

// 当菜单显示时，立即测量其尺寸
watch([() => props.visible, showArtistChoices, artistNames], async ([newVal]) => {
  if (newVal) {
    await nextTick();
    if (menuRef.value) {
      menuSize.value = {
        width: menuRef.value.offsetWidth,
        height: menuRef.value.offsetHeight
      };
    }
  }
});

watch([() => props.visible, () => props.song?.path], () => {
  showArtistChoices.value = false;
});

const menuStyle = computed(() => {
  if (!props.visible) return {};

  let top = props.y;
  let left = props.x;

  // 边界检查 - 垂直方向
  if (top + menuSize.value.height > window.innerHeight) {
    top = props.y - menuSize.value.height;
  }

  // 边界检查 - 水平方向
  if (left + menuSize.value.width > window.innerWidth) {
    left = props.x - menuSize.value.width;
  }

  // 极致兜底：确保不溢出屏幕顶端或左侧
  top = Math.max(8, top);
  left = Math.max(8, left);

  return {
    left: `${left}px`,
    top: `${top}px`,
    visibility: (menuSize.value.height === 0 ? 'hidden' : 'visible') as any
  };
});

const handleGlobalClick = (e: MouseEvent) => {
  if (props.visible && menuRef.value && !menuRef.value.contains(e.target as Node)) {
    emit('close');
  }
};

onMounted(() => window.addEventListener('mousedown', handleGlobalClick));
onUnmounted(() => window.removeEventListener('mousedown', handleGlobalClick));

const isMeaningfulMetadataValue = (value: string | undefined) => {
  const normalized = value?.trim() || '';
  return normalized !== '' && normalized.toLowerCase() !== 'unknown';
};

const navigateToArtist = (name: string) => {
  closePlayerDetail();
  void openHomeArtist(name);
  emit('close');
};

const hasAlbumMetadata = (song: Song) =>
  isMeaningfulMetadataValue(song.album)
  || (
    Boolean(song.album_key?.trim())
    && !song.album_key.trim().toLowerCase().startsWith('unknown::')
  );

const handleRefreshSongInfo = async (song: Song) => {
  if (isRefreshingSongInfo.value) return;
  if (isRemoteSong(song)) {
    showToast('远程歌曲暂不支持刷新本地标签', 'info');
    return;
  }

  isRefreshingSongInfo.value = true;
  try {
    await refreshSongMetadata(song.path);
    showToast('歌曲信息已刷新', 'success');
  } catch (error) {
    showToast(`刷新歌曲信息失败: ${String(error)}`, 'error');
  } finally {
    isRefreshingSongInfo.value = false;
  }
};

const handleAction = (action: FooterMenuAction) => {
  if (!props.song) {
    return;
  }

  switch (action) {
    case 'addToPlaylist':
      openAddToPlaylistDialog(props.song.path);
      break;
    case 'viewArtist': {
      const [artistName] = artistNames.value;
      if (!artistName) {
        showToast('当前歌曲缺少歌手信息', 'info');
        break;
      }
      if (artistNames.value.length > 1) {
        showArtistChoices.value = !showArtistChoices.value;
        return;
      }
      navigateToArtist(artistName);
      return;
    }
    case 'viewAlbum':
      if (!hasAlbumMetadata(props.song)) {
        showToast('当前歌曲缺少专辑信息', 'info');
        break;
      }

      void openHomeAlbum(getSongAlbumKey(props.song));
      break;
    case 'openFolder':
      void openInFinder(props.song.path);
      break;
    case 'viewSongInfo':
      openSongInfo(props.song);
      break;
    case 'refreshSongInfo':
      void handleRefreshSongInfo(props.song);
      break;
  }

  emit('close');
};
</script>

<template>
  <Teleport to="body">
    <div 
      v-if="visible" 
      ref="menuRef"
      class="fixed z-[9999] bg-white/80 backdrop-blur-2xl rounded-lg shadow-xl border border-gray-100/50 py-1.5 text-sm text-gray-700 w-[210px] max-h-[calc(100vh-16px)] overflow-y-auto animate-in fade-in zoom-in-95 duration-75 select-none"
      :style="menuStyle"
      @contextmenu.prevent
    >
      <template v-for="entry in menuEntries" :key="entry.key">
        <div
          v-if="entry.type === 'divider'"
          class="my-1 h-px bg-gray-200/70"
        ></div>
        <template v-else>
          <button type="button"
            class="flex w-full items-center px-4 py-2.5 text-left transition-colors hover:bg-gray-100 focus-visible:bg-gray-100 disabled:opacity-50"
            :disabled="entry.key === 'refreshSongInfo' && isRefreshingSongInfo"
            :aria-expanded="entry.key === 'viewArtist' && artistNames.length > 1 ? showArtistChoices : undefined"
            @click="handleAction(entry.key)"
          >
            <component :is="entry.icon" class="mr-3 h-5 w-5 shrink-0 text-gray-500" :stroke-width="1.8" />
            <span>{{ entry.label }}</span>
            <ChevronDown v-if="entry.key === 'viewArtist' && artistNames.length > 1"
              class="ml-auto h-4 w-4 transition-transform" :class="{ 'rotate-180': showArtistChoices }" aria-hidden="true" />
          </button>
          <template v-if="entry.key === 'viewArtist' && showArtistChoices">
            <button v-for="name in artistNames" :key="name" type="button" :title="name"
              class="block w-full truncate py-2 pl-12 pr-4 text-left hover:bg-gray-100 focus-visible:bg-gray-100"
              @click="navigateToArtist(name)"
            >{{ name }}</button>
          </template>
        </template>
      </template>
    </div>
  </Teleport>
</template>
