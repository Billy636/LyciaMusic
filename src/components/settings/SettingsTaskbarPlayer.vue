<script setup lang="ts">
import { computed } from 'vue';
import { Check, Info, RotateCcw } from 'lucide-vue-next';
import { useSettings } from '../../features/settings/useSettings';
import SettingsSelect from './SettingsSelect.vue';
import SettingsNumberControl from './SettingsNumberControl.vue';
import {
  TASKBAR_PLAYER_MIN_WIDTH,
  TASKBAR_PLAYER_MAX_WIDTH,
  TASKBAR_PLAYER_MIN_LEFT_OFFSET,
  TASKBAR_PLAYER_MAX_LEFT_OFFSET,
  TASKBAR_PLAYER_WINDOW_WIDTH,
  TASKBAR_PLAYER_DEFAULT_TEXT_COLOR,
  TASKBAR_PLAYER_DEFAULT_BACKGROUND_OPACITY,
  TASKBAR_BACKGROUND_HIDE_DELAY,
  TASKBAR_PLAYER_DEFAULT_BACKGROUND_COLOR,
  normalizeTaskbarWidth,
  normalizeTaskbarBackgroundMode,
  normalizeTaskbarBackgroundColor,
  normalizeTaskbarTextColor,
  normalizeTaskbarContentMode,
  normalizeTaskbarLyricEffect,
  normalizeTaskbarLyricHighlightColor,
  normalizeTaskbarCoverShape,
  normalizeTaskbarFrameShape,
  resolveAllowedCoverShapes,
  normalizeTaskbarLeftOffset,
} from '../../features/taskbarPlayer/shared';

const { settings, patchSettings } = useSettings();
const contentMode = computed(() => normalizeTaskbarContentMode(settings.value.taskbarContentMode));
const lyricEffect = computed(() => normalizeTaskbarLyricEffect(settings.value.taskbarLyricEffect));
const lyricHighlightColor = computed(() => normalizeTaskbarLyricHighlightColor(settings.value.taskbarLyricHighlightColor));
const translationKaraoke = computed(() => settings.value.taskbarTranslationKaraoke !== false);
const coverShape = computed(() => normalizeTaskbarCoverShape(settings.value.taskbarCoverShape));
const docked = computed(() => settings.value.taskbarPositionLocked);
const leftOffset = computed(() => normalizeTaskbarLeftOffset(settings.value.taskbarLeftOffset));
const maxLeftOffset = computed(() => Math.min(TASKBAR_PLAYER_MAX_LEFT_OFFSET, Math.max(window.screen.width - 18, leftOffset.value)));
const contentModeOptions = [
  { value: 'adaptive', label: '自适应' },
  { value: 'bilingual', label: '原文＋翻译' },
  { value: 'title-lyrics', label: '歌名＋歌词' },
  { value: 'double-line', label: '当前句＋下一句' },
  { value: 'lyrics-only', label: '仅当前句' },
];
const COVER_SHAPE_LABELS = { square: '方形', rounded: '圆角矩形', circle: '圆形' } as const;
/** 封面形状受外框形状约束：圆框只能圆封面，圆角框配圆角/圆形，方框任意。 */
const coverShapeOptions = computed(() => resolveAllowedCoverShapes(frameShape.value)
  .map(value => ({ value, label: COVER_SHAPE_LABELS[value] })));
const frameShape = computed(() => normalizeTaskbarFrameShape(settings.value.taskbarFrameShape));
const frameShapeOptions = [
  { value: 'rounded', label: '圆角矩形' },
  { value: 'pill', label: '胶囊圆形' },
  { value: 'square', label: '方形' },
];
const alwaysOnTop = computed(() => settings.value.taskbarAlwaysOnTop !== false);
const backgroundMode = computed(() => normalizeTaskbarBackgroundMode(settings.value.taskbarBackgroundMode));
const backgroundColor = computed(() => normalizeTaskbarBackgroundColor(settings.value.taskbarBackgroundColor));
const autoHide = computed(() => settings.value.taskbarAutoHideBackground);
const backgroundModeOptions = [
  { value: 'live', label: '封面模糊' },
  { value: 'color', label: '纯色' },
];
// 与「高亮颜色 / 字体颜色」保持同一套色板与顺序。
const backgroundColors = [
  { value: '#ffffff', label: '白色' }, { value: '#273449', label: '墨色' },
  { value: '#ec4141', label: '经典红' }, { value: '#60a5fa', label: '澄蓝' },
  { value: '#34d399', label: '青绿' }, { value: '#fbbf24', label: '暖金' },
];
function setBackgroundColor(value: string) {
  patchSettings({ taskbarBackgroundColor: normalizeTaskbarBackgroundColor(value) });
}
function onBackgroundColorInput(event: Event) {
  setBackgroundColor((event.target as HTMLInputElement).value);
}
const opacity = computed(() => settings.value.taskbarBackgroundOpacity);
const transparency = computed(() => 100 - opacity.value);
// 窗口长度上限与边缘拉伸共用固定口径。
const width = computed(() => normalizeTaskbarWidth(settings.value.taskbarWindowWidth, TASKBAR_PLAYER_MAX_WIDTH));
const textColor = computed(() => normalizeTaskbarTextColor(settings.value.taskbarTextColor));
const textColors = [
  { value: '#ffffff', label: '白色' }, { value: '#273449', label: '墨色' },
  { value: '#ec4141', label: '经典红' }, { value: '#60a5fa', label: '澄蓝' },
  { value: '#34d399', label: '青绿' }, { value: '#fbbf24', label: '暖金' },
];
function setTextColor(value: string) {
  patchSettings({ taskbarTextColor: normalizeTaskbarTextColor(value) });
}
function onColorInput(event: Event) {
  setTextColor((event.target as HTMLInputElement).value);
}
function setLyricHighlightColor(value: string | null) {
  patchSettings({ taskbarLyricHighlightColor: normalizeTaskbarLyricHighlightColor(value) });
}
function onLyricHighlightColorInput(event: Event) {
  setLyricHighlightColor((event.target as HTMLInputElement).value);
}
function setWidth(value: number) {
  patchSettings({ taskbarWindowWidth: normalizeTaskbarWidth(value, TASKBAR_PLAYER_MAX_WIDTH) });
}
function setTransparency(value: number) {
  patchSettings({ taskbarBackgroundOpacity: 100 - Math.min(100, Math.max(0, value)) });
}
function setLeftOffset(value: number) {
  patchSettings({ taskbarLeftOffset: normalizeTaskbarLeftOffset(value) });
}
function dockToTaskbar() {
  patchSettings({ taskbarLeftOffset: 0, taskbarPositionLocked: true, taskbarFreePosition: null });
}
</script>

<template>
  <div class="taskbar-settings text-gray-800 dark:text-gray-100">
    <section>
      <h2 class="taskbar-section-title"><span aria-hidden="true" />内容与封面</h2>
      <div class="taskbar-setting-row">
        <div>
          <label for="taskbar-content-mode" class="taskbar-setting-label">显示内容</label>
          <p v-if="contentMode === 'adaptive'" class="mt-1 text-xs app-text-secondary">有译文时显示原文与译文，否则显示当前句与下一句</p>
        </div>
        <SettingsSelect class="taskbar-select" label="显示内容" hide-label trigger-id="taskbar-content-mode"
          :model-value="contentMode" :options="contentModeOptions" @update:model-value="patchSettings({ taskbarContentMode: normalizeTaskbarContentMode($event) })" />
      </div>
      <div class="taskbar-setting-row">
        <label for="taskbar-cover-shape" class="taskbar-setting-label">封面形状</label>
        <SettingsSelect class="taskbar-select" label="封面形状" hide-label trigger-id="taskbar-cover-shape"
          :model-value="coverShape" :options="coverShapeOptions" @update:model-value="patchSettings({ taskbarCoverShape: normalizeTaskbarCoverShape($event) })" />
      </div>
      <div class="taskbar-setting-row">
        <span id="taskbar-cover-rotate-label" class="taskbar-setting-label">播放时旋转封面</span>
        <button type="button" role="switch" aria-labelledby="taskbar-cover-rotate-label"
          :aria-checked="settings.taskbarCoverRotate" :disabled="coverShape !== 'circle'" class="taskbar-switch"
          :class="{ 'is-on': settings.taskbarCoverRotate }" @click="patchSettings({ taskbarCoverRotate: !settings.taskbarCoverRotate })">
          <span aria-hidden="true" />
        </button>
      </div>
    </section>
    <section>
      <h2 class="taskbar-section-title"><span aria-hidden="true" />歌词效果</h2>
      <div class="taskbar-setting-row">
        <div>
          <label for="taskbar-text-color" class="taskbar-setting-label">字体颜色</label>
        </div>
        <div class="taskbar-color-controls">
          <div class="taskbar-color-presets" role="group" aria-label="字体预设颜色">
            <button v-for="preset in textColors" :key="preset.value" type="button" :aria-label="preset.label" :title="preset.label" :aria-pressed="textColor === preset.value"
              class="taskbar-color-preset"
              :style="{ backgroundColor: preset.value, color: preset.value === '#ffffff' || preset.value === '#fbbf24' ? '#273449' : '#ffffff' }" @click="setTextColor(preset.value)">
              <Check v-if="textColor === preset.value" :size="14" :stroke-width="2.5" />
            </button>
          </div>
          <label for="taskbar-text-color" class="taskbar-custom-color">自定义
            <input id="taskbar-text-color" type="color" aria-label="自定义铃动窗字体颜色" class="taskbar-color-input" :value="textColor" @input="onColorInput" @change="onColorInput" />
          </label>
          <button type="button" aria-label="恢复默认字体颜色" title="恢复默认" :disabled="textColor === TASKBAR_PLAYER_DEFAULT_TEXT_COLOR" class="p-2 app-text-secondary disabled:opacity-30" @click="setTextColor(TASKBAR_PLAYER_DEFAULT_TEXT_COLOR)"><RotateCcw :size="16" /></button>
        </div>
      </div>
      <div class="taskbar-setting-row has-subsettings">
        <span id="taskbar-lyric-effect-label" class="taskbar-setting-label">逐字效果</span>
        <button id="taskbar-lyric-effect" type="button" role="switch" aria-labelledby="taskbar-lyric-effect-label"
          aria-controls="taskbar-lyric-subsettings" :aria-checked="lyricEffect !== 'none'" class="taskbar-switch"
          :class="{ 'is-on': lyricEffect !== 'none' }" @click="patchSettings({ taskbarLyricEffect: lyricEffect === 'none' ? 'karaoke' : 'none' })">
          <span aria-hidden="true" />
        </button>
      </div>
      <div id="taskbar-lyric-subsettings" class="taskbar-subsettings" :class="{ 'is-expanded': lyricEffect !== 'none' }"
        :aria-hidden="lyricEffect === 'none'" :inert="lyricEffect === 'none'">
        <div class="taskbar-subsettings-inner">
          <div class="taskbar-subsettings-panel" role="group" aria-label="逐字效果子设置">
            <div v-if="contentMode === 'bilingual' || contentMode === 'adaptive'" class="taskbar-setting-row">
              <span id="taskbar-translation-karaoke-label" class="taskbar-setting-label">翻译跟随高亮</span>
              <button type="button" role="switch" aria-labelledby="taskbar-translation-karaoke-label"
                :aria-checked="translationKaraoke" :disabled="lyricEffect === 'none'" class="taskbar-switch"
                :class="{ 'is-on': translationKaraoke }" @click="patchSettings({ taskbarTranslationKaraoke: !translationKaraoke })">
                <span aria-hidden="true" />
              </button>
            </div>
            <div class="taskbar-setting-row">
              <label for="taskbar-lyric-highlight-color" class="taskbar-setting-label">高亮颜色</label>
              <div class="taskbar-color-controls">
                <div class="taskbar-color-presets" role="group" aria-label="高亮预设颜色">
                  <button v-for="preset in textColors" :key="preset.value" type="button" :aria-label="`歌词高亮：${preset.label}`" :title="preset.label" :aria-pressed="lyricHighlightColor === preset.value"
                    class="taskbar-color-preset"
                    :style="{ backgroundColor: preset.value, color: preset.value === '#ffffff' || preset.value === '#fbbf24' ? '#273449' : '#ffffff' }" @click="setLyricHighlightColor(preset.value)">
                    <Check v-if="lyricHighlightColor === preset.value" :size="14" :stroke-width="2.5" />
                  </button>
                </div>
                <label for="taskbar-lyric-highlight-color" class="taskbar-custom-color">自定义
                  <input id="taskbar-lyric-highlight-color" type="color" aria-label="自定义歌词高亮颜色" class="taskbar-color-input" :value="lyricHighlightColor ?? textColor" @input="onLyricHighlightColorInput" @change="onLyricHighlightColorInput" />
                </label>
                <button type="button" class="taskbar-color-follow" :aria-pressed="lyricHighlightColor === null" @click="setLyricHighlightColor(null)">跟随字体</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
    <section>
      <h2 class="taskbar-section-title">
        <span aria-hidden="true" />窗口位置
        <button type="button" class="taskbar-position-help" aria-label="拖动与吸附说明" aria-describedby="taskbar-position-tip">
          <Info :size="15" aria-hidden="true" />
          <span id="taskbar-position-tip" role="tooltip">拖动铃动窗可自由摆放。靠近主屏任务栏时，在虚线框内松手即可停靠。按住 Shift 可跳过吸附。</span>
        </button>
      </h2>
      <div class="taskbar-setting-row">
        <span id="taskbar-always-on-top-label" class="taskbar-setting-label">始终置顶</span>
        <button type="button" role="switch" aria-labelledby="taskbar-always-on-top-label" :aria-checked="alwaysOnTop"
          class="taskbar-switch" :class="{ 'is-on': alwaysOnTop }" @click="patchSettings({ taskbarAlwaysOnTop: !alwaysOnTop })">
          <span aria-hidden="true" />
        </button>
      </div>
      <div v-if="docked" class="taskbar-setting-row">
        <label for="taskbar-left-offset" class="taskbar-setting-label">任务栏位置</label>
        <div class="taskbar-number-controls">
          <SettingsNumberControl slider-id="taskbar-left-offset" :model-value="leftOffset"
            :min="TASKBAR_PLAYER_MIN_LEFT_OFFSET" :max="maxLeftOffset" :button-step="10" unit="px"
            :default-value="0" label="任务栏位置" reset-title="贴左边缘" @update:model-value="setLeftOffset" />
        </div>
      </div>
      <div v-else class="taskbar-setting-row">
        <span class="taskbar-setting-label">自由悬浮</span>
        <button type="button" class="taskbar-position-action" @click="dockToTaskbar">停靠到任务栏</button>
      </div>
    </section>
    <section>
      <h2 class="taskbar-section-title"><span aria-hidden="true" />窗口样式</h2>
      <div class="taskbar-setting-row">
        <div>
          <label for="taskbar-frame-shape" class="taskbar-setting-label">背景框形状</label>
        </div>
        <SettingsSelect class="taskbar-select" label="背景框形状" hide-label trigger-id="taskbar-frame-shape"
          :model-value="frameShape" :options="frameShapeOptions"
          @update:model-value="patchSettings({ taskbarFrameShape: normalizeTaskbarFrameShape($event) })" />
      </div>
      <div class="taskbar-setting-row">
        <div>
          <label for="taskbar-background-mode" class="taskbar-setting-label">背景样式</label>
        </div>
        <SettingsSelect class="taskbar-select" label="背景样式" hide-label trigger-id="taskbar-background-mode"
          :model-value="backgroundMode" :options="backgroundModeOptions"
          @update:model-value="patchSettings({ taskbarBackgroundMode: normalizeTaskbarBackgroundMode($event) })" />
      </div>
      <div v-if="backgroundMode === 'color'" class="taskbar-setting-row">
        <div>
          <label for="taskbar-background-color" class="taskbar-setting-label">背景颜色</label>
        </div>
        <div class="taskbar-color-controls">
          <div class="taskbar-color-presets" role="group" aria-label="背景预设颜色">
            <button v-for="preset in backgroundColors" :key="preset.value" type="button" :aria-label="preset.label" :title="preset.label" :aria-pressed="backgroundColor === preset.value"
              class="taskbar-color-preset"
              :style="{ backgroundColor: preset.value, color: preset.value === '#ffffff' || preset.value === '#fbbf24' ? '#273449' : '#ffffff' }" @click="setBackgroundColor(preset.value)">
              <Check v-if="backgroundColor === preset.value" :size="14" :stroke-width="2.5" />
            </button>
          </div>
          <label for="taskbar-background-color" class="taskbar-custom-color">自定义
            <input id="taskbar-background-color" type="color" aria-label="自定义铃动窗背景颜色" class="taskbar-color-input" :value="backgroundColor" @input="onBackgroundColorInput" @change="onBackgroundColorInput" />
          </label>
          <button type="button" aria-label="恢复默认背景颜色" title="恢复默认" :disabled="backgroundColor === TASKBAR_PLAYER_DEFAULT_BACKGROUND_COLOR" class="p-2 app-text-secondary disabled:opacity-30" @click="setBackgroundColor(TASKBAR_PLAYER_DEFAULT_BACKGROUND_COLOR)"><RotateCcw :size="16" /></button>
        </div>
      </div>
      <div class="taskbar-setting-row">
        <div>
          <label for="taskbar-background-transparency" class="taskbar-setting-label">背景透明度</label>
        </div>
        <div class="taskbar-number-controls">
          <SettingsNumberControl slider-id="taskbar-background-transparency" :model-value="transparency" :min="0" :max="100" :step="1" unit="%"
            :default-value="100 - TASKBAR_PLAYER_DEFAULT_BACKGROUND_OPACITY" label="背景透明度"
            @update:model-value="setTransparency" />
        </div>
      </div>
      <div class="taskbar-setting-row" :class="{ 'has-subsettings': autoHide }">
        <span id="taskbar-auto-hide-label" class="taskbar-setting-label">自动隐藏背景</span>
        <button type="button" role="switch" aria-labelledby="taskbar-auto-hide-label" aria-controls="taskbar-hide-settings"
          :aria-checked="autoHide" class="taskbar-switch" :class="{ 'is-on': autoHide }"
          @click="patchSettings({ taskbarAutoHideBackground: !autoHide })">
          <span aria-hidden="true" />
        </button>
      </div>
      <div id="taskbar-hide-settings" class="taskbar-subsettings" :class="{ 'is-expanded': autoHide }"
        :aria-hidden="!autoHide" :inert="!autoHide">
        <div class="taskbar-subsettings-inner">
          <div class="taskbar-subsettings-panel">
            <div class="taskbar-setting-row">
              <label for="taskbar-hide-delay" class="taskbar-setting-label">隐藏延迟</label>
              <div class="taskbar-number-controls">
                <SettingsNumberControl slider-id="taskbar-hide-delay" :model-value="settings.taskbarBackgroundHideDelaySecs"
                  :min="TASKBAR_BACKGROUND_HIDE_DELAY.min" :max="TASKBAR_BACKGROUND_HIDE_DELAY.max" unit="秒"
                  :default-value="TASKBAR_BACKGROUND_HIDE_DELAY.default" label="隐藏延迟"
                  @update:model-value="patchSettings({ taskbarBackgroundHideDelaySecs: $event })" />
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="taskbar-setting-row">
        <div>
          <label for="taskbar-window-width" class="taskbar-setting-label">窗口长度</label>
        </div>
        <div class="taskbar-number-controls">
          <SettingsNumberControl slider-id="taskbar-window-width" :model-value="width" :min="TASKBAR_PLAYER_MIN_WIDTH" :max="TASKBAR_PLAYER_MAX_WIDTH"
            :button-step="10" unit="px" :default-value="TASKBAR_PLAYER_WINDOW_WIDTH" label="窗口长度"
            @update:model-value="setWidth" />
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.taskbar-settings { display: flex; flex-direction: column; gap: 24px; }
.taskbar-section-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; }
.taskbar-section-title > span { height: 16px; width: 4px; border-radius: 999px; background: var(--app-accent); }
.taskbar-setting-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 16px; min-height: 58px; padding: 10px 2px; border-bottom: 1px solid var(--settings-divider); }
.taskbar-setting-row:last-child { border-bottom: 0; }
.taskbar-setting-label { font-size: 14px; font-weight: 500; }
.taskbar-position-help { position: relative; padding: 3px; color: var(--app-text-secondary); cursor: help; }
.taskbar-position-help [role="tooltip"] {
  visibility: hidden; position: absolute; z-index: 2; left: 0; bottom: calc(100% + 6px);
  width: min(300px, 50vw); padding: 9px 12px; border-radius: 8px; background: #24262b; color: white;
  box-shadow: 0 3px 14px rgb(0 0 0 / .18); font-size: 12px; font-weight: 400; line-height: 1.6; text-align: left;
}
.taskbar-position-help:is(:hover, :focus) [role="tooltip"] { visibility: visible; }
.has-subsettings { border-bottom-color: transparent; }
.taskbar-subsettings { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows 200ms ease, opacity 160ms ease; }
.taskbar-subsettings.is-expanded { grid-template-rows: 1fr; opacity: 1; }
.taskbar-subsettings-inner { min-height: 0; overflow: hidden; }
.taskbar-subsettings-panel { margin-left: 16px; padding: 0 14px; border-radius: 10px; background: rgb(128 128 128 / .04); }
.taskbar-subsettings-panel .taskbar-setting-row { min-height: 54px; padding: 10px 0; }
@media (prefers-reduced-motion: reduce) {
  .taskbar-subsettings { transition: none; }
}
.taskbar-select { width: 224px; max-width: 100%; flex-shrink: 0; }
.taskbar-select :deep(.settings-select-trigger:not(:hover):not(:focus-visible):not(.is-open)) { background: transparent; border-color: transparent; box-shadow: none; }
.taskbar-switch { width: 44px; height: 24px; padding: 3px; border-radius: 999px; flex-shrink: 0; background: #d1d5db; transition: background-color 160ms; }
.taskbar-switch span { display: block; width: 18px; height: 18px; border-radius: 50%; background: white; box-shadow: 0 1px 3px rgb(0 0 0 / .12); transition: transform 160ms; }
:global(.dark .taskbar-switch) { background: #374151; }
.taskbar-switch.is-on { background: var(--app-accent); }
.taskbar-switch.is-on span { transform: translateX(20px); }
.taskbar-switch:disabled { opacity: .35; cursor: not-allowed; }
.taskbar-switch:focus-visible, .taskbar-position-action:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 4px; }
.taskbar-number-controls { width: min(100%, 432px); margin-left: auto; }
.taskbar-position-action { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 34px; padding: 6px 9px; border: 1px solid rgb(128 128 128 / .18); border-radius: 8px; font-size: 12px; color: var(--app-text-secondary); transition: background-color 160ms, color 160ms; }
.taskbar-position-action:hover { color: var(--app-accent); background: color-mix(in srgb, var(--app-accent) 6%, transparent); border-color: color-mix(in srgb, var(--app-accent) 20%, transparent); }
.taskbar-color-controls { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 10px 12px; width: min(100%, 432px); margin-left: auto; }
.taskbar-color-presets { display: flex; align-items: center; gap: 10px; padding: 4px 0; }
.taskbar-color-preset { display: flex; flex-shrink: 0; align-items: center; justify-content: center; width: 24px; height: 24px; border: 1px solid rgb(128 128 128 / .2); border-radius: 50%; transition: transform 160ms; }
.taskbar-color-preset:hover { transform: scale(1.1); }
.taskbar-color-preset:focus-visible, .taskbar-color-follow:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 4px; }
.taskbar-custom-color { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--app-text-secondary); }
.taskbar-color-follow { min-height: 30px; padding: 4px 8px; border-radius: 6px; font-size: 12px; color: var(--app-text-secondary); transition: color 160ms, background-color 160ms; }
.taskbar-color-follow:hover, .taskbar-color-follow[aria-pressed="true"] { color: var(--app-accent); background: color-mix(in srgb, var(--app-accent) 8%, transparent); }
.taskbar-color-input { width: 30px; height: 26px; padding: 2px; border: 1px solid rgb(128 128 128 / 25%); border-radius: 6px; background: transparent; cursor: pointer; }
</style>
