<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { ChevronDown, EyeOff, FolderOpen, Heart, Pause, Play, ShieldCheck } from 'lucide-vue-next';
import { duplicateDuration, duplicateKinds, versionLabel } from '../../features/duplicates/matching';
import { folderPathKey } from '../../utils/folderMove';
import AppCheckbox from '../common/AppCheckbox.vue';
import type { DuplicateGroup } from '../../features/duplicates/store';
import type { DuplicateSong } from '../../features/duplicates/types';

const props = defineProps<{
  group: DuplicateGroup;
  selectedPaths: Set<string>;
  disabled: boolean;
  savedPaths: Set<string>;
  currentPath?: string;
  playingPath?: string;
}>();
const emit = defineEmits<{
  toggle: [path: string];
  retain: [groupId: string, path: string];
  ignore: [groupId: string];
  play: [song: DuplicateSong];
  reveal: [path: string];
}>();
const expanded = ref(true);
const bodyId = useId();
const selectedCount = computed(() => props.group.songs.filter(song => props.selectedPaths.has(song.path)).length);
const retainedPath = computed(() => selectedCount.value === props.group.songs.length - 1
  ? props.group.songs.find(song => !props.selectedPaths.has(song.path))?.path
  : undefined);

const formatSize = (bytes: number) => bytes >= 1024 ** 3
  ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
  : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
const quality = (song: DuplicateSong) => [
  song.bit_depth ? `${song.bit_depth} bit` : '',
  song.sample_rate ? `${Number((song.sample_rate / 1000).toFixed(1))} kHz` : '',
].filter(Boolean).join(' / ') || (song.bitrate ? '' : '参数未知');
const formatLabel = (song: DuplicateSong) => [song.format, song.codec && song.codec.toLowerCase() !== song.format.toLowerCase() ? song.codec : '']
  .filter(Boolean).join(' · ').toUpperCase() || 'AUDIO';
const metadata = (song: DuplicateSong) => [song.artist || '未知歌手', song.album].filter(Boolean).join(' · ');
const audioDetails = (song: DuplicateSong) => [
  quality(song), song.bitrate ? `${song.bitrate} kbps` : '',
].filter(Boolean).join(' · ');
</script>

<template>
  <article class="duplicate-group" :aria-label="`${group.title}的重复版本`">
    <header class="group-heading">
      <button type="button" class="toggle-group" :aria-expanded="expanded" :aria-controls="bodyId"
        :aria-label="`${expanded ? '折叠' : '展开'} ${group.title} 这一组`" @click="expanded = !expanded">
        <ChevronDown :size="16" class="expand-icon app-text-secondary" :class="{ collapsed: !expanded }" aria-hidden="true" />
        <strong :title="group.title" class="truncate">{{ group.title }}</strong>
        <span class="app-text-secondary">{{ group.songs.length }} 个版本</span>
      </button>
      <span class="badge" :class="group.kind">{{ duplicateKinds[group.kind] }}</span>
      <span class="reason truncate app-text-secondary" :title="group.reason">{{ group.reason }}</span>
      <button type="button" class="icon-button ignore app-text-secondary" :disabled="disabled"
        :aria-label="`忽略 ${group.title} 这一组`" title="本次结果中忽略此组，不改动文件" @click="emit('ignore', group.id)">
        <EyeOff :size="16" aria-hidden="true" />
      </button>
    </header>

    <div v-if="expanded" :id="bodyId">
      <div v-for="(song, index) in group.songs" :key="song.path" class="file-row"
        :class="{ 'is-selected': selectedPaths.has(song.path), 'is-current': currentPath === song.path }">
        <AppCheckbox class="file-checkbox" :checked="selectedPaths.has(song.path)"
          :disabled="disabled || retainedPath === song.path" :aria-label="`选择 ${song.name}`"
          :title="retainedPath === song.path ? '每组至少保留一个版本' : '勾选后可移动或删除此文件'"
          @change="emit('toggle', song.path)" />
        <button type="button" class="audition" :disabled="disabled" :aria-pressed="playingPath === song.path"
          :aria-label="`${playingPath === song.path ? '暂停' : '试听'}版本 ${versionLabel(index)} ${song.name}`"
          :title="playingPath === song.path ? '暂停试听' : '同进度试听此版本'" @click="emit('play', song)">
          <component :is="playingPath === song.path ? Pause : Play" :size="12" fill="currentColor" aria-hidden="true" />
          {{ versionLabel(index) }}
        </button>
        <div class="file-name-cell">
          <div class="file-name-line">
            <span class="file-name truncate" :title="song.name">{{ song.name }}</span>
            <span v-if="savedPaths.has(folderPathKey(song.path))" class="saved" title="已收藏或已加入歌单">
              <Heart :size="13" fill="currentColor" aria-label="已收藏或已加入歌单" />
            </span>
            <span v-if="retainedPath === song.path" class="badge retained"><ShieldCheck :size="12" aria-hidden="true" />已保留</span>
            <span v-else-if="group.kind !== 'review' && song.path === group.recommendedPath && !selectedPaths.has(song.path)"
              class="badge retained" title="根据保留偏好与音质参数推荐，请试听确认">建议保留</span>
            <span v-if="selectedPaths.has(song.path)" class="badge pending">待处理</span>
          </div>
          <p class="truncate app-text-secondary" :title="metadata(song)">{{ metadata(song) }}</p>
          <p class="truncate file-path app-text-secondary" :title="song.path">{{ song.path }}</p>
        </div>
        <div class="file-quality">
          <span class="truncate" :title="formatLabel(song)">{{ formatLabel(song) }}</span>
          <span class="truncate app-text-secondary" :title="audioDetails(song)">{{ audioDetails(song) }}</span>
        </div>
        <div class="file-size">
          <span>{{ song.duration > 0 ? duplicateDuration(song.duration) : '时长未知' }}</span>
          <span class="app-text-secondary">{{ formatSize(song.file_size) }}</span>
        </div>
        <div class="file-actions">
          <button type="button" class="icon-button app-text-secondary" :disabled="disabled" :aria-label="`定位 ${song.name}`"
            title="在文件夹中显示" @click="emit('reveal', song.path)"><FolderOpen :size="16" aria-hidden="true" /></button>
          <button type="button" class="retain-button" :disabled="disabled || retainedPath === song.path"
            :aria-label="`保留 ${song.name} 此版本`" @click="emit('retain', group.id, song.path)">保留此版</button>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
.duplicate-group { overflow: hidden; border: 1px solid var(--settings-divider); border-radius: 10px; background: rgb(255 255 255 / .2); }
.group-heading, .toggle-group, .file-actions, .file-name-line { display: flex; align-items: center; min-width: 0; gap: 8px; }
.group-heading { padding: 7px 15px; font-size: 12px; background: rgb(128 128 128 / .055); }
.toggle-group { max-width: 55%; cursor: pointer; }
.toggle-group strong { font-size: 14px; font-weight: 600; }
.toggle-group span, svg { flex-shrink: 0; }
.expand-icon { transition: transform .18s ease; }
.expand-icon.collapsed { transform: rotate(-90deg); }
.badge { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; font-size: 11px; padding: 2px 6px; border-radius: 4px; }
.exact, .retained { background: rgb(16 185 129 / .1); color: #087f5b; }
.likely { background: rgb(59 130 246 / .1); color: #275fae; }
.review { background: rgb(217 155 38 / .11); color: #935815; }
.pending { background: color-mix(in srgb, var(--app-accent) 8%, transparent); color: var(--dup-accent); }
.saved { color: var(--dup-accent); }
.ignore { margin-left: auto; }
.file-row { display: grid; align-items: center; grid-template-columns: 18px 42px minmax(0, 1fr) minmax(172px, 24%) 70px 99px; gap: 12px; border-top: 1px solid var(--settings-divider); padding: 9px 15px; transition: background .15s; }
.file-row:hover { background: rgb(128 128 128 / .035); }
.file-row.is-selected { background: color-mix(in srgb, var(--app-accent) 4.5%, transparent); }
.file-name-cell, .file-quality, .file-size { min-width: 0; font-size: 12px; }
.file-name { font-size: 13px; font-weight: 500; }
.file-path { user-select: text; }
.file-name-cell p { line-height: 1.45; }
.file-quality, .file-size { display: flex; flex-direction: column; gap: 3px; font-variant-numeric: tabular-nums; }
.file-quality span:first-child, .file-size span:first-child { font-weight: 500; font-size: 13px; }
.file-size { text-align: right; white-space: nowrap; }
.file-actions { justify-content: flex-end; }
.icon-button { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 6px; cursor: pointer; }
.icon-button:hover, .retain-button:hover:not(:disabled) { background: rgb(128 128 128 / .08); color: var(--dup-accent); }
.retain-button { font-size: 12px; padding: 5px; border-radius: 5px; white-space: nowrap; color: var(--dup-accent); cursor: pointer; }
.retain-button:disabled { color: var(--app-text-secondary); }
.audition { display: flex; justify-content: center; align-items: center; gap: 5px; height: 29px; border-radius: 7px; background: rgb(128 128 128 / .09); font-size: 12px; font-weight: 600; cursor: pointer; }
.audition:hover, .is-current .audition { background: var(--app-accent); color: white; }
.is-current .file-name { color: var(--dup-accent); }
button:disabled { cursor: not-allowed; opacity: .45; }
button:focus-visible, .file-checkbox:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.dark .duplicate-group { background: rgb(255 255 255 / .025); }
.dark .exact, .dark .retained { color: #72d9b2; }
.dark .review { color: #f4bf7f; }
.dark .likely { color: #94bff5; }
@container duplicates (max-width: 740px) {
  .file-row { grid-template-columns: 18px 42px minmax(0, 1fr) auto; gap: 4px 10px; }
  .file-checkbox, .audition, .file-actions { grid-row: 1 / 4; }
  .file-checkbox { grid-column: 1; }
  .audition { grid-column: 2; }
  .file-name-cell, .file-quality, .file-size { grid-column: 3; }
  .file-actions { grid-column: 4; flex-direction: column; }
  .file-quality, .file-size { flex-direction: row; gap: 9px; }
  .file-quality span:first-child, .file-size span:first-child { font-size: 12px; }
}
@container duplicates (max-width: 540px) {
  .file-row, .group-heading { padding-inline: 10px; }
  .file-name-line { flex-wrap: wrap; gap: 2px 5px; }
  .reason { display: none; }
}
@media (prefers-reduced-motion: reduce) { .expand-icon, .file-row { transition: none; } }
</style>
