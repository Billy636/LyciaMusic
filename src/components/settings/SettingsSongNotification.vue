<script setup lang="ts">
import { computed } from 'vue';
import { useSettings } from '../../features/settings/useSettings';
import { usePlaybackStore } from '../../features/playback/store';
import { normalizeSongCard, sourceLabels } from '../../features/songNotification/settings';
import { testSongCard } from '../../features/songNotification/signals';
import SongNotificationCard from '../window/SongNotificationCard.vue';
import SettingsNumberControl from './SettingsNumberControl.vue';

const { settings } = useSettings();
const player = usePlaybackStore();
const card = computed(() => settings.value.songCard);
const defaults = normalizeSongCard();
const shapes = { rounded: '圆角', pill: '胶囊', square: '直角' };
const backgrounds = { cover: '封面模糊', dark: '深色', light: '浅色', custom: '自定义' };
const positions = { 'top-left': '左上', 'top-right': '右上', 'bottom-left': '左下', 'bottom-right': '右下' };
const controls = [
  { key: 'size', label: '卡片大小', min: 75, max: 160, unit: '%', step: 5 },
  { key: 'opacity', label: '背景不透明度', min: 30, max: 100, unit: '%', step: 1 },
  { key: 'blur', label: '封面模糊度', min: 0, max: 60, unit: 'px', step: 1 },
  { key: 'duration', label: '显示时长', min: 1, max: 15, unit: '秒', step: 1 },
  { key: 'hoverDelay', label: '悬停延迟', min: 0, max: 1500, unit: 'ms', step: 50 },
  { key: 'lead', label: '提前预告', min: 1, max: 15, unit: '秒', step: 1 },
] as const;
const appearanceControls = computed(() => controls.slice(0, 4).filter(({ key }) =>
  key !== 'blur' || card.value.background === 'cover'));
const previewControls = computed(() => controls.slice(4).filter(({ key }) =>
  (key !== 'hoverDelay' || card.value.hover)
  && (key !== 'lead' || card.value.upcoming)));
</script>

<template>
  <section class="song-settings text-sm">
    <div class="row">
      <label class="font-semibold"><input v-model="settings.showSongNotification" type="checkbox" />切歌提示</label>
      <button class="send" @click="testSongCard++">发送测试提示</button>
    </div>
    <div class="preview">
      <div :style="{ width: card.size * 2.7 + 'px', maxWidth: '100%', aspectRatio: '270 / 84' }">
        <SongNotificationCard :card="card" :title="player.currentSong?.title || player.currentSong?.name || '切歌卡片预览'"
          :artist="player.currentSong?.artist || (player.currentSong ? '未知歌手' : 'Lycia Player')" :cover="player.currentCover" />
      </div>
    </div>
    <p class="app-text-secondary text-xs">与「常规」中的切歌提示同步。关闭时仍可发送测试提示。</p>
    <h3>外观与位置</h3>
    <div class="row">卡片形状
      <div class="choices">
        <button v-for="(label, key) in shapes" :key="key" :aria-pressed="card.shape === key" @click="card.shape = key">{{ label }}</button>
      </div>
    </div>
    <div class="row">背景
      <div class="choices">
        <input v-if="card.background === 'custom'" v-model="card.color" type="color" aria-label="自定义背景颜色" />
        <button v-for="(label, key) in backgrounds" :key="key" :aria-pressed="card.background === key" @click="card.background = key">{{ label }}</button>
      </div>
    </div>
    <div class="row">屏幕位置
      <div class="choices">
        <button v-for="(label, key) in positions" :key="key" :aria-pressed="card.position === key" @click="card.position = key">{{ label }}</button>
      </div>
    </div>
    <div v-for="control in appearanceControls" :key="control.key" class="row">
      {{ control.label }}
      <SettingsNumberControl v-model="card[control.key]" :label="control.label" :min="control.min" :max="control.max"
        :step="control.step" :unit="control.unit" :default-value="defaults[control.key]" />
    </div>
    <h3>切歌预告</h3>
    <label><input v-model="card.hover" type="checkbox" />鼠标悬停在上一首或下一首时预览，移开后隐藏</label>
    <label><input v-model="card.upcoming" type="checkbox" />歌曲结束前预告下一首，单曲循环时不显示</label>
    <div v-for="control in previewControls" :key="control.key" class="row">
      {{ control.label }}
      <SettingsNumberControl v-model="card[control.key]" :label="control.label" :min="control.min" :max="control.max"
        :step="control.step" :unit="control.unit" :default-value="defaults[control.key]" />
    </div>
    <h3>触发来源</h3>
    <p class="app-text-secondary text-xs">取消勾选后，该来源的切歌提示和预告都会关闭。</p>
    <div class="sources">
      <label v-for="(label, key) in sourceLabels" :key="key"><input v-model="card.sources[key]" type="checkbox" />{{ label }}</label>
    </div>
  </section>
</template>

<style scoped>
.song-settings { display: grid; gap: 16px; padding-bottom: 32px; accent-color: var(--app-accent); }
.row, .choices, label { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.row .settings-number-control { width: min(100%, 420px); }
.row { justify-content: space-between; min-height: 34px; }
label, button, input { cursor: pointer; }
input[type=checkbox] { width: 16px; height: 16px; }
button { border-radius: 9px; padding: 7px 14px; background: #80808016; }
button:hover { background: #8080802b; }
button[aria-pressed=true] { color: var(--app-accent); background: color-mix(in srgb, var(--app-accent) 8%, transparent); box-shadow: inset 0 0 0 1px var(--app-accent); }
.send { background: var(--app-accent); color: white; }
.send:hover { background: #d33232; }
.preview { display: grid; grid-template-columns: minmax(0, 1fr); place-items: center; min-height: 172px; padding: 16px; border-radius: 16px;
  background: linear-gradient(120deg, #7498a8, #aeb3c7 48%, #897b95); }
h3 { font-weight: 650; font-size: 16px; padding-top: 20px; border-top: 1px solid #80808030; }
.sources { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 16px; }
</style>
