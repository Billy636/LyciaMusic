<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { open } from '@tauri-apps/plugin-dialog';
import { ChevronDown, ExternalLink, FolderOpen, Music2, RefreshCw, Wrench } from 'lucide-vue-next';
import { useToast } from '../../composables/toast';
import { usePlayerCore } from '../../composables/playerCore';
import { useDuplicateSongsStore } from '../../features/duplicates/store';
import { folderPathKey } from '../../utils/folderMove';
import { useSettingsStore } from '../../features/settings/store';
import { useToolboxStore } from '../../features/toolbox/store';
import AppCheckbox from '../common/AppCheckbox.vue';
import ModernModal from '../common/ModernModal.vue';
import ToolboxActionBar from './ToolboxActionBar.vue';
import ToolboxFileTable from './ToolboxFileTable.vue';
import ToolboxRulesPanel from './ToolboxRulesPanel.vue';
import ToolboxTemplatePanel from './ToolboxTemplatePanel.vue';

const { showToast } = useToast();
const settingsStore = useSettingsStore();
const store = useToolboxStore();
const choosingFolder = ref(false);
const showTools = ref(false);
const toolsId = useId();
const confirmAction = ref<'apply' | 'undo' | null>(null);
const locked = computed(() => store.isApplying || choosingFolder.value || !!confirmAction.value);
const isUndo = computed(() => confirmAction.value === 'undo');
const confirmContent = computed(() => {
  if (isUndo.value) return `将恢复「${store.undoBatch?.path}」中上次改名的 ${store.undoBatch?.count} 个音频文件及配套歌词。若文件被修改或原名被占用，将停止撤销。`;
  const scope = store.query.trim() || store.filter !== 'all' ? '仅处理当前筛选中勾选的文件。' : '';
  return `${scope}「${store.targetPath}」中的 ${store.selectionSummary.selectedCount} 个音频文件及对应的同名歌词将一并改名。可在本次运行期间撤销最近一次改名。`;
});

onMounted(store.openWorkbench);
onBeforeUnmount(store.closeWorkbench);

async function selectTargetFolder() {
  if (locked.value) return;
  choosingFolder.value = true;
  try {
    const selected = await open({ directory: true, multiple: false, title: '选择要整理的文件夹' });
    if (typeof selected === 'string') store.setTargetPath(selected);
  } catch (error) {
    showToast(`选择文件夹失败，${error}`, 'error');
  } finally {
    choosingFolder.value = false;
  }
}

function toggleTools() {
  if (!showTools.value) store.refreshMusicTagPath();
  showTools.value = !showTools.value;
}

async function changeMusicTagPath() {
  try {
    if (await store.changeMusicTagPath()) showToast('MusicTag 程序路径已更新', 'success');
  } catch (error) {
    showToast(`选择 MusicTag 失败，${error}`, 'error');
  }
}

async function launchMusicTag(target: 'folder' | 'selection') {
  const scope = target === 'selection' ? `${store.selectionSummary.selectedCount} 首歌曲` : '当前文件夹';
  try {
    if (await store.launchMusicTagForTarget(target)) {
      showToast(`已将${scope}发送给 MusicTag，保存标签后请重新扫描`, 'success');
    }
  } catch (error) {
    showToast(`打开 MusicTag 失败，${error}`, 'error');
  }
}

async function launchLddc() {
  if (await store.launchLddc()) {
    showToast('LDDC 已启动，请在软件中选择歌曲或文件夹并匹配歌词', 'success');
  } else if (store.lddcError) {
    showToast(`打开 LDDC 失败，${store.lddcError}`, 'error');
  }
}

async function changeLddcPath() {
  if (await store.changeLddcPath()) showToast('LDDC 程序路径已更新', 'success');
  else if (store.lddcError) showToast(`选择 LDDC 失败，${store.lddcError}`, 'error');
}

async function performAction() {
  const undo = isUndo.value;
  confirmAction.value = null;
  const duration = settingsStore.settings.libraryMinDurationSeconds;
  const duplicates = useDuplicateSongsStore();
  if (duplicates.isApplying) {
    showToast('正在处理重复歌曲，请等待当前操作完成', 'info');
    return;
  }
  const { runToolboxRename } = usePlayerCore().libraryDomain;
  const result = await runToolboxRename(applyMovedPaths => {
    const sync: typeof applyMovedPaths = async paths => {
      const changed = new Set(paths.map(move => folderPathKey(move.old_path)));
      if (duplicates.isScanning || duplicates.hasScannedPath(changed)) {
        duplicates.cancelScan();
        duplicates.invalidateResults();
      }
      await applyMovedPaths(paths);
    };
    return undo ? store.undoRename(duration, sync) : store.applySelected(duration, sync);
  }).catch(error => {
    store.actionError = error instanceof Error ? error.message : String(error);
    return null;
  });
  if (store.actionError) showToast(store.actionError, 'error');
  else if (result?.failures.length) showToast(`已改名 ${result.success_count} 项，${result.failures.length} 项失败`, 'error');
  else if (result) {
    const lyrics = result.sidecar_count ? `，${result.sidecar_count} 个配套歌词` : '';
    showToast(`已${undo ? '恢复' : '重命名'} ${result.success_count} 个音频文件${lyrics}`, 'success');
    if (store.autoRefresh && !store.libraryRefreshed) showToast('音乐库刷新失败，请在音乐库设置中重新扫描', 'error');
  }
}
</script>

<template>
  <div class="file-organizer text-gray-800 dark:text-gray-100">
    <header class="flex items-start justify-between gap-4">
      <div>
        <h2 class="flex items-center gap-2 text-base font-semibold">
          <span class="h-4 w-1 rounded-full bg-brand"></span>歌曲文件整理
        </h2>
        <p class="mt-1.5 text-xs leading-5 app-text-secondary">根据歌曲标签批量重命名，缺少所需标签时使用清理规则。不会改写音频标签。</p>
      </div>
      <button type="button" class="tool-button tools-toggle" :aria-controls="toolsId" :aria-expanded="showTools" :disabled="locked" @click="toggleTools">
        <Wrench :size="15" />外部工具<ChevronDown :size="14" class="tools-chevron" aria-hidden="true" />
      </button>
    </header>

    <div :id="toolsId" class="tools-panel" :class="{ 'is-open': showTools }" :inert="!showTools" :aria-hidden="!showTools">
      <div class="tools-inner">
        <div class="divide-y divide-[var(--settings-divider)] px-1 pt-3">
          <div class="tool-row">
            <div>
              <div class="tool-title">
                <h3 class="font-medium">MusicTag 获取标签</h3>
                <span v-if="store.musicTagConfigured" class="configured" :title="store.musicTagPath">已配置</span>
                <button type="button" class="tool-path" :disabled="store.isMusicTagBusy"
                  :title="store.musicTagPath || '使用外部软件 MusicTag 获取标签信息，需自行下载'"
                  :aria-label="store.musicTagConfigured ? '更换 MusicTag 程序' : '选择 MusicTag 程序'" @click="changeMusicTagPath">
                  {{ store.musicTagConfigured ? '更换程序' : '选择程序' }}
                </button>
              </div>
              <p class="mt-1 text-xs leading-5 app-text-secondary">支持传入路径，可直接打开勾选的歌曲或当前文件夹。</p>
            </div>
            <div class="tool-actions">
              <button type="button" class="tool-button" :disabled="!store.canApply || locked || store.isMusicTagBusy"
                title="用 MusicTag 打开当前筛选范围内勾选的歌曲" @click="launchMusicTag('selection')">
                <Music2 :size="14" />打开所选歌曲 ({{ store.selectionSummary.selectedCount }})
              </button>
              <button type="button" class="tool-button" :disabled="!store.hasTarget || locked || store.isMusicTagBusy"
                title="用 MusicTag 打开当前文件夹" @click="launchMusicTag('folder')">
                <FolderOpen :size="14" />打开文件夹
              </button>
            </div>
          </div>
          <div class="tool-row">
            <div>
              <div class="tool-title">
                <h3 class="font-medium">LDDC 获取歌词</h3>
                <span v-if="store.lddcConfigured" class="configured" :title="store.lddcPath">已配置</span>
                <button type="button" class="tool-path" :disabled="store.isLddcBusy" :title="store.lddcPath || '选择 LDDC 可执行文件'"
                  :aria-label="store.lddcConfigured ? '更换 LDDC 程序' : '选择 LDDC 程序'" @click="changeLddcPath">
                  {{ store.lddcConfigured ? '更换程序' : '选择程序' }}
                </button>
              </div>
              <p class="mt-1 text-xs leading-5 app-text-secondary">不支持路径参数。仅打开软件，歌曲或文件夹需在 LDDC 中选择。</p>
            </div>
            <button type="button" class="tool-button" :disabled="store.isLddcBusy" :aria-busy="store.isLddcBusy" @click="launchLddc">
              <ExternalLink :size="14" />{{ store.isLddcBusy ? '请稍候…' : '打开 LDDC' }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <section class="folder-bar" aria-label="整理范围" :inert="!!store.editingPath">
      <FolderOpen class="shrink-0 text-brand" :size="19" />
      <span class="min-w-0 flex-1 truncate select-text" :title="store.targetPath">
        {{ store.targetPath || '选择要整理的音乐文件夹' }}
      </span>
      <label class="flex shrink-0 items-center gap-2 app-text-secondary">
        <AppCheckbox :checked="store.recursive" :disabled="locked" aria-label="包含子文件夹" @change="store.setRecursive" />
        包含子文件夹
      </label>
      <button type="button" class="tool-button" :class="{ primary: !store.hasTarget }" :disabled="locked" @click="selectTargetFolder">
        {{ store.hasTarget ? '更换文件夹' : '选择文件夹' }}
      </button>
      <button v-if="store.hasTarget" type="button" class="tool-button" :disabled="locked || store.busy || !!store.templateError" @click="store.refreshPreview()">
        <RefreshCw :size="14" :class="{ 'animate-spin': store.isScanning }" />重新扫描
      </button>
    </section>

    <div class="work-area" :inert="locked">
      <div class="controls" :inert="!!store.editingPath">
        <ToolboxRulesPanel />
        <ToolboxTemplatePanel />
      </div>
      <ToolboxFileTable />
    </div>
    <ToolboxActionBar @apply="confirmAction = 'apply'" @undo="confirmAction = 'undo'" @reset="store.resetWorkbench()" />
    <ModernModal :visible="!!confirmAction" :title="isUndo ? '撤销上次改名？' : '确认批量重命名？'"
      :content="confirmContent" :confirm-text="isUndo ? '确认撤销' : '确认改名'" @confirm="performAction" @cancel="confirmAction = null" />
  </div>
</template>

<style scoped>
.file-organizer {
  container: organizer / inline-size;
  padding: 8px 20px 0;
  font-size: 13px;
  --organizer-border: rgb(128 128 128 / 19%);
}
.file-organizer :deep(button:not(:disabled)) { cursor: pointer; }
.file-organizer :deep(button:disabled) { cursor: not-allowed; opacity: .48; }
.file-organizer :deep(button:focus-visible) { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.file-organizer :deep(.tool-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-shrink: 0;
  min-height: 34px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--organizer-border);
  background-color: rgb(255 255 255 / 25%);
  font-size: 13px;
  white-space: nowrap;
  transition: color .15s, border-color .15s, background-color .15s;
}
.dark .file-organizer :deep(.tool-button) { background-color: rgb(255 255 255 / 5%); }
.file-organizer :deep(.tool-button:hover:not(:disabled)) { border-color: var(--app-accent); color: var(--app-accent); }
.file-organizer :deep(.tool-button.primary) { color: white; background: var(--app-accent); border-color: transparent; }
.file-organizer :deep(.tool-button.primary:hover:not(:disabled)) { color: white; background: color-mix(in srgb, var(--app-accent) 89%, black); }
.tools-panel { display: grid; grid-template-rows: 0fr; opacity: 0; }
.tools-panel.is-open { grid-template-rows: 1fr; opacity: 1; }
.tools-inner { min-height: 0; overflow: hidden; }
.tools-toggle[aria-expanded="true"] .tools-chevron { transform: rotate(180deg); }
@media (prefers-reduced-motion: no-preference) {
  .tools-panel { transition: grid-template-rows 220ms cubic-bezier(.22, .68, .32, 1), opacity 155ms ease-out; }
  .tools-panel.is-open { transition-duration: 280ms, 200ms; }
  .tools-chevron { transition: transform 220ms ease; }
}
.tool-title, .tool-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
.tool-actions { flex-shrink: 0; }
.configured, .tool-path { font-size: 12px; }
.configured { color: var(--app-text-secondary); }
.tool-path { color: var(--app-text-secondary); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--organizer-border); }
.tool-path:hover { color: var(--app-accent); text-decoration-color: currentColor; }
.tool-row, .folder-bar { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 12px 0; }
.folder-bar { margin: 16px 0 22px; padding: 12px 16px; border: 1px solid var(--organizer-border); border-radius: 10px; }
.work-area { display: grid; grid-template-columns: clamp(218px, 25cqi, 310px) minmax(0, 1fr); gap: 24px; align-items: start; }
.controls { display: grid; gap: 22px; }
.controls[inert], .folder-bar[inert] { opacity: .55; }
@container organizer (max-width: 765px) {
  .tool-row { flex-wrap: wrap; gap: 8px; }
  .work-area { grid-template-columns: minmax(0, 1fr); }
  .controls { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .folder-bar { flex-wrap: wrap; gap: 10px; }
  .folder-bar > span { min-width: 100px; }
}
</style>
