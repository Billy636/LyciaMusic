<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch, type ObjectDirective } from 'vue';
import { useRouter } from 'vue-router';
import { Disc3, ListMusic } from 'lucide-vue-next';
import { useHomeNavigation } from '../../composables/useHomeNavigation';
import { useVisibleCoverUrls } from '../../composables/useVisibleCoverUrls';
import { useCollectionsStore } from '../../features/collections/store';
import { useNavigationStore } from '../../shared/stores/navigation';
import { historyApi } from '../../services/tauri/historyApi';
import { tauriInvoke } from '../../services/tauri/invoke';
import type { Playlist, RecentAlbumCatalogItem, RecentPlaylistCatalogItem } from '../../types';
import PlaylistCover from '../playlists/PlaylistCover.vue';

const props = defineProps<{ tab: 'albums' | 'playlists' }>();
const collections = useCollectionsStore();
const navigation = useNavigationStore();
const { openHomePlaylist, openHomeAlbum } = useHomeNavigation(useRouter());
const albums = shallowRef<RecentAlbumCatalogItem[]>([]);
const sources = shallowRef<RecentPlaylistCatalogItem[]>([]);
const loading = ref(true);
const failed = ref(false);
const retry = ref(0);

watch([() => collections.recentSongs, () => navigation.currentViewMode, retry],
  async ([items, view], _, cleanup) => {
    if (view !== 'recent') return;
    let stale = false;
    cleanup(() => { stale = true; });
    failed.value = false;
    try {
      if (props.tab === 'albums') {
        const rows = items.length ? await tauriInvoke('get_recent_album_catalog', {
          recentEntries: items.map(item => ({ songPath: item.path, playedAt: item.playedAt })),
        }) : [];
        if (!stale) albums.value = rows;
      } else {
        const rows = await historyApi.getRecentPlaylists();
        if (!stale) sources.value = rows;
      }
    } catch (error) {
      if (!stale) {
        failed.value = true;
        console.warn('Failed to load recent collections', error);
      }
    } finally {
      if (!stale) loading.value = false;
    }
  }, { immediate: true });

interface Card {
  key: string;
  name: string;
  detail: string;
  playedAt: number;
  playlist?: Playlist;
  cover?: string;
}
const query = computed(() => navigation.searchQuery.trim().toLowerCase());
const cards = computed<Card[]>(() => {
  if (props.tab === 'albums') {
    return albums.value.filter(item => [item.name, item.artist].some(text => text.toLowerCase().includes(query.value)))
      .map(item => ({ key: item.key, name: item.name, detail: item.artist || '未知歌手',
        playedAt: item.playedAt, cover: item.firstSongPath }));
  }
  const byId = new Map(collections.playlists.map(p => [p.id, p]));
  const result: Card[] = [];
  for (const source of sources.value) {
    const playlist = byId.get(source.id);
    if (!playlist || !playlist.name.toLowerCase().includes(query.value)) continue;
    result.push({ key: playlist.id, name: playlist.name, detail: `${playlist.songPaths.length} 首`,
      playedAt: source.playedAt, playlist });
  }
  return result;
});

const visible = ref(new Set<string>());
const { getDisplayedCoverUrl } = useVisibleCoverUrls(() => [...visible.value], 'card');
const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
  for (const entry of entries) {
    const path = entry.target.getAttribute('data-cover');
    if (!path || !entry.target.isConnected) continue;
    if (entry.isIntersecting) visible.value.add(path);
    else visible.value.delete(path);
  }
}, { rootMargin: '160px' });
const vAlbumCover: ObjectDirective<HTMLElement, string> = {
  mounted(el, { value }) {
    if (observer) observer.observe(el);
    else visible.value.add(value);
  },
  beforeUnmount(el, { value }) {
    observer?.unobserve(el);
    visible.value.delete(value);
  },
};
onBeforeUnmount(() => observer?.disconnect());

const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
</script>

<template>
  <section class="flex-1 overflow-y-auto custom-scrollbar px-6 pt-3 pb-8" :aria-busy="loading">
    <div v-if="failed" class="empty">
      无法读取播放记录
      <button class="text-[#ec4141]" @click="retry++">重试</button>
    </div>
    <div v-else-if="!cards.length" class="empty">
      <component :is="tab === 'albums' ? Disc3 : ListMusic" :size="36" :stroke-width="1.4" />
      {{ loading ? '正在读取…' : query ? '没有匹配的记录' : tab === 'albums' ? '暂无最近播放的专辑' : '从歌单播放歌曲后，歌单会显示在这里' }}
    </div>
    <div v-else class="recent-grid">
      <button v-for="card in cards" :key="card.key" type="button"
        class="min-w-0 text-left rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
        :title="card.name + ' · 最后播放于 ' + new Date(card.playedAt).toLocaleString()"
        @click="card.playlist ? openHomePlaylist(card.key) : openHomeAlbum(card.key)">
        <div class="aspect-square rounded-lg overflow-hidden shadow-sm bg-black/5 dark:bg-white/5">
          <PlaylistCover v-if="card.playlist" :playlist="card.playlist" />
          <div v-else-if="card.cover" :key="card.cover" v-album-cover="card.cover" :data-cover="card.cover"
            class="h-full grid place-items-center">
            <img v-if="getDisplayedCoverUrl(card.cover)" :src="getDisplayedCoverUrl(card.cover)" alt=""
              draggable="false" decoding="async" class="w-full h-full object-cover" />
            <Disc3 v-else :size="40" class="opacity-30" />
          </div>
        </div>
        <div class="mt-3 text-sm font-semibold truncate">{{ card.name }}</div>
        <div class="mt-1 text-xs app-text-secondary truncate">{{ card.detail }}</div>
        <div class="mt-1 text-xs app-text-secondary">{{ dateFormat.format(card.playedAt) }}</div>
      </button>
    </div>
  </section>
</template>

<style scoped>
.recent-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 164px), 1fr)); gap: 18px 12px; }
.empty { display: flex; flex-direction: column; gap: 12px; align-items: center; justify-content: center;
  min-height: 70%; font-size: 14px; color: var(--text-secondary, #888); }
</style>
