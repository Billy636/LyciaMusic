<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { ChevronDown, RotateCcw } from 'lucide-vue-next';
import { libraryApi } from '../../services/tauri/libraryApi';
import type { ArtistRules } from '../../types';
import { defaultArtistRules } from './libraryScanOptions';

const props = withDefaults(defineProps<{ modelValue?: ArtistRules; disabled?: boolean }>(), {
  modelValue: defaultArtistRules,
});
const emit = defineEmits<{ 'update:modelValue': [rules: ArtistRules] }>();
const modes = [
  { id: 'all', label: '全部拆分', example: 'A/B 和 A / B' },
  { id: 'spaced', label: '仅两侧有空格', example: 'A / B' },
  { id: 'off', label: '不拆分', example: '保留斜杠' },
] as const;
const choices = [';', '；', '、', 'feat.', 'ft.', '&', ',', '，', 'with', 'x', '／'];
const panelId = useId();
const expanded = ref(false);
const sample = ref('澤野弘之/Gemie/mpi/Yosh');
const preview = ref<string[]>([]);
const error = ref('');
const loading = ref(false);
const custom = ref(props.modelValue.separators.filter(s => !choices.includes(s)).join('\n'));
const customItems = computed(() => custom.value.split('\n').map(s => s.trim()).filter(Boolean));
const isPreset = (value: string) => value === '/' || choices.includes(value.toLowerCase());
const summary = computed(() => {
  const slash = { all: '拆分 A/B', spaced: '仅拆分 A / B', off: '保留斜杠' }[props.modelValue.slash];
  const count = props.modelValue.exceptions.filter(s => s.trim()).length;
  return count ? `${slash} · ${count} 个例外` : slash;
});

function patch(change: Partial<ArtistRules>) {
  emit('update:modelValue', { ...props.modelValue, ...change });
}

function toggle(value: string) {
  const current = props.modelValue.separators;
  patch({ separators: current.includes(value) ? current.filter(s => s !== value) : [...current, value] });
}

function updateCustom(value: string) {
  custom.value = value;
  const selected = props.modelValue.separators.filter(s => choices.includes(s));
  const extra = customItems.value.filter(s => !isPreset(s));
  patch({ separators: [...new Set([...selected, ...extra])] });
}

function reset() {
  custom.value = '';
  emit('update:modelValue', defaultArtistRules());
}

watch([expanded, sample, () => props.modelValue], ([open, artist, rules], _, onCleanup) => {
  if (!open) return;
  loading.value = true;
  error.value = '';
  let active = true;
  const timer = setTimeout(async () => {
    try {
      const names = await libraryApi.previewArtistRules(rules, artist);
      if (active) preview.value = names;
    } catch (reason) {
      if (active) error.value = String(reason);
    } finally {
      if (active) loading.value = false;
    }
  }, 150);
  onCleanup(() => { active = false; clearTimeout(timer); });
});
</script>

<template>
  <section class="artist-rules">
    <button type="button" class="heading" :aria-expanded="expanded" :aria-controls="panelId"
      :disabled="disabled" @click="expanded = !expanded">
      <span>歌手分隔规则</span>
      <small>{{ summary }}</small>
      <ChevronDown :size="17" :class="{ closed: !expanded }" aria-hidden="true" />
    </button>
    <fieldset v-show="expanded" :id="panelId" :disabled="disabled" aria-label="歌手分隔规则">
      <div class="row">
        <strong>斜杠 /</strong>
        <button type="button" class="reset" @click="reset"><RotateCcw :size="13" />恢复推荐规则</button>
      </div>
      <div class="modes">
        <button v-for="mode in modes" :key="mode.id" type="button" :aria-pressed="modelValue.slash === mode.id"
          @click="patch({ slash: mode.id })">
          {{ mode.label }}<small>{{ mode.example }}</small>
        </button>
      </div>
      <strong>其他分隔符</strong>
      <div class="choices">
        <label v-for="value in choices" :key="value">
          <input type="checkbox" :checked="modelValue.separators.includes(value)" @change="toggle(value)">
          {{ value }}
        </label>
      </div>
      <small>英文单词两侧需有空格，忽略大小写。feat. 和 ft. 也匹配省略句点的写法。</small>
      <div class="lists">
        <label>自定义分隔符
          <textarea rows="3" spellcheck="false" placeholder="每行一个，例如 + 或 |" :value="custom"
            @input="updateCustom(($event.target as HTMLTextAreaElement).value)" />
        </label>
        <label>保留完整名称
          <textarea rows="3" spellcheck="false" placeholder="每行一个歌手或组合名" :value="modelValue.exceptions.join('\n')"
            @input="patch({ exceptions: ($event.target as HTMLTextAreaElement).value.split('\n') })" />
        </label>
      </div>
      <small v-if="customItems.some(isPreset)" role="alert">已忽略自定义列表中与上方选项重复的分隔符，请直接在上方选择。</small>
      <small>每行填写一项。例外名称不区分大小写，与其他歌手合作时也会保留。</small>
      <label class="tag-option">
        <input type="checkbox" :checked="modelValue.splitTaggedNames"
          @change="patch({ splitTaggedNames: ($event.target as HTMLInputElement).checked })">
        <span>也拆分多值标签和 ARTISTS 标签中的每个名称
          <small>仅当这些标签里仍有多位歌手写在一起时开启。</small>
        </span>
      </label>
      <div class="preview">
        <label>拆分预览
          <input v-model="sample" type="text" placeholder="粘贴歌曲的歌手字段" spellcheck="false">
        </label>
        <div class="result" aria-live="polite" :aria-busy="loading">
          <small v-if="loading">解析中…</small>
          <small v-else-if="error" role="alert">{{ error }}</small>
          <small v-else-if="!preview.length">输入歌手名称查看结果</small>
          <template v-else>
            <small>{{ preview.length }} 位</small>
            <span v-for="name in preview" :key="name">{{ name }}</span>
          </template>
        </div>
      </div>
      <small>保存后更新曲库中的歌手归类，保留手动归类，不改写文件。</small>
    </fieldset>
  </section>
</template>

<style scoped>
.artist-rules { border-bottom: 1px solid var(--scan-border); font-size: 13px; }
button, input, textarea { font: inherit; color: inherit; }
button { background: transparent; border: 0; padding: 0; cursor: pointer; }
.heading, .row, .reset, .choices, .result { display: flex; align-items: center; gap: 8px; }
.heading { width: 100%; min-height: 58px; font-size: 14px; font-weight: 500; text-align: left; }
.heading small { margin-left: auto; font-weight: 400; }
.heading svg { flex: none; margin: 0 6px; }
.closed { transform: rotate(-90deg); }
fieldset { min-width: 0; border: 0; margin: 0; padding: 0 0 18px; display: grid; gap: 8px; }
strong, .lists label, .preview label { font-weight: 500; }
small { color: var(--app-text-secondary); font-size: 12px; line-height: 1.6; }
.reset { margin-left: auto; font-size: 12px; color: var(--app-text-secondary); padding: 4px; }
.modes, .lists { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 6px; }
.modes button, .choices label, textarea, input[type=text] { border: 1px solid var(--scan-border); border-radius: 8px; background: var(--scan-format-bg); }
.modes button { padding: 8px 2px; }
.modes small { display: block; margin-top: 2px; }
.tag-option { display: flex; gap: 8px; margin-top: 6px; cursor: pointer; }
.tag-option small { display: block; margin-top: 3px; }
.tag-option input[type=checkbox] { align-self: flex-start; margin-top: 3px; }
.choices, .result { flex-wrap: wrap; }
.choices label { display: flex; align-items: center; gap: 6px; padding: 6px 10px; cursor: pointer; }
input[type=checkbox] { margin: 0; accent-color: var(--app-accent); }
.modes button[aria-pressed=true], .choices label:has(:checked) {
  border-color: color-mix(in srgb, var(--app-accent) 65%, var(--scan-border));
  background: color-mix(in srgb, var(--app-accent) 9%, var(--scan-format-bg));
}
.lists { grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 6px 0 0; }
textarea, input[type=text] { display: block; width: 100%; margin-top: 6px; padding: 7px 10px; line-height: 1.55; font-weight: 400; resize: vertical; }
.preview { margin-top: 5px; border-radius: 10px; padding: 12px; background: var(--scan-surface); min-width: 0; }
.result { margin-top: 8px; min-height: 26px; overflow-wrap: anywhere; }
.result span { border-radius: 6px; padding: 3px 8px; background: var(--scan-format-bg); }
button:enabled:hover, .choices label:hover { background: var(--scan-hover); }
:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
:disabled { cursor: not-allowed; }
@media (max-width: 440px) { .lists { grid-template-columns: 1fr; } .heading { flex-wrap: wrap; } }
</style>
