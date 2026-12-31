<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Files, FolderOpen, LoaderCircle, Pencil, Search, Undo2, X } from 'lucide-vue-next';
import AppCheckbox from '../common/AppCheckbox.vue';
import { isMissingTags, isSelectable, useToolboxStore, type PreviewFilter } from '../../features/toolbox/store';
import type { ToolboxPreviewItem } from '../../services/tauri/contracts';

const store = useToolboxStore();
const filters: Record<PreviewFilter, string> = {
  all: '全部', changed: '待改名', missing: '缺标签', conflict: '冲突', unchanged: '无变化', failed: '失败',
};
const labels: Record<string, string> = { title: '歌名', artist: '歌手', year: '年份', album: '专辑', track: '轨道号' };
const page = ref(1);
const pageSize = 50;
const pageCount = computed(() => Math.max(1, Math.ceil(store.filteredItems.length / pageSize)));
const list = ref<HTMLDivElement>();
const editName = ref('');
const editError = ref('');
const locked = computed(() => store.busy || !!store.editingPath || !!store.templateError);

function differentParts(before: string, after: string) {
  const a = Array.from(before), b = Array.from(after);
  let start = 0, end = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (end < Math.min(a.length, b.length) - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
  return {
    prefix: a.slice(0, start).join(''), suffix: a.slice(a.length - end).join(''),
    removed: a.slice(start, a.length - end).join(''), added: b.slice(start, b.length - end).join(''),
  };
}

function status(row: ToolboxPreviewItem) {
  if (store.applyFailures[row.original_path]) return { label: '失败', reason: store.applyFailures[row.original_path], tone: 'warning' };
  if (row.conflict) {
    const occupied = row.conflict_reason === 'occupied';
    return { label: occupied ? '占用' : '重名', reason: occupied ? '目标文件名已被占用' : '与其他文件的目标名重复', tone: 'warning' };
  }
  if (store.manualNames[row.original_path]) return { label: '手动', reason: '已手动指定文件名', tone: 'manual' };
  if (isMissingTags(row)) {
    const missing = row.missing_fields.map(field => labels[field] ?? field).join('、');
    return { label: missing ? '缺' + missing : '缺标签', reason: '将按清理规则处理', tone: 'missing' };
  }
  if (!row.will_change) return { label: '无变化', reason: '', tone: '' };
  return { label: '模板', reason: '按歌曲标签命名', tone: 'template' };
}

const rows = computed(() => store.filteredItems.slice((page.value - 1) * pageSize, page.value * pageSize).map(item => ({
  item,
  diff: differentParts(item.original_name, item.final_name),
  badge: status(item),
  folder: item.original_path.slice(store.targetPath.length, -item.original_name.length).replace(/^[\\/]+|[\\/]+$/g, ''),
})));

watch([() => store.query, () => store.filter, () => store.targetPath], () => {
  page.value = 1;
  if (list.value) list.value.scrollTop = 0;
});
watch(pageCount, count => { if (page.value > count) page.value = count; });
watch(page, () => { if (list.value) list.value.scrollTop = 0; });
onBeforeUnmount(() => { store.editingPath = ''; });

const extension = (name: string) => name.slice(name.lastIndexOf('.'));

async function startEdit(row: ToolboxPreviewItem) {
  store.editingPath = row.original_path;
  editError.value = '';
  editName.value = row.final_name.slice(0, -extension(row.original_name).length);
  await nextTick();
  const input = list.value?.querySelector<HTMLInputElement>('.name-editor input');
  input?.focus();
  input?.select();
}

function saveName(row: ToolboxPreviewItem) {
  const stem = editName.value.trim();
  const filename = stem + extension(row.original_name);
  if (!stem || /[\\/:*?"<>|\p{Cc}]/u.test(stem) || /\.$/.test(stem)) {
    editError.value = '请输入有效文件名，不能包含路径或特殊字符';
    return;
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)\s*(\.|$)/i.test(stem)) {
    editError.value = '文件名包含系统保留字，请换一个名称';
    return;
  }
  if (filename.length > 255) {
    editError.value = '文件名过长，含扩展名最多 255 个字符';
    return;
  }
  store.setManualName(row.original_path, filename);
}
</script>

<template>
  <section class="min-w-0" :aria-busy="store.isScanning" aria-label="文件预览">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h3 class="flex items-center gap-2 text-sm font-semibold">
        <span class="h-4 w-1 rounded-full bg-brand"></span>文件预览
        <LoaderCircle v-if="store.isScanning" :size="15" class="animate-spin text-brand" />
      </h3>
      <label class="flex cursor-pointer items-center gap-2 text-xs app-text-secondary">
        <AppCheckbox :checked="store.resolveConflicts" :disabled="!!store.editingPath" aria-label="重名自动加序号" @change="store.setResolveConflicts" />
        <span title="自动命名冲突时追加 (2)、(3) 等序号，手动文件名保持不变">重名自动加序号</span>
      </label>
      <label class="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--organizer-border)] px-2.5 py-1.5 focus-within:border-brand">
        <Search :size="15" class="shrink-0 app-text-secondary" />
        <input type="search" v-model="store.query" :disabled="!!store.editingPath" aria-label="搜索文件名或路径"
          placeholder="搜索文件名或路径" class="w-[clamp(120px,15cqi,250px)] min-w-0 bg-transparent outline-none" />
      </label>
    </div>

    <div class="my-3 flex flex-wrap gap-1.5" role="group" aria-label="筛选预览">
      <template v-for="(label, key) in filters" :key="key">
        <button v-if="key !== 'failed' || store.countByFilter.failed > 0" type="button"
          class="filter-button app-text-secondary" :aria-pressed="store.filter === key" :disabled="!!store.editingPath"
          @click="store.filter = key">
          {{ label }} <span v-if="store.hasTarget">{{ store.countByFilter[key] }}</span>
        </button>
      </template>
    </div>

    <div v-if="store.scanError" role="alert" class="message text-red-500">{{ store.scanError }}</div>
    <div v-else-if="!store.hasTarget" class="message app-text-secondary">
      <FolderOpen :size="36" :stroke-width="1.3" />
      <strong class="text-sm font-medium">选择文件夹后自动扫描</strong>
      <p>预览并勾选需要改名的文件，可单独编辑目标文件名。</p>
    </div>
    <div v-else-if="store.templateError" class="message app-text-secondary">请先调整命名模板</div>
    <div v-else-if="!store.previewItems.length" class="message app-text-secondary" role="status">
      <LoaderCircle v-if="store.isScanning" class="animate-spin" :size="26" />
      <Files v-else :size="30" />
      {{ store.isScanning ? '正在扫描文件夹…' : '此范围内没有支持的音频文件' }}
    </div>
    <div v-else-if="!rows.length" class="message app-text-secondary">
      没有符合条件的文件
      <button type="button" class="text-brand" @click="store.clearFilter()">查看全部</button>
    </div>
    <div v-else :class="{ 'opacity-60': store.isScanning }">
      <div class="file-row table-heading app-text-secondary">
        <AppCheckbox :checked="store.selectionSummary.allSelected" :indeterminate="store.selectionSummary.indeterminate"
          :disabled="locked || !store.selectionSummary.selectableCount" aria-label="全选或取消全选当前筛选的可改名文件"
          @change="store.toggleMasterSelection()" />
        <span>当前文件名</span><span></span><span>目标文件名</span><span class="text-center">状态</span>
      </div>
      <div ref="list" class="file-list custom-scrollbar bg-white/25 dark:bg-white/[0.04]">
        <div v-for="{item, diff, badge, folder} in rows" :key="item.original_path" class="file-row">
          <AppCheckbox :checked="store.selectedPaths.has(item.original_path)" :disabled="locked || !isSelectable(item)"
            :aria-label="'选择 ' + item.original_name" @change="store.toggleRow(item.original_path)" />
          <template v-if="store.editingPath === item.original_path">
            <form class="name-editor" @submit.prevent="saveName(item)" @keydown.esc.stop.prevent="store.editingPath = ''">
              <div class="flex w-full items-center gap-2">
                <input v-model="editName" type="text" class="min-w-0 flex-1 rounded border border-brand px-2 py-1 outline-none"
                  aria-label="目标文件名，不含扩展名" @input="editError = ''" />
                <span class="app-text-secondary">{{ extension(item.original_name) }}</span>
                <button type="submit" class="icon text-brand" aria-label="保存文件名" title="保存文件名"><Check :size="16" /></button>
                <button type="button" class="icon" aria-label="取消编辑" title="取消编辑" @click="store.editingPath = ''"><X :size="16" /></button>
              </div>
              <div v-if="editError" role="alert" class="mt-1 text-xs text-red-500">{{ editError }}</div>
            </form>
          </template>
          <template v-else>
            <div class="min-w-0 app-text-secondary" :title="item.original_path">
              <div class="truncate">{{ diff.prefix }}<span class="line-through decoration-current/50">{{ diff.removed }}</span>{{ diff.suffix }}</div>
              <div v-if="folder" class="truncate text-xs opacity-75">{{ folder }}</div>
            </div>
            <ArrowRight :size="14" class="app-text-secondary" />
            <div class="min-w-0" :title="item.final_name">
              <div class="truncate">{{ diff.prefix }}<span class="font-medium text-[var(--accent-ink)]">{{ diff.added }}</span>{{ diff.suffix }}</div>
              <p v-if="store.applyFailures[item.original_path]" class="truncate text-xs text-red-500" :title="badge.reason">{{ badge.reason }}</p>
            </div>
            <span class="badge" :class="badge.tone" :title="[badge.label, badge.reason].filter(Boolean).join(' · ')">{{ badge.label }}</span>
            <div class="flex items-center justify-end">
              <button v-if="store.manualNames[item.original_path]" type="button" class="icon" :disabled="locked" title="恢复自动命名"
                :aria-label="'恢复自动命名 ' + item.original_name" @click="store.setManualName(item.original_path)"><Undo2 :size="14" /></button>
              <button type="button" class="icon" :disabled="locked" title="编辑目标文件名"
                :aria-label="'编辑目标文件名 ' + item.original_name" @click="startEdit(item)"><Pencil :size="14" /></button>
            </div>
          </template>
        </div>
      </div>
      <nav v-if="pageCount > 1" class="mt-2 flex items-center justify-end gap-2 text-xs app-text-secondary" aria-label="预览分页">
        <span>共 {{ store.filteredItems.length }} 项</span>
        <button type="button" class="icon" :disabled="locked || page === 1" aria-label="上一页" @click="page--"><ChevronLeft :size="15" /></button>
        <span>{{ page }} / {{ pageCount }}</span>
        <button type="button" class="icon" :disabled="locked || page === pageCount" aria-label="下一页" @click="page++"><ChevronRight :size="15" /></button>
      </nav>
    </div>
  </section>
</template>

<style scoped>
.filter-button { border-radius: 6px; padding: 5px 9px; font-size: 12px; white-space: nowrap; transition: background-color .15s; }
.filter-button span { margin-left: 3px; font-variant-numeric: tabular-nums; }
.filter-button:hover { background: rgb(128 128 128 / 7%); }
.filter-button[aria-pressed="true"] { background: color-mix(in srgb, var(--app-accent) 10%, transparent); color: var(--accent-ink); font-weight: 600; }
.message { display: flex; min-height: 245px; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 20px; border: 1px dashed var(--organizer-border); border-radius: 10px; text-align: center; overflow-wrap: anywhere; }
.file-list { max-height: clamp(235px, 45vh, 570px); overflow-y: auto; border-radius: 0 0 8px 8px; }
.file-row { display: grid; align-items: center; grid-template-columns: 18px minmax(0,1fr) 14px minmax(0,1.15fr) 66px 48px; gap: 8px; padding: 9px 10px; border-bottom: 1px solid var(--settings-divider); }
.file-row:hover { background-color: rgb(128 128 128 / 4%); }
.table-heading { background: rgb(128 128 128 / 6%); border-radius: 8px 8px 0 0; font-size: 12px; }
.icon { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; color: var(--app-text-secondary); }
.icon:hover { color: var(--accent-ink); background: rgb(128 128 128 / 9%); }
.name-editor { grid-column: 2 / -1; }
.badge { justify-self: center; max-width: 100%; border-radius: 5px; background: rgb(128 128 128 / 8%); padding: 2px 6px; font-size: 12px; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.badge.template { color: #168164; background: rgb(16 185 129 / 9%); }
.badge.manual { color: #3e72b6; background: rgb(68 124 210 / 10%); }
.badge.warning { color: var(--accent-ink); background: color-mix(in srgb, var(--app-accent) 10%, transparent); }
.badge.missing { color: #986019; background: rgb(217 155 38 / 10%); }
.dark .badge.template { color: #6ee7b7; }
.dark .badge.manual { color: #93c5fd; }
.dark .badge.missing { color: #facc88; }
</style>
