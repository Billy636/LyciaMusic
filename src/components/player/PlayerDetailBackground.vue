<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { usePlayer } from '../../composables/player';
import { useRenderingPower } from '../../composables/renderingPower';
import { getSongBackgroundBrightness } from '../../features/settings/playerBackground';
import { usePlayerBackgroundSource, type ImmersiveArtwork } from './useImmersiveArtwork';
import { backgroundRenderScale, calculateBackgroundTransform, calculateCoverGeometry } from '../../composables/useThemeBackgroundGeometry';
import MistBackground from '../layout/MistBackground.vue';
import PlayerColorBackground from './PlayerColorBackground.vue';

const props = defineProps<{
  bgOpacity?: number;
  active?: boolean;
  customBackgroundSrc: string;
  artwork?: ImmersiveArtwork | null;
}>();

const { dominantColors, currentCover, currentSong } = usePlayer();
const { isMainWindowLowPower } = useRenderingPower();
const { playerBackground, usesMistBackground, matchingCoverSrc, coverPending } = usePlayerBackgroundSource();
const coverSrc = computed(() => props.artwork?.src ?? matchingCoverSrc.value);
const brightness = computed(() => getSongBackgroundBrightness(
  playerBackground.value, props.artwork?.path ?? currentSong.value?.path,
) ?? playerBackground.value.playerBackgroundBrightness);

const viewport = ref({
  width: typeof window === 'undefined' ? 0 : window.innerWidth,
  height: typeof window === 'undefined' ? 0 : window.innerHeight,
});
const isLargeViewport = computed(() => viewport.value.width * viewport.value.height >= 2000000);
const imageSize = ref({ width: 0, height: 0 });
const imageOptions = computed(() => playerBackground.value.playerBackgroundImageOptions);

function readImageSize(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  imageSize.value = { width: image.naturalWidth, height: image.naturalHeight };
}

const customImageStyle = computed(() => {
  const { width, height } = viewport.value;
  const geometry = calculateCoverGeometry(width, height, imageSize.value.width, imageSize.value.height);
  const { scale, blur, opacity, translateX, translateY } = imageOptions.value;
  const transform = calculateBackgroundTransform(width, height, geometry, backgroundRenderScale(scale, blur), translateX, translateY);
  return {
    width: geometry ? `${geometry.width}px` : '100%',
    height: geometry ? `${geometry.height}px` : '100%',
    transform: `translate(calc(-50% + ${transform.tx}px), calc(-50% + ${transform.ty}px)) scale(${transform.scale})`,
    filter: `blur(${blur}px)`,
    opacity,
  };
});

const updateViewportArea = () => {
  viewport.value = { width: window.innerWidth, height: window.innerHeight };
};

const thumbCoverUrl = computed(() => (
  (props.active ?? true) ? (props.artwork?.src ?? currentCover.value) : ''
));

onMounted(() => {
  window.addEventListener('resize', updateViewportArea);
  updateViewportArea();
});

onUnmounted(() => {
  window.removeEventListener('resize', updateViewportArea);
});
</script>

<template>
  <div
    class="absolute inset-0 z-0 overflow-hidden pointer-events-none select-none"
    :style="{ opacity: props.bgOpacity ?? 1, transition: 'opacity 350ms cubic-bezier(0.4, 0, 0.2, 1)' }"
  >
    <div
      v-if="props.customBackgroundSrc"
      class="absolute inset-0 bg-black"
    >
      <img
        :src="props.customBackgroundSrc"
        class="absolute left-1/2 top-1/2 max-w-none object-cover"
        :style="customImageStyle"
        @load="readImageSize"
        alt=""
        draggable="false"
      />
      <div class="absolute inset-0" :style="{ backgroundColor: imageOptions.maskColor, opacity: imageOptions.maskAlpha }"></div>
    </div>

    <PlayerColorBackground
      v-else-if="playerBackground.playerBackgroundMode === 'soft' || playerBackground.playerBackgroundMode === 'gradient'"
      :mode="playerBackground.playerBackgroundMode"
      :palette="playerBackground.playerBackgroundPalette"
      :motion="playerBackground.playerBackgroundMotion"
      :cover-src="coverSrc"
      :artwork="artwork"
      :cover-pending="coverPending"
      :suspended="!(props.active ?? true) || isMainWindowLowPower"
    />

    <MistBackground
      v-else-if="usesMistBackground"
      :cover-src="coverSrc"
      :class="{ 'artwork-mist': artwork, 'artwork-mist--initial': artwork?.initial }"
      :suspended="!(props.active ?? true) || isMainWindowLowPower"
      immersive
    />

    <template v-else>
      <div class="absolute inset-0 bg-[#0b1222] z-0"></div>

      <div
        class="absolute inset-0 transition-colors duration-[1200ms]"
        :class="isLargeViewport ? 'opacity-[0.04]' : 'opacity-[0.06]'"
        :style="{ backgroundColor: dominantColors[0] }"
      ></div>

      <transition :name="artwork ? 'artwork-switch' : 'song-switch-bg'" :mode="artwork ? 'default' : 'out-in'"
        :css="!artwork?.initial">
        <div v-if="thumbCoverUrl" :key="thumbCoverUrl" class="absolute inset-0 overflow-hidden z-[1]">
          <img
            :src="thumbCoverUrl"
            class="w-full h-full object-cover scale-110 select-none"
            :style="{ filter: isLargeViewport ? 'blur(40px) brightness(0.78) saturate(1.42) contrast(1.16)' : 'blur(52px) brightness(0.72) saturate(1.36) contrast(1.14)' }"
            draggable="false"
            decoding="async"
          />
        </div>
      </transition>

      <div class="absolute inset-0 z-[2]" :style="{ background: `radial-gradient(circle at 24% 16%, ${dominantColors[1] || dominantColors[0]}22 0%, transparent 52%)` }"></div>
      <div class="absolute inset-0 z-[3]" :style="{ background: `radial-gradient(circle at 78% 84%, ${dominantColors[2] || dominantColors[0]}18 0%, transparent 62%)` }"></div>
      <div class="absolute inset-0 z-[4]" :style="{ background: `radial-gradient(circle at 50% 48%, ${dominantColors[0]}10 0%, transparent 58%)` }"></div>
      <div class="absolute inset-0 bg-gradient-to-r from-black/6 via-transparent to-black/6 z-[18]"></div>
      <div class="absolute inset-0 bg-gradient-to-b from-black/3 via-transparent to-black/22 z-20"></div>
    </template>

    <div
      v-if="!props.customBackgroundSrc && brightness < 1"
      class="absolute inset-0 z-30 bg-black"
      :style="{ opacity: 1 - brightness }"
    ></div>
  </div>
</template>

<style scoped>
/* 切歌时背景封面交叉淡入淡出 */
.song-switch-bg-enter-active,
.song-switch-bg-leave-active {
  transition: opacity 600ms cubic-bezier(0.4, 0, 0.2, 1);
}

.song-switch-bg-enter-from,
.song-switch-bg-leave-to {
  opacity: 0;
}
</style>
