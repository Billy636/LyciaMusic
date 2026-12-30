<script setup lang="ts">
import AppCheckbox from '../common/AppCheckbox.vue';
import { useToolboxStore, type ToolboxRules } from '../../features/toolbox/store';

const store = useToolboxStore();

interface RuleOption {
  key: keyof ToolboxRules;
  label: string;
  example: string;
}

const ruleOptions: RuleOption[] = [
  { key: 'remove_track_prefix', label: '去除序号前缀', example: '01. 歌名.flac → 歌名.flac' },
  { key: 'remove_source_prefix', label: '去除来源前缀', example: '[网易云] 歌名.flac → 歌名.flac' },
  { key: 'replace_underscore', label: '下划线转空格', example: '歌名_歌手.flac → 歌名 歌手.flac' },
  { key: 'collapse_spaces', label: '合并连续空格', example: '歌  名.flac → 歌 名.flac' },
];

const toggleRule = (key: keyof ToolboxRules, value: boolean) => {
  store.patchRules({ [key]: value });
};
</script>

<template>
  <section>
    <h3 class="flex items-center gap-2 text-sm font-semibold">
      <span class="h-4 w-1 rounded-full bg-brand"></span>清理规则
    </h3>
    <p class="mb-2 mt-1.5 text-xs app-text-secondary">仅用于无法套用模板的文件</p>
    <label v-for="option in ruleOptions" :key="option.key" :title="option.example"
      class="flex cursor-pointer items-center gap-2.5 border-b border-[var(--settings-divider)] py-2.5">
      <AppCheckbox :checked="store.rules[option.key]" :aria-label="option.label" @change="toggleRule(option.key, $event)" />
      <span>{{ option.label }}</span>
    </label>
  </section>
</template>
