<script setup lang="ts">
import { computed } from 'vue';
import { Monitor, Moon, Sun, Palette, Pipette, Image, Layers, Square, Waves, Droplets, CloudFog, PanelsTopLeft, Blend, GlassWater, Pencil } from 'lucide-vue-next';
import SettingsColorPalette from './SettingsColorPalette.vue';
import CustomSkinModal from './CustomSkinModal.vue';
import SettingsNumberControl from './SettingsNumberControl.vue';
import { useSettingsThemeControls, type BackgroundChoice } from '../../composables/useSettingsThemeControls';

const { theme, patchTheme, showCustomModal, selectedTheme, background, selectTheme, selectBackground, disabledReason } = useSettingsThemeControls();
const themes = [
  { id: 'system', label: '跟随系统', icon: Monitor },
  { id: 'dark', label: '深色', icon: Moon },
  { id: 'light', label: '浅色', icon: Sun },
] as const;
const effects = [
  { id: 'default', label: '默认', icon: Square, hint: '仅使用当前主题，关闭背景效果和窗口材质' },
  { id: 'solid', label: '纯色背景', icon: Palette, hint: '选择背景颜色' },
  { id: 'custom', label: '自定义背景', icon: Image, hint: '选择或编辑图片、视频背景' },
  { id: 'transparent', label: '透明', icon: Layers, hint: '透出窗口背后的内容，可调节背景不透明度' },
  { id: 'static', label: '封面模糊', icon: Droplets, hint: '使用当前歌曲的模糊封面' },
  { id: 'mist', label: '雾染', icon: CloudFog, hint: '跟随封面颜色变化' },
  { id: 'flow', label: '流光', icon: Waves, hint: '持续动画会增加 GPU 开销' },
  { id: 'blur', label: '毛玻璃', icon: GlassWater, hint: '模糊窗口背后的内容，可调节遮罩浓度' },
  { id: 'acrylic', label: '亚克力', icon: Blend, hint: '模糊透出窗口背后的内容' },
  { id: 'mica', label: '云母', icon: PanelsTopLeft, hint: '取色于桌面壁纸，不透出其他窗口' },
] as const satisfies readonly { id: BackgroundChoice; label: string; icon: typeof Monitor; hint: string }[];
const choices = computed(() => effects.map(item => ({ ...item, reason: disabledReason(item.id) })));
const accents = ['#ec4141', '#e57924', '#15966e', '#088ea8', '#3275e5', '#8855d9', '#d74788'];
const colors = ['#f6efe5', '#f9e1e2', '#dce9e5', '#dae7fa', '#e7def6', '#33445e', '#244942', '#312d39'];
const tuning = computed(() => {
  const item = choices.value.find(choice => choice.id === background.value);
  if (!item || item.reason) return null;
  if (item.id === 'solid') return { item, key: 'solidColor', label: '背景颜色' } as const;
  if (item.id === 'blur') return { item, key: 'windowBlurTint', label: '遮罩浓度' } as const;
  if (item.id === 'transparent') return { item, key: 'windowTransparentOpacity', label: '背景不透明度' } as const;
  if (item.id === 'mica' || item.id === 'acrylic') return { item, key: null, label: '失去焦点时保持材质效果' } as const;
  return null;
});
function setTuning(value: number) {
  if (tuning.value?.key && tuning.value.key !== 'solidColor') patchTheme({ [tuning.value.key]: value });
}
</script>

<template>
  <div class="appearance w-full space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
    <section aria-labelledby="theme-heading">
      <h2 id="theme-heading">主题</h2>
      <div class="cards themes">
        <button v-for="item in themes" :key="item.id" type="button" class="card" :aria-pressed="selectedTheme === item.id" @click="selectTheme(item.id)">
          <component :is="item.icon" :size="18" aria-hidden="true" />{{ item.label }}
        </button>
      </div>
      <div class="material-panel">
        <div class="material-row">
          <span class="material-label">
            <Pipette :size="17" aria-hidden="true" />
            <strong>强调色</strong>
          </span>
          <SettingsColorPalette label="强调色" :colors="accents" :value="theme.accentColor ?? accents[0]"
            @select="patchTheme({ accentColor: $event })" />
        </div>
      </div>
    </section>
    <section aria-labelledby="effects-heading">
      <h2 id="effects-heading">背景与材质</h2>
      <div class="cards effects">
        <div v-for="item in choices" :key="item.id" class="effect" :title="item.reason || item.hint"
          :tabindex="item.reason ? 0 : undefined" :aria-label="item.reason ? item.label + '，' + item.reason : undefined">
          <button type="button" class="card" :disabled="!!item.reason" :aria-pressed="background === item.id" @click="selectBackground(item.id)">
            <component :is="item.icon" :size="17" aria-hidden="true" />{{ item.label }}
            <span v-if="item.id === 'flow'" class="gpu">高 GPU</span>
            <Pencil v-if="item.id === 'custom'" class="edit" :size="13" aria-hidden="true" />
          </button>
        </div>
      </div>
      <Transition name="expand">
        <div v-if="tuning" class="material-options">
          <div class="material-clip">
            <div class="material-panel">
              <Transition name="swap">
                <div :key="tuning.item.id" class="material-row">
                  <label :for="'level-' + tuning.item.id" class="material-label">
                    <component :is="tuning.item.icon" :size="17" aria-hidden="true" />
                    <strong>{{ tuning.item.label }}</strong>
                    <span aria-hidden="true">·</span>{{ tuning.label }}
                  </label>
                  <SettingsColorPalette v-if="tuning.key === 'solidColor'" picker-id="level-solid" label="背景颜色" :colors="colors"
                    :value="theme.solidColor ?? '#dce9e5'" @select="patchTheme({ solidColor: $event })" />
                  <SettingsNumberControl v-else-if="tuning.key" class="slider" :slider-id="'level-' + tuning.item.id"
                    :model-value="theme[tuning.key]" :min="0" :max="100" :button-step="5" unit="%"
                    :default-value="50" :label="tuning.item.label + ' · ' + tuning.label" @update:model-value="setTuning" />
                  <input v-else :id="'level-' + tuning.item.id" type="checkbox" :checked="theme.retainMaterialOnUnfocus"
                    @change="patchTheme({ retainMaterialOnUnfocus: !theme.retainMaterialOnUnfocus })" />
                </div>
              </Transition>
            </div>
          </div>
        </div>
      </Transition>
    </section>
    <CustomSkinModal v-if="showCustomModal" @close="showCustomModal = false" />
  </div>
</template>

<style scoped>
.appearance { container-type:inline-size; }
h2 { display:flex; align-items:center; gap:8px; font-size:14px; font-weight:700; margin-bottom:12px; }
h2::before { content:''; width:4px; height:16px; border-radius:3px; background:var(--app-accent); }
.cards { display:grid; gap:12px; }
.themes { grid-template-columns:repeat(3,minmax(0,1fr)); }
.effects { grid-template-columns:repeat(5,minmax(0,1fr)); }
.card { display:flex; align-items:center; gap:10px; position:relative; width:100%; height:100%; padding:14px 16px; border:1px solid rgb(128 128 128 / 16%); border-radius:12px; font-size:14px; font-weight:600; text-align:left; cursor:pointer; transition:background-color 160ms,border-color 160ms; }
.card svg { flex:none; }
.themes .card { align-items:flex-start; flex-direction:column; gap:8px; }
.card:hover:not(:disabled) { background:var(--hover-surface); border-color:color-mix(in srgb, var(--app-accent) 40%, transparent); }
.card[aria-pressed=true]:not(:disabled) { color:var(--panel-surface-accent); border-color:var(--app-accent); background:color-mix(in srgb, var(--app-accent) 8%, transparent); }
.card:disabled { opacity:.38; filter:grayscale(1); pointer-events:none; }
.effect:has(:disabled) { cursor:not-allowed; }
.card:focus-visible, .effect:focus-visible { outline:2px solid var(--app-accent); outline-offset:3px; }
.edit { margin-left:auto; opacity:.65; }
.gpu { font-size:10px; padding:2px 5px; border-radius:5px; color:var(--panel-surface-accent); background:color-mix(in srgb, var(--app-accent) 10%, transparent); }
.material-options { display:grid; grid-template-rows:1fr; }
.material-clip { min-height:0; overflow:hidden; }
.material-panel {
  display:grid;
  grid-template-columns:minmax(0,1fr);
  margin-top:12px;
  padding:12px 16px;
  border:1px solid rgb(15 23 42 / 8%);
  border-radius:12px;
  background:rgb(15 23 42 / 3%);
}
.dark .material-panel { background:rgb(255 255 255 / 4%); border-color:rgb(255 255 255 / 7%); }
.material-row { grid-area:1 / 1; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; min-height:30px; }
.material-label { display:flex; align-items:center; gap:7px; font-size:13px; }
label.material-label { cursor:pointer; }
.material-label svg { color:var(--panel-surface-accent); margin-right:3px; }
.material-label strong { font-weight:600; }
.material-label span { opacity:.55; }
.material-row input[type="checkbox"] { width:16px; height:16px; accent-color:var(--app-accent); cursor:pointer; }
.slider { flex:1 1 300px; max-width:420px; min-width:0; }
.expand-enter-active, .expand-leave-active { transition:grid-template-rows 220ms ease, opacity 220ms ease; }
.expand-enter-from, .expand-leave-to { grid-template-rows:0fr; opacity:0; }
.swap-enter-active, .swap-leave-active { transition:opacity 160ms ease; }
.swap-enter-from, .swap-leave-to { opacity:0; }
.swap-leave-active, .expand-leave-active { pointer-events:none; }
@media (prefers-reduced-motion:reduce) {
  .expand-enter-active, .expand-leave-active, .swap-enter-active, .swap-leave-active { transition:none; }
}
@container (max-width:850px) {
  .effects { grid-template-columns:repeat(3,minmax(0,1fr)); }
  .effect:first-child { grid-column:1 / -1; }
}
@container (max-width:540px) {
  .effects { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .card { padding:12px; gap:7px; }
  .effect:first-child { grid-column:auto; }
}
@container (max-width:310px) { .effects,.themes { grid-template-columns:1fr; } }
</style>
