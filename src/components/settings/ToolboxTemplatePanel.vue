<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { BookmarkPlus, Trash2 } from 'lucide-vue-next';
import { useToast } from '../../composables/toast';
import { localStore } from '../../services/storage/localStore';
import { useToolboxStore, DEFAULT_TOOLBOX_TEMPLATE } from '../../features/toolbox/store';
import SettingsSelect from './SettingsSelect.vue';

const store = useToolboxStore();
const { showToast } = useToast();
const savedKey = 'toolbox_saved_templates';
const saved = localStore.getJson<unknown>(savedKey);
const custom = ref<string[]>(Array.isArray(saved) ? saved.filter(value => typeof value === 'string') : []);
const field = ref<HTMLInputElement>();
const presets = [
  { label: '歌名 - 歌手', value: DEFAULT_TOOLBOX_TEMPLATE },
  { label: '歌手 - 歌名', value: '{artist} - {title}' },
  { label: '轨道. 歌名', value: '{track}. {title}' },
  { label: '轨道. 歌名 - 歌手', value: '{track}. {title} - {artist}' },
  { label: '仅歌名', value: '{title}' },
];
const variables = { title: '歌名', artist: '歌手', album: '专辑', year: '年份', track: '轨道' };

const template = computed({ get: () => store.template, set: value => store.setTemplate(value) });
const isCustom = computed(() => custom.value.includes(template.value));
const isPreset = computed(() => presets.some(item => item.value === template.value));
const templateOptions = computed(() => [
  ...presets,
  ...custom.value.map(value => ({
    value,
    label: '已保存 · ' + value.replace(/\{(\w+)\}/g, (token, key: keyof typeof variables) => variables[key] ?? token),
  })),
  { label: '自定义模板', value: '' },
]);

async function selectTemplate(value: string) {
  if (value) {
    template.value = value;
    return;
  }
  // 等菜单收起后将焦点移交给输入框，保留原模板供用户编辑。
  await nextTick();
  field.value?.focus();
  field.value?.select();
}

async function insertVariable(code: string) {
  const input = field.value;
  if (!input) return;
  const start = input.selectionStart ?? template.value.length;
  const end = input.selectionEnd ?? start;
  const value = `{${code}}`;
  template.value = template.value.slice(0, start) + value + template.value.slice(end);
  await nextTick();
  input.focus();
  input.setSelectionRange(start + value.length, start + value.length);
}

function toggleSaved() {
  if (isCustom.value) {
    custom.value = custom.value.filter(value => value !== template.value);
    showToast('已从常用模板移除', 'info');
  } else {
    custom.value.push(template.value);
    showToast('已保存为常用模板', 'success');
  }
  localStore.setJson(savedKey, custom.value);
}
</script>

<template>
  <section class="min-w-0">
    <h3 class="flex items-center gap-2 text-sm font-semibold">
      <span class="h-4 w-1 rounded-full bg-brand"></span>命名模板
    </h3>
    <SettingsSelect class="template-select mt-3 w-full" label="选择命名模板" hide-label
      :model-value="isPreset || isCustom ? template : ''" :options="templateOptions"
      @update:model-value="selectTemplate" />
    <input ref="field" v-model="template" aria-label="自定义命名模板" :aria-invalid="!!store.templateError"
      class="template-control mt-2 font-mono" placeholder="{title} - {artist}" spellcheck="false" />
    <p v-if="store.templateError" class="mt-1.5 text-xs text-red-500" role="alert">{{ store.templateError }}</p>
    <div class="mt-2.5 flex flex-wrap gap-1.5">
      <button v-for="(label, key) in variables" :key="key" type="button"
        class="rounded-md border border-[var(--organizer-border)] px-2 py-1 text-xs app-text-secondary hover:border-brand hover:text-brand"
        :title="`插入 {${key}}`" @mousedown.prevent @click="insertVariable(key)">+ {{ label }}</button>
    </div>
    <button v-if="!isPreset" type="button" :disabled="!!store.templateError"
      class="mt-3 flex items-center gap-1.5 text-xs app-text-secondary hover:text-brand" @click="toggleSaved">
      <Trash2 v-if="isCustom" :size="14" /><BookmarkPlus v-else :size="14" />
      {{ isCustom ? '移除常用模板' : '保存为常用模板' }}
    </button>
  </section>
</template>

<style scoped>
.template-select :deep(.settings-select-trigger) { min-height: 34px; padding: 6px 9px; }
.template-control {
  width: 100%;
  min-height: 34px;
  padding: 6px 9px;
  border: 1px solid var(--organizer-border);
  border-radius: 7px;
  background: rgb(255 255 255 / 25%);
}
.template-control:focus { outline: 1px solid var(--app-accent); }
.dark .template-control { color-scheme: dark; background: rgb(255 255 255 / 5%); }
</style>
