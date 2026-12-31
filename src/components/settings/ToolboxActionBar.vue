<script setup lang="ts">
import { computed } from 'vue';
import { LoaderCircle, Undo2 } from 'lucide-vue-next';
import AppCheckbox from '../common/AppCheckbox.vue';
import { useToolboxStore } from '../../features/toolbox/store';

const emit = defineEmits<{ apply: []; undo: []; reset: [] }>();
const store = useToolboxStore();
const filtered = computed(() => store.filter !== 'all' || !!store.query.trim());
const actionName = computed(() => {
  if (store.isRefreshingLibrary) return '正在同步…';
  if (store.isUndoing) return '正在撤销…';
  if (store.isApplying) return '正在改名…';
  return `${filtered.value ? '应用筛选内所选' : '应用所选'} (${store.selectionSummary.selectedCount})`;
});
</script>

<template>
  <section v-if="store.hasTarget || store.undoBatch" class="mt-5">
    <div v-if="store.actionError" role="alert" class="mb-3 rounded-lg bg-red-500/5 px-3 py-2 text-[var(--accent-ink)] break-all">
      {{ store.actionError }}
    </div>
    <div v-else-if="store.lastApplyResult && !store.isApplying" role="status" class="mb-3 flex flex-wrap items-center justify-between gap-2 app-text-secondary">
      <span>
        已重命名 {{ store.lastApplyResult.success_count }} 项
        <span v-if="store.lastApplyResult.sidecar_count"> · 同步歌词 {{ store.lastApplyResult.sidecar_count }} 个</span>
        <span v-if="store.lastApplyResult.failures.length" class="text-[var(--accent-ink)]"> · 失败 {{ store.lastApplyResult.failures.length }} 项</span>
        <span v-if="store.libraryRefreshed"> · 音乐库已同步</span>
      </span>
      <button type="button" class="hover:text-brand" :disabled="store.busy || !!store.editingPath" @click="emit('reset')">处理另一个文件夹</button>
    </div>
  </section>
  <footer v-if="store.hasTarget || store.undoBatch" class="action-bar ui-glass-surface">
    <div v-if="store.hasTarget" aria-live="polite">
      {{ filtered ? '筛选内已选' : '已选' }}
      <strong class="text-[var(--accent-ink)]">{{ store.selectionSummary.selectedCount }}</strong>
      / {{ store.selectionSummary.selectableCount }} 个可改名文件
    </div>
    <label class="flex items-center gap-2 text-xs app-text-secondary">
      <AppCheckbox :checked="store.autoRefresh" :disabled="store.isApplying" aria-label="应用后自动刷新音乐库" @change="store.autoRefresh = $event" />
      应用后自动刷新音乐库
    </label>
    <div class="ml-auto flex items-center gap-2">
      <button type="button" class="tool-button" :disabled="!store.canUndo"
        :title="store.undoBatch ? '撤销 ' + store.undoBatch.path + ' 中的最近一次改名' : '可撤销本次运行期间最近一次改名'" @click="emit('undo')">
        <Undo2 :size="15" />撤销上次
      </button>
      <button type="button" class="tool-button primary" :disabled="!store.canApply" @click="emit('apply')">
        <LoaderCircle v-if="store.isApplying" :size="15" class="animate-spin" />{{ actionName }}
      </button>
    </div>
  </footer>
</template>

<style scoped>
.action-bar {
  position: sticky;
  bottom: -16px;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 18px;
  padding: 12px 14px;
  border-radius: 10px;
  box-shadow: 0 -4px 18px rgb(0 0 0 / 3%);
}
</style>
