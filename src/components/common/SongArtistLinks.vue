<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useHomeNavigation } from '../../composables/useHomeNavigation';
import { getSongArtistNavigationNames } from '../../features/library/playerLibraryViewShared';
import type { Song } from '../../types';

const props = defineProps<{ song: Song; disabled?: boolean; fallback?: string }>();
const emit = defineEmits<{ navigate: [] }>();
const { openHomeArtist } = useHomeNavigation(useRouter());
const artistNames = computed(() => props.disabled ? [] : getSongArtistNavigationNames(props.song));

const viewArtist = (name: string) => {
  emit('navigate');
  void openHomeArtist(name);
};
</script>

<template>
  <span class="inline-flex min-w-0 max-w-full items-baseline align-bottom">
    <template v-if="artistNames.length">
      <template v-for="(name, index) in artistNames" :key="name">
        <span v-if="index > 0" class="mx-0.5 shrink-0 opacity-60" aria-hidden="true">/</span>
        <button
          type="button"
          class="pointer-events-auto min-w-0 cursor-pointer truncate text-left hover:text-[#EC4141] hover:underline focus-visible:text-[#EC4141] focus-visible:underline"
          :title="name"
          :aria-label="`查看歌手：${name}`"
          @pointerdown.stop
          @dblclick.stop
          @click.stop="viewArtist(name)"
        >{{ name }}</button>
      </template>
    </template>
    <span v-else class="truncate" :title="song.artist">{{ song.artist || fallback }}</span>
  </span>
</template>
