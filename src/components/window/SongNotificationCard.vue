<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Music2, X } from 'lucide-vue-next';
import type { SongCardSettings } from '../../features/songNotification/settings';
import type { SongNotificationStatePayload } from '../../features/songNotification/shared';

const props = defineProps<{
  card: SongCardSettings;
  title: string;
  artist: string;
  cover?: string;
  mode?: SongNotificationStatePayload['mode'];
  hint?: string;
}>();
defineEmits<{ close: [] }>();
const failed = ref(false);
watch(() => props.cover, () => { failed.value = false; });
const background = computed(() => {
  const { background, color } = props.card;
  return background === 'custom' ? color : background === 'light' ? '#f5f6fa' : '#222733';
});
const ink = computed(() => {
  const rgb = parseInt(background.value.slice(1), 16);
  const [r, g, b] = [rgb >> 16, rgb >> 8 & 255, rgb & 255].map(c =>
    c <= 10 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#11141b' : '#ffffff';
});
</script>

<template>
  <div class="frame">
    <div class="song-card" :class="card.shape" :style="{ color: ink }">
      <div class="backdrop" :style="{ background, opacity: card.opacity / 100 }">
        <img v-if="card.background === 'cover' && cover && !failed" :src="cover" alt=""
          :style="{ filter: 'blur(' + card.blur + 'px) brightness(.53)' }" />
      </div>
      <div class="art">
        <img v-if="cover && !failed" :key="cover" :src="cover" alt="" @error="failed = true" />
        <Music2 v-else style="width: 45%; height: 45%" />
      </div>
      <div class="copy">
        <p v-if="hint" class="hint">{{ hint }}</p>
        <p class="title">{{ title }}</p>
        <p class="artist">{{ artist }}</p>
      </div>
      <span v-if="!mode" class="close-placeholder" aria-hidden="true"><X style="width: 56%; height: 56%" /></span>
      <button v-else aria-label="关闭" @click="$emit('close')"><X style="width: 56%; height: 56%" /></button>
    </div>
  </div>
</template>

<style scoped>
.frame { width: 100%; height: 100%; container-type: inline-size; }
.song-card { position: relative; isolation: isolate; overflow: hidden; display: flex; align-items: center;
  height: 100%; gap: 4cqw; padding: 4cqw; box-sizing: border-box; box-shadow: inset 0 0 0 1px #ffffff26; }
.rounded { border-radius: 6cqw; }
.pill { border-radius: 20cqw; }
.pill .art { border-radius: 50%; }
.square .art { border-radius: 0; }
.backdrop { position: absolute; inset: 0; z-index: -1; }
img { width: 100%; height: 100%; object-fit: cover; }
.backdrop img { transform: scale(1.4); }
.art { display: grid; place-items: center; width: 22cqw; height: 22cqw; flex: none; overflow: hidden;
  color: white; background: linear-gradient(140deg, #71a8ae, #454666); border-radius: 3cqw; }
.copy { min-width: 0; flex: 1; text-align: left; }
p { margin: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; line-height: 1.4; }
.title { font-size: 5.6cqw; font-weight: 650; }
.artist { font-size: 4.6cqw; opacity: .82; margin-top: 1cqw; }
.hint { font-size: 3.8cqw; opacity: .8; }
button, .close-placeholder { flex: none; width: 9cqw; height: 9cqw; border-radius: 50%; display: grid; place-items: center; }
button:hover { background: #80808040; }
</style>
