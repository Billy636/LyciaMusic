<script setup lang="ts">
import { computed } from 'vue';
import FooterIcon from './FooterIcon.vue';
import { footerAction } from '../../features/settings/footer';
import type { FooterMovableId } from '../../types/footer';

const props = defineProps<{
  id: FooterMovableId; label?: string; active?: boolean; disabled?: boolean; menu?: boolean; playing?: boolean;
  playMode?: number; volume?: number; progressHidden?: boolean; pinned?: boolean; expanded?: boolean;
  editing?: boolean;
}>();
defineEmits<{ activate: [event: MouseEvent]; enter: [event: MouseEvent | FocusEvent]; leave: [] }>();
const label = computed(() => props.label ?? footerAction(props.id).label);
const highlighted = computed(() => props.id === 'progress' ? props.progressHidden
  : !['pin', 'volume', 'playerCover', 'lyricsStyle', 'more'].includes(props.id) && props.active);
</script>

<template>
  <button
    type="button"
    :title="label"
    :aria-label="id === 'playerCover' && !editing && !menu ? '显示播放页封面' : label"
    :aria-pressed="active"
    :aria-expanded="expanded"
    :disabled="disabled"
    :data-queue-trigger="!editing && id === 'queue' ? 'true' : undefined"
    :data-footer-action="editing ? undefined : id"
    class="footer-action rounded-md transition-colors disabled:cursor-default disabled:opacity-30"
    :class="[{ 'footer-action--play': id === 'play' && !menu }, menu ? 'flex w-full items-center gap-3 px-3 py-2 text-left text-sm' : ['flex shrink-0 items-center justify-center', id === 'play' ? 'h-11 w-11' : 'h-8 w-8'], highlighted ? 'text-brand' : id === 'play' && !menu ? 'text-current' : 'text-current opacity-80 hover:opacity-100']"
    @mousedown.stop
    @click.stop="$emit('activate', $event)"
    @mouseenter="$emit('enter', $event)"
    @focus="$emit('enter', $event)"
    @mouseleave="$emit('leave')"
    @blur="$emit('leave')"
  >
    <FooterIcon :id="id === 'play' && playing ? 'pause' : id" :active="active" :play-mode="playMode" :volume="volume" :progress-hidden="progressHidden" :pinned="pinned" />
    <span v-if="menu">{{ label }}</span>
  </button>
</template>

<style scoped>
.footer-action:hover { background: color-mix(in srgb, currentColor 7%, transparent); }
.footer-action.footer-action--play { border-radius:50%; background:color-mix(in srgb, currentColor 7%, transparent); border:1px solid color-mix(in srgb, currentColor 4%, transparent); }
.footer-action.footer-action--play:hover { background:color-mix(in srgb, currentColor 12%, transparent); }
</style>
