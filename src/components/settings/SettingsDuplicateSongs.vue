<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { open } from '@tauri-apps/plugin-dialog';
import {
  AlertCircle, Check, ChevronDown, ChevronLeft, ChevronRight, Files, FolderOpen, Headphones,
  Info, Library, LoaderCircle, Pause, Play, Search, ShieldCheck, Sparkles, Trash2, X,
} from 'lucide-vue-next';
import AppCheckbox from '../common/AppCheckbox.vue';
import ModernModal from '../common/ModernModal.vue';
import DuplicateSongGroup from './DuplicateSongGroup.vue';
import DuplicateDeleteDialog from './DuplicateDeleteDialog.vue';
import { duplicateDuration, duplicateKinds, versionLabel, type DuplicateKind } from '../../features/duplicates/matching';
import { useDuplicateAudition } from '../../features/duplicates/useDuplicateAudition';
import { keepPreferences, useDuplicateSongsStore } from '../../features/duplicates/store';
import type { DuplicateDeleteGroup, DuplicateSong } from '../../features/duplicates/types';
import { usePlayerCore } from '../../composables/playerCore';
import { useToast } from '../../composables/toast';
import { fileApi } from '../../services/tauri/fileApi';
import { folderPathKey } from '../../utils/folderMove';

const store = useDuplicateSongsStore();
store.watchMatchOptions();
const { playingPath, switching, audition, stopAudition, auditioning, position, duration, seekTo, currentPath } = useDuplicateAudition();
const seekPreview = ref<number | null>(null);
const currentVersion = computed(() => {
  if (!currentPath.value) return null;
  for (const group of store.activeGroups) {
    const index = group.songs.findIndex(song => song.path === currentPath.value);
    if (index >= 0) return { song: group.songs[index], label: versionLabel(index) };
  }
  return null;
});
async function commitSeek(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber;
  try { await seekTo(value); }
  finally { seekPreview.value = null; }
}
watch(currentPath, () => { seekPreview.value = null; });
watch(currentVersion, version => {
  if (!version && auditioning.value) void stopAudition();
});
const { showToast } = useToast();
const query = ref('');
const page = ref(1);
const pageSize = 12;
const choosingFolder = ref(false);
const filter = ref<DuplicateKind | 'all'>('all');
const settingsExpanded = ref(!store.hasScanned);
const pendingMove = ref<{ paths: string[]; folder: string; bytes: number } | null>(null);
const pendingDelete = ref<{ songs: DuplicateSong[]; groups: DuplicateDeleteGroup[]; hiddenCount: number } | null>(null);
let disposed = false;

const locked = computed(() => store.isScanning || store.isApplying || switching.value || choosingFolder.value || !!pendingMove.value || !!pendingDelete.value);
const matchingGroups = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase();
  if (!keyword) return store.activeGroups;
  return store.activeGroups.filter(group => group.songs.some(song =>
    [song.name, song.title, song.artist, song.album, song.path].some(value => value.toLocaleLowerCase().includes(keyword)),
  ));
});
const counts = computed(() => {
  const byKind = { exact: 0, likely: 0, review: 0 };
  for (const group of matchingGroups.value) byKind[group.kind]++;
  return byKind;
});
const filteredGroups = computed(() => filter.value === 'all' ? matchingGroups.value
  : matchingGroups.value.filter(group => group.kind === filter.value));
const pageCount = computed(() => Math.max(1, Math.ceil(filteredGroups.value.length / pageSize)));
const visibleGroups = computed(() => filteredGroups.value.slice((page.value - 1) * pageSize, page.value * pageSize));
const autoCount = computed(() => filteredGroups.value.filter(group =>
  group.kind !== 'review' && !store.manualGroupIds.has(group.id)).length);
function smartSelect() {
  if (locked.value || !autoCount.value) return;
  store.selectRecommended(filteredGroups.value);
  const skipped = filteredGroups.value.length - autoCount.value;
  showToast(`已按偏好勾选 ${autoCount.value} 组${skipped ? `，跳过 ${skipped} 组已手选或需试听的歌曲` : ''}`, 'info');
}

// Keep choices across searches, but only submit files from the current filter.
const scopedSelection = computed(() => filteredGroups.value.flatMap(group =>
  group.songs.filter(song => store.selectedPaths.has(song.path))));
const scopedBytes = computed(() => scopedSelection.value.reduce((total, song) => total + song.file_size, 0));
const hiddenSelectionCount = computed(() => store.selectedSongs.length - scopedSelection.value.length);
function resetFilter() {
  query.value = '';
  filter.value = 'all';
}
const matchLabel = computed(() => `${store.matchMode === 'tags' ? '歌名与歌手相同' : '文件名相同'}${store.matchDuration ? ' · 时长接近' : ''}`);
const formatBytes = (bytes: number) => bytes >= 1024 ** 3
  ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
  : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
const errorMessage = (error: unknown) => typeof error === 'object' && error !== null && 'message' in error
  ? String(error.message) : String(error);
const moveMessage = computed(() => pendingMove.value
  ? `将选中的 ${pendingMove.value.paths.length} 个文件（${formatBytes(pendingMove.value.bytes)}）移动到「${pendingMove.value.folder}」？${hiddenSelectionCount.value ? `筛选外的 ${hiddenSelectionCount.value} 个文件不参与本次操作。` : ''} 每组至少保留一个版本。仅支持同盘移动，遇到重名文件不会覆盖。`
  : '');

watch([query, filter], () => { page.value = 1; });
watch(() => store.hasScanned, hasScanned => {
  page.value = 1;
  resetFilter();
  settingsExpanded.value = !hasScanned;
});
watch(pageCount, count => { page.value = Math.min(page.value, count); });
onBeforeUnmount(() => { disposed = true; pendingMove.value = null; pendingDelete.value = null; });

async function chooseFolder(preferred = false) {
  if (locked.value) return;
  choosingFolder.value = true;
  try {
    const title = preferred ? '选择优先保留歌曲的文件夹' : '选择重复歌曲扫描文件夹';
    const selected = await open({ directory: true, multiple: false, title });
    if (disposed || typeof selected !== 'string') return;
    if (preferred) {
      store.preferredFolder = selected;
      store.keepPreference = 'folder';
    } else store.folderPath = selected;
  } catch (error) {
    showToast(`选择文件夹失败：${errorMessage(error)}`, 'error');
  } finally { choosingFolder.value = false; }
}

function changePreference(event: Event) {
  const select = event.target as HTMLSelectElement;
  const choice = select.value as keyof typeof keepPreferences;
  if (choice === 'folder' && !store.preferredFolder) {
    select.value = store.keepPreference;
    void chooseFolder(true);
  } else store.keepPreference = choice;
}

async function startScan() {
  if (locked.value) return;
  if (auditioning.value) await stopAudition();
  if (disposed) return;
  resetFilter();
  page.value = 1;
  void store.scan();
}

function toggleSong(path: string) {
  if (locked.value) return;
  if (!store.toggleSong(path)) showToast('每组至少需要保留一个版本', 'info');
}

async function reveal(path: string) {
  try { await fileApi.showInFolder(path); }
  catch (error) { showToast(`无法打开文件位置：${errorMessage(error)}`, 'error'); }
}

async function chooseDestination() {
  if (locked.value || !scopedSelection.value.length) return;
  choosingFolder.value = true;
  const songs = [...scopedSelection.value];
  try {
    const selected = await open({ directory: true, multiple: false, title: '选择同盘的文件夹存放冗余歌曲（建议在扫描范围外）' });
    if (disposed || typeof selected !== 'string') return;
    const moving = songs.filter(song => folderPathKey(song.path.replace(/[/\\][^/\\]+$/, '')) !== folderPathKey(selected));
    if (!moving.length) { showToast('所选歌曲已经在这个文件夹中', 'info'); return; }
    if (moving.length !== songs.length) showToast(`已跳过 ${songs.length - moving.length} 个位于目标文件夹的文件`, 'info');
    pendingMove.value = { paths: moving.map(song => song.path), folder: selected, bytes: moving.reduce((sum, song) => sum + song.file_size, 0) };
  } catch (error) { showToast(`选择目标文件夹失败：${errorMessage(error)}`, 'error'); }
  finally { choosingFolder.value = false; }
}

async function applyMove() {
  const operation = pendingMove.value;
  pendingMove.value = null;
  if (!operation || store.isApplying || store.isScanning) return;
  store.isApplying = true;
  store.applyingAction = 'move';
  try {
    await stopAudition();
    // Recheck the preserved copy on disk: scan results may be older than the files.
    const selected = new Set(operation.paths);
    for (const group of store.activeGroups) {
      if (!group.songs.some(song => selected.has(song.path))) continue;
      let hasRetainedFile = false;
      for (const song of group.songs.filter(song => !selected.has(song.path))) {
        if (await fileApi.fileExists(song.path)) { hasRetainedFile = true; break; }
      }
      if (!hasRetainedFile) throw new Error(`「${group.title}」的保留文件已不存在，请重新扫描后再操作`);
    }
    const moved = await usePlayerCore().libraryDomain.moveFilesToFolder(operation.paths, operation.folder);
    if (moved === operation.paths.length) {
      store.removePaths(operation.paths);
      showToast(`已移动 ${moved} 个冗余文件，保留版本未改动`, 'success');
    } else {
      store.invalidateResults();
      showToast(`已移动 ${moved} 个文件，请重新扫描以更新结果`, 'info');
    }
  } catch (error) {
    store.invalidateResults();
    store.error = `移动未完成：${errorMessage(error)}。请重新扫描后确认文件状态。`;
    showToast(store.error, 'error');
  }
  finally { store.isApplying = false; store.applyingAction = null; }
}

function requestDelete() {
  if (locked.value || !scopedSelection.value.length) return;
  const songs = scopedSelection.value.map(song => ({ ...song }));
  const selected = new Set(songs.map(song => song.path));
  const groups = store.activeGroups.flatMap(group => {
    const deleteFiles = group.songs.filter(song => selected.has(song.path));
    if (!deleteFiles.length) return [];
    return [{
      delete_files: deleteFiles.map(song => ({
        path: song.path,
        expected_size: song.file_size,
        expected_modified_at_ms: song.modified_at_ms,
      })),
      retained_files: group.songs.filter(song => !selected.has(song.path)).map(song => ({
        path: song.path,
        expected_size: song.file_size,
        expected_modified_at_ms: song.modified_at_ms,
      })),
    }];
  });
  if (groups.some(group => !group.retained_files.length)) {
    showToast('每组至少需要保留一个版本，请检查选择', 'error');
    return;
  }
  pendingDelete.value = { songs, groups, hiddenCount: hiddenSelectionCount.value };
}

async function applyDelete(permanent: boolean) {
  const operation = pendingDelete.value;
  pendingDelete.value = null;
  if (!operation || store.isApplying || store.isScanning) return;
  store.isApplying = true;
  store.applyingAction = 'delete';
  store.error = '';
  store.lastDeleteResult = null;
  try {
    await stopAudition();
    const result = await usePlayerCore().libraryDomain.deleteDuplicateSongs(operation.groups, permanent);
    const absentPaths = [...result.deleted_paths, ...result.missing_paths];
    if (absentPaths.length) store.removePaths(absentPaths);
    store.lastDeletePermanent = permanent;
    store.lastDeleteResult = result;
    const message = `${permanent ? '已永久删除' : '已移入回收站'} ${result.deleted_paths.length} 个文件${result.missing_paths.length ? `，${result.missing_paths.length} 个文件原已不存在` : ''}${result.failures.length ? `，${result.failures.length} 个未删除，请查看原因` : ''}`;
    showToast(message, result.failures.length || result.warnings.length ? 'info' : 'success');
  } catch (error) {
    // 命令失联时无法推断哪些文件已删除，必须重新读取磁盘状态。
    store.invalidateResults();
    store.error = `未能确认删除结果：${errorMessage(error)}。请重新扫描并检查文件状态，不要直接重复操作。`;
    showToast(store.error, 'error');
  } finally {
    store.isApplying = false;
    store.applyingAction = null;
  }
}

</script>

<template>
  <div class="duplicate-workbench text-gray-800 dark:text-gray-100">
    <header class="page-intro">
      <h2 class="flex items-center gap-2 text-base font-semibold"><span class="h-4 w-1 rounded-full bg-brand"></span>重复歌曲管理</h2>
      <p class="mt-1.5 text-xs leading-5 app-text-secondary">对比歌曲的音质与来源，切换版本时可从同一位置试听。每组至少保留一份。</p>
    </header>

    <section class="scan-settings" aria-label="重复歌曲扫描设置">
      <div v-if="store.hasScanned && !settingsExpanded" class="compact-settings">
        <div class="compact-scope"><Library v-if="store.scope === 'library'" :size="16" aria-hidden="true" /><FolderOpen v-else :size="16" aria-hidden="true" /><span :title="store.scope === 'library' ? '本地音乐库' : store.folderPath">{{ store.scope === 'library' ? '本地音乐库' : store.folderPath }}</span><span class="compact-rule app-text-secondary">{{ matchLabel }}{{ store.verifyContent ? ' · 核对内容' : '' }}</span></div>
        <div class="compact-actions"><button type="button" class="text-button app-text-secondary" :disabled="locked" :aria-expanded="false" @click="settingsExpanded = true">调整规则<ChevronDown :size="13" aria-hidden="true" /></button><button type="button" class="primary-button" :disabled="locked" @click="startScan"><Search :size="14" aria-hidden="true" />重新扫描</button></div>
      </div>
      <div v-if="settingsExpanded || !store.hasScanned" class="settings-grid">
        <div class="scope-settings">
          <h3 class="field-heading">扫描范围</h3>
          <div class="segmented-control" role="group" aria-label="扫描范围">
            <button type="button" :class="{ active: store.scope === 'library' }" :aria-pressed="store.scope === 'library'" :disabled="locked" @click="store.scope = 'library'"><Library :size="14" aria-hidden="true" />本地音乐库</button>
            <button type="button" :class="{ active: store.scope === 'folder' }" :aria-pressed="store.scope === 'folder'" :disabled="locked" @click="store.scope = 'folder'"><FolderOpen :size="14" aria-hidden="true" />指定文件夹</button>
          </div>
          <button v-if="store.scope === 'folder'" type="button" class="folder-picker app-text-secondary" :disabled="locked" :title="store.folderPath || '选择要扫描的文件夹'" @click="chooseFolder()"><FolderOpen :size="14" aria-hidden="true" /><span>{{ store.folderPath || '选择要扫描的文件夹' }}</span><span class="folder-change">{{ store.folderPath ? '更换' : '选择' }}</span></button>
        </div>
        <div class="rule-settings">
          <h3 class="field-heading">匹配规则</h3>
          <div class="rule-options" role="group" aria-label="匹配规则">
            <button type="button" :class="{ active: store.matchMode === 'tags' }" :aria-pressed="store.matchMode === 'tags'" :disabled="locked" @click="store.matchMode = 'tags'"><span class="radio-dot"><Check v-if="store.matchMode === 'tags'" :size="10" :stroke-width="3" aria-hidden="true" /></span>歌曲名 + 歌手<span class="recommend-tag">推荐</span></button>
            <button type="button" :class="{ active: store.matchMode === 'filename' }" :aria-pressed="store.matchMode === 'filename'" :disabled="locked" @click="store.matchMode = 'filename'"><span class="radio-dot"><Check v-if="store.matchMode === 'filename'" :size="10" :stroke-width="3" aria-hidden="true" /></span>文件名</button>
          </div>
        </div>
      </div>
      <div v-if="settingsExpanded || !store.hasScanned" class="scan-settings-footer">
        <div class="scan-options">
          <label class="checkbox-option app-text-secondary">
            <AppCheckbox :checked="store.recursive" :disabled="locked" aria-label="包含子文件夹" @change="store.recursive = $event" />
            <span>包含子文件夹</span>
          </label>
          <label class="checkbox-option app-text-secondary" title="整组最长与最短时长相差不超过 3 秒，缺少时长的文件不参与匹配">
            <AppCheckbox :checked="store.matchDuration" :disabled="locked" aria-label="同时校验时长，差值不超过3秒" @change="store.matchDuration = $event" />
            <span>同时校验时长 <span class="option-hint">≤ 3 秒</span></span>
          </label>
          <label class="checkbox-option app-text-secondary" title="逐一核对同大小文件，即使名称不同也能找到相同副本，扫描会更久">
            <AppCheckbox :checked="store.verifyContent" :disabled="locked" aria-label="核对文件内容" @change="store.verifyContent = $event" />
            <span>核对文件内容 <span class="option-hint">较慢</span></span>
          </label>
        </div>
        <div class="compact-actions"><button v-if="store.hasScanned" type="button" class="text-button app-text-secondary" :disabled="locked" :aria-expanded="true" @click="settingsExpanded = false">收起设置</button><button type="button" class="primary-button" :disabled="locked || (store.scope === 'folder' && !store.folderPath)" :aria-busy="store.isScanning" @click="startScan"><LoaderCircle v-if="store.isScanning" :size="15" class="animate-spin" aria-hidden="true" /><Search v-else :size="15" aria-hidden="true" />{{ store.isScanning ? '正在分析…' : store.hasScanned ? '重新扫描' : '开始扫描' }}</button></div>
      </div>
      <p v-if="store.hasScanned && settingsExpanded" class="rule-hint app-text-secondary">调整匹配规则和时长会立即重新分组。更改扫描范围、子文件夹或内容核对选项将清空结果。</p>
    </section>

    <div v-if="store.error" role="alert" class="error-banner"><AlertCircle :size="17" aria-hidden="true" /><span>{{ store.error }}</span></div>
    <section v-if="store.lastDeleteResult" class="delete-report" aria-label="删除操作结果" aria-live="polite">
      <div class="delete-report-heading"><Check :size="17" aria-hidden="true" /><span>{{ store.lastDeletePermanent ? '已永久删除' : '已移入回收站' }} {{ store.lastDeleteResult.deleted_paths.length }} 个文件<span v-if="store.lastDeleteResult.missing_paths.length"> · {{ store.lastDeleteResult.missing_paths.length }} 个文件原已不存在</span><span v-if="store.lastDeleteResult.failures.length"> · {{ store.lastDeleteResult.failures.length }} 个未删除</span></span><button type="button" class="text-button app-text-secondary" aria-label="关闭删除结果" @click="store.lastDeleteResult = null"><X :size="16" aria-hidden="true" /></button></div>
      <details v-if="store.lastDeleteResult.failures.length" open><summary>未删除的文件与原因</summary><ul><li v-for="failure in store.lastDeleteResult.failures" :key="failure.path"><span>{{ failure.path }}</span><span class="app-text-secondary">{{ failure.reason }}</span></li></ul></details>
      <details v-if="store.lastDeleteResult.warnings.length" open><summary>音乐库同步提示</summary><p v-for="(warning, index) in store.lastDeleteResult.warnings" :key="index">{{ warning }}</p></details>
    </section>
    <div v-if="store.hasScanned && (store.skippedCount || store.warnings.length)" class="scan-warning app-text-secondary">
      <details><summary>扫描提示{{ store.skippedCount ? ` · ${store.skippedCount} 个文件未能读取` : '' }}</summary><p v-for="(warning, index) in store.warnings" :key="index">{{ warning }}</p></details>
    </div>

    <section aria-label="重复结果" class="results-section" :aria-busy="store.isScanning">
      <div v-if="store.hasScanned" class="results-heading app-text-secondary" aria-live="polite">
        <span title="按每组保留一份估算，其余版本的合计大小">
          已检查 {{ store.scannedCount.toLocaleString() }} 个文件 · {{ store.activeGroups.length }} 组重复项
          <template v-if="store.duplicateFileCount"> · 多余 {{ store.duplicateFileCount }} 份，约 {{ formatBytes(store.duplicateBytes) }}</template>
        </span>
        <button v-if="store.ignoredCount" type="button" class="text-button" :disabled="locked" @click="store.restoreIgnored()">恢复已忽略的 {{ store.ignoredCount }} 组</button>
      </div>
      <template v-if="store.activeGroups.length">
        <div class="results-toolbar">
          <div class="filters" role="group" aria-label="按重复程度筛选">
            <button type="button" :aria-pressed="filter === 'all'" :disabled="locked" @click="filter = 'all'">全部 {{ matchingGroups.length }}</button>
            <button v-for="(label, kind) in duplicateKinds" :key="kind" type="button" :aria-pressed="filter === kind"
              :title="kind === 'exact' && !store.verifyContent ? '请先开启核对文件内容并重新扫描' : undefined"
              :disabled="locked || (kind === 'exact' && !store.verifyContent)" @click="filter = kind">
              {{ label }} {{ kind === 'exact' && !store.verifyContent ? '未核对' : counts[kind] }}
            </button>
          </div>
          <div class="search-field">
            <Search :size="15" class="app-text-secondary" aria-hidden="true" />
            <input v-model="query" :disabled="locked" type="search" placeholder="搜索歌曲、歌手或路径" aria-label="搜索重复结果" />
            <button v-if="query" type="button" :disabled="locked" aria-label="清空搜索" @click="query = ''"><X :size="14" aria-hidden="true" /></button>
          </div>
        </div>
        <div class="preference-row">
          <label>优先保留
            <select :value="store.keepPreference" :disabled="locked" @change="changePreference">
              <option v-for="(label, key) in keepPreferences" :key="key" :value="key">{{ label }}</option>
            </select>
          </label>
          <button v-if="store.keepPreference === 'folder'" class="text-button preferred-folder" :disabled="locked"
            type="button" :title="store.preferredFolder" @click="chooseFolder(true)">{{ store.preferredFolder }}</button>
          <span class="smart-hint app-text-secondary">跳过已手选和需试听的分组</span>
          <button type="button" class="secondary-button smart-select" :disabled="locked || !autoCount"
            title="只勾选当前筛选范围内的多余版本，每组保留一份。不会直接移动或删除文件。" @click="smartSelect">
            <Sparkles :size="15" aria-hidden="true" />智能勾选 {{ autoCount }} 组
          </button>
        </div>
      </template>

      <div v-if="store.isScanning" class="empty-state" role="status">
        <span class="empty-illustration scanning"><LoaderCircle :size="35" :stroke-width="1.3" class="animate-spin" aria-hidden="true" /></span>
        <h4>正在扫描重复歌曲</h4><p class="app-text-secondary">{{ store.progressLabel || '正在读取音频标签与文件信息，大型音乐库可能需要一些时间。' }}</p>
        <button type="button" class="text-button app-text-secondary" @click="store.cancelScan()">取消扫描</button>
      </div>
      <div v-else-if="!store.hasScanned" class="empty-state initial-empty">
        <div class="empty-illustration"><Files :size="34" :stroke-width="1.25" aria-hidden="true" /><span class="illustration-search"><Search :size="15" aria-hidden="true" /></span></div>
        <div class="empty-steps app-text-secondary"><span><span class="step-number">1</span>扫描歌曲</span><ChevronRight :size="12" aria-hidden="true" /><span><span class="step-number">2</span>对比版本</span><ChevronRight :size="12" aria-hidden="true" /><span><span class="step-number">3</span>确认整理</span></div>
      </div>
      <div v-else-if="!store.activeGroups.length" class="empty-state">
        <span class="empty-illustration success"><ShieldCheck :size="35" :stroke-width="1.3" aria-hidden="true" /></span>
        <h4>{{ store.ignoredCount ? '当前重复组已全部忽略' : '当前没有待整理的重复项' }}</h4>
        <p class="app-text-secondary">{{ store.ignoredCount ? '可以恢复已忽略的分组，重新对比版本。' : '未发现符合当前规则的重复文件，也可以调整匹配规则重新分组。' }}</p>
      </div>
      <div v-else-if="!filteredGroups.length" class="empty-state search-empty"><Search :size="28" :stroke-width="1.3" class="app-text-secondary" aria-hidden="true" /><h4>没有找到匹配的分组</h4><button type="button" class="text-button" @click="resetFilter">清除筛选，查看全部结果</button></div>
      <div v-else class="group-list">
        <DuplicateSongGroup v-for="group in visibleGroups" :key="group.id" :group="group" :selected-paths="store.selectedPaths"
          :disabled="locked" :saved-paths="store.savedPaths" :playing-path="playingPath" :current-path="currentPath"
          @toggle="toggleSong" @retain="store.retain" @ignore="store.ignoreGroup" @play="audition" @reveal="reveal" />
      </div>
      <nav v-if="pageCount > 1 && !store.isScanning" class="pagination app-text-secondary" aria-label="重复分组分页"><span>共 {{ filteredGroups.length }} 组</span><button type="button" :disabled="page <= 1 || locked" aria-label="上一页" @click="page--"><ChevronLeft :size="16" aria-hidden="true" /></button><span>{{ page }} / {{ pageCount }}</span><button type="button" :disabled="page >= pageCount || locked" aria-label="下一页" @click="page++"><ChevronRight :size="16" aria-hidden="true" /></button></nav>
      <p v-if="store.activeGroups.length" class="safety-note app-text-secondary"><Info :size="13" aria-hidden="true" /><span>勾选要移走的版本。仅处理当前筛选范围内的勾选项，包括其他页。</span></p>
    </section>

    <footer v-if="store.hasScanned && (store.activeGroups.length || auditioning)" class="selection-bar">
      <div v-if="auditioning" class="audition-bar">
        <Headphones :size="16" aria-hidden="true" />
        <span class="audition-name" :title="currentVersion?.song.name">试听 {{ currentVersion?.label }} · {{ currentVersion?.song.name }}</span>
        <button v-if="currentVersion" type="button" :aria-label="playingPath ? '暂停试听' : '继续试听'" :disabled="locked" @click="audition(currentVersion.song)">
          <Pause v-if="playingPath" :size="15" aria-hidden="true" /><Play v-else :size="15" aria-hidden="true" />
        </button>
        <input type="range" min="0" :max="duration" step="0.1" :value="seekPreview ?? position" :disabled="locked || !duration"
          aria-label="试听进度" @input="seekPreview = ($event.target as HTMLInputElement).valueAsNumber" @change="commitSeek" />
        <span class="app-text-secondary">{{ duplicateDuration(seekPreview ?? position) }} / {{ duplicateDuration(duration) }}</span>
        <button type="button" class="text-button" :disabled="locked" @click="stopAudition()">结束试听</button>
      </div>
      <div v-if="store.activeGroups.length" class="selection-row">
        <div class="selection-summary">
          <span>已选 <strong>{{ scopedSelection.length }}</strong> 个文件<span v-if="scopedSelection.length" class="selection-bytes app-text-secondary">{{ formatBytes(scopedBytes) }}</span></span>
          <button type="button" class="text-button app-text-secondary" :disabled="locked || !(store.selectedSongs.length || store.manualGroupIds.size)" @click="store.clearSelection()">清空全部选择</button>
          <button v-if="hiddenSelectionCount" class="text-button hidden-selection-note" type="button" :disabled="locked" @click="resetFilter">另有 {{ hiddenSelectionCount }} 项不处理 · 查看全部</button>
        </div>
        <div class="selection-actions">
          <button type="button" class="primary-button" :disabled="locked || !scopedSelection.length" :aria-busy="store.applyingAction === 'move'" @click="chooseDestination">
            <LoaderCircle v-if="store.applyingAction === 'move'" :size="15" class="animate-spin" aria-hidden="true" /><FolderOpen v-else :size="15" aria-hidden="true" />
            {{ store.applyingAction === 'move' ? '正在移动…' : '移动到文件夹' }}
          </button>
          <button type="button" class="delete-button" :disabled="locked || !scopedSelection.length" :aria-busy="store.applyingAction === 'delete'" @click="requestDelete">
            <LoaderCircle v-if="store.applyingAction === 'delete'" :size="15" class="animate-spin" aria-hidden="true" /><Trash2 v-else :size="15" aria-hidden="true" />
            {{ store.applyingAction === 'delete' ? '正在处理…' : '移入回收站' }}
          </button>
        </div>
      </div>
    </footer>
    <ModernModal :visible="!!pendingMove" title="移动选中的冗余文件？" :content="moveMessage" type="info" confirm-text="确认移动" @confirm="applyMove" @cancel="pendingMove = null" />
    <DuplicateDeleteDialog :visible="!!pendingDelete" :songs="pendingDelete?.songs ?? []" :hidden-count="pendingDelete?.hiddenCount ?? 0" @confirm="applyDelete" @cancel="pendingDelete = null" />
  </div>
</template>

<style scoped>
.duplicate-workbench { container: duplicates / inline-size; width: 100%; --dup-accent: #c73434; padding: 8px 20px 0; font-size: 13px; }
.page-intro { margin-bottom: 16px; }
.scan-settings { border: 1px solid rgb(255 255 255 / .52); border-radius: 12px; background: rgb(255 255 255 / .19); }
.compact-settings { display: flex; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 10px 14px; flex-wrap: wrap; }
.compact-scope { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; flex: 1; font-size: 13px; }
.compact-scope > svg { flex-shrink: 0; color: var(--dup-accent); }
.compact-scope > span:first-of-type { max-width: 350px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.compact-rule { font-size: 13px; margin-left: 10px; }
.compact-actions { display: flex; align-items: center; gap: 18px; }
.compact-actions .text-button { display: flex; align-items: center; gap: 4px; }
.settings-grid { display: grid; grid-template-columns: minmax(250px, .9fr) minmax(300px, 1.1fr); gap: 16px; padding: 16px; }
.scope-settings, .rule-settings { min-width: 0; }
.rule-settings { padding-left: 16px; border-left: 1px solid var(--settings-divider); }
.field-heading { font-size: 13px; font-weight: 600; margin-bottom: 9px; }
.segmented-control { display: flex; width: fit-content; max-width: 100%; padding: 3px; border-radius: 8px; background: rgb(0 0 0 / .045); }
.segmented-control button { display: flex; align-items: center; justify-content: center; gap: 7px; padding: 7px 13px; border-radius: 6px; font-size: 13px; white-space: nowrap; cursor: pointer; transition: background .15s, color .15s; }
.segmented-control button.active { background: rgb(255 255 255 / .72); box-shadow: 0 1px 4px rgb(0 0 0 / .05); color: var(--dup-accent); font-weight: 500; }
.folder-picker { display: flex; align-items: center; gap: 7px; min-height: 34px; margin-top: 9px; font-size: 13px; width: 100%; text-align: left; cursor: pointer; }
.folder-picker svg { flex-shrink: 0; }
.folder-picker > span:first-of-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; user-select: text; }
.folder-change { margin-left: auto; color: var(--dup-accent); flex-shrink: 0; }
.rule-options { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rule-options button { display: flex; align-items: center; gap: 7px; padding: 8px 12px; border: 1px solid rgb(128 128 128 / .18); border-radius: 7px; font-size: 13px; white-space: nowrap; cursor: pointer; }
.rule-options button.active { border-color: color-mix(in srgb, var(--app-accent) 42%, transparent); background: color-mix(in srgb, var(--app-accent) 4%, transparent); }
.radio-dot { display: grid; place-items: center; width: 13px; height: 13px; border-radius: 50%; border: 1px solid rgb(128 128 128 / .4); color: white; }
.active .radio-dot { background: var(--app-accent); border-color: var(--app-accent); }
.recommend-tag { color: var(--dup-accent); font-size: 12px; }
.scan-settings-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 16px; border-top: 1px solid var(--settings-divider); }
.scan-options { display: flex; flex-wrap: wrap; gap: 10px 16px; }
.checkbox-option { display: flex; align-items: center; gap: 7px; font-size: 13px; cursor: pointer; }
.option-hint { font-size: 12px; margin-left: 4px; opacity: .75; }
.primary-button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; padding: 7px 14px; border: 1px solid transparent; border-radius: 8px; background: var(--app-accent); color: #fff; font-size: 13px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: background .15s; }
.primary-button:hover:not(:disabled) { background: #d83a3a; }
button:disabled { opacity: .45; cursor: not-allowed; }
button:focus-visible { box-shadow: 0 0 0 3px color-mix(in srgb, var(--app-accent) 35%, transparent); border-radius: 6px; }
.rule-hint { padding: 0 16px 10px; font-size: 12px; }
.results-section { margin-top: 14px; }
.results-heading, .results-toolbar, .preference-row, .selection-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; }
.results-heading { margin-bottom: 10px; font-size: 12px; font-variant-numeric: tabular-nums; }
.results-toolbar, .preference-row { margin-bottom: 10px; }
.filters, .preference-row label { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }
.filters button { padding: 6px 9px; border-radius: 6px; color: var(--app-text-secondary); white-space: nowrap; cursor: pointer; }
.filters button:hover:enabled, .filters button[aria-pressed="true"] { color: var(--dup-accent); background: color-mix(in srgb, var(--app-accent) 9%, transparent); }
.filters button[aria-pressed="true"] { font-weight: 600; }
.preference-row select { cursor: pointer; background: transparent; border: 1px solid rgb(128 128 128 / .18); border-radius: 6px; padding: 5px; }
.dark .preference-row select { color-scheme: dark; }
.preferred-folder { overflow: hidden; white-space: nowrap; max-width: 152px; text-overflow: ellipsis; color: var(--dup-accent); }
.smart-hint { font-size: 12px; margin-left: auto; }
.search-field { display: flex; align-items: center; gap: 8px; min-width: 190px; width: 240px; max-width: 100%; padding: 6px 10px; border: 1px solid rgb(128 128 128 / .18); border-radius: 7px; background: rgb(255 255 255 / .22); }
.search-field:focus-within { border-color: color-mix(in srgb, var(--app-accent) 50%, transparent); }
.search-field input { width: 100%; min-width: 0; font-size: 13px; background: transparent; outline: none; }
.search-field input::placeholder { color: var(--app-text-muted); }
.search-field input::-webkit-search-cancel-button { display: none; }
.search-field button { display: flex; cursor: pointer; }
.secondary-button { display: flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid rgb(128 128 128 / .16); border-radius: 7px; padding: 6px 10px; background: rgb(255 255 255 / .32); font-size: 13px; cursor: pointer; }
.secondary-button:hover:not(:disabled) { border-color: color-mix(in srgb, var(--app-accent) 35%, transparent); color: var(--dup-accent); }
.smart-select svg { color: var(--dup-accent); }
.text-button { padding: 4px 0; font-size: 13px; cursor: pointer; }
.text-button:hover:not(:disabled) { color: var(--app-accent); }
.group-list { display: flex; flex-direction: column; gap: 10px; }
.empty-state { display: flex; align-items: center; justify-content: center; flex-direction: column; min-height: 245px; gap: 11px; border: 1px dashed rgb(128 128 128 / .23); border-radius: 12px; background: rgb(255 255 255 / .08); padding: 30px 20px; text-align: center; }
.initial-empty { min-height: 190px; }
.empty-illustration { position: relative; display: grid; place-items: center; width: 66px; height: 66px; border-radius: 19px; background: rgb(255 255 255 / .35); color: #bd7772; border: 1px solid rgb(255 255 255 / .4); margin-bottom: 4px; }
.illustration-search { position: absolute; right: -6px; bottom: 2px; display: grid; place-items: center; height: 25px; width: 25px; border-radius: 50%; background: #f8e6e3; color: #c44242; border: 3px solid rgb(255 255 255 / .6); }
.empty-state h4 { font-size: 16px; font-weight: 500; }
.empty-state > p { max-width: 520px; font-size: 13px; line-height: 1.8; }
.empty-steps { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; justify-content: center; font-size: 12px; margin-top: 9px; }
.empty-steps > span { display: flex; gap: 6px; align-items: center; }
.step-number { display: grid; place-items: center; width: 19px; height: 19px; border-radius: 50%; background: rgb(0 0 0 / .04); font-size: 11px; }
.success { color: #269172; }
.search-empty { min-height: 180px; }
.safety-note { display: flex; align-items: flex-start; gap: 7px; margin: 14px 0 20px; font-size: 12px; line-height: 1.8; }
.safety-note svg { flex-shrink: 0; margin-top: 3px; }
.selection-bar { position: sticky; bottom: 0; z-index: 2; border: 1px solid rgb(255 255 255 / .5); border-radius: 10px; padding: 10px 14px; background: rgb(244 242 240 / .88); backdrop-filter: blur(20px); box-shadow: 0 -5px 22px rgb(0 0 0 / .025); }
.audition-bar { display: flex; align-items: center; gap: 10px; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.audition-bar:has(+ .selection-row) { border-bottom: 1px solid var(--settings-divider); margin-bottom: 9px; padding-bottom: 9px; }
.audition-bar button { cursor: pointer; }
.audition-bar svg { flex-shrink: 0; color: var(--dup-accent); }
.audition-name { max-width: 34%; overflow: hidden; text-overflow: ellipsis; }
.audition-bar input { min-width: 36px; flex: 1; cursor: pointer; accent-color: var(--app-accent); }
.selection-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; font-size: 13px; }
.selection-summary strong { color: var(--dup-accent); font-weight: 600; }
.selection-bytes { margin-left: 7px; font-size: 12px; }
.hidden-selection-note { font-size: 12px; color: var(--dup-accent); }
.selection-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-left: auto; }
.delete-button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; padding: 7px 14px; border: 1px solid rgb(196 54 54 / .4); border-radius: 8px; background: color-mix(in srgb, var(--app-accent) 4.5%, transparent); color: #b82f2f; font-size: 13px; font-weight: 500; white-space: nowrap; cursor: pointer; }
.delete-button:hover:not(:disabled) { background: color-mix(in srgb, var(--app-accent) 12%, transparent); border-color: #c43636; }
.delete-report { padding: 14px 16px; margin-top: 16px; border: 1px solid rgb(128 128 128 / .16); border-radius: 10px; background: rgb(255 255 255 / .2); font-size: 13px; }
.delete-report-heading { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.delete-report-heading > span { flex: 1; }
.delete-report-heading > svg { flex-shrink: 0; color: #258267; }
.delete-report details { margin-top: 12px; }
.delete-report summary { cursor: pointer; color: #b82f2f; }
.delete-report ul { max-height: 240px; overflow-y: auto; }
.delete-report li { display: flex; flex-direction: column; gap: 4px; margin-top: 10px; overflow-wrap: anywhere; }
.delete-report p { margin-top: 8px; overflow-wrap: anywhere; }
.pagination { display: flex; justify-content: flex-end; align-items: center; gap: 10px; margin-top: 16px; font-size: 13px; }
.pagination button { display: grid; place-items: center; width: 28px; height: 28px; border: 1px solid rgb(128 128 128 / .17); border-radius: 6px; cursor: pointer; }
.error-banner { display: flex; align-items: flex-start; gap: 8px; padding: 12px 14px; margin-top: 14px; background: color-mix(in srgb, #ec4141 7%, transparent); border: 1px solid color-mix(in srgb, #ec4141 16%, transparent); border-radius: 9px; color: #af3030; font-size: 13px; overflow-wrap: anywhere; }
.error-banner svg { flex-shrink: 0; }
.scan-warning { font-size: 13px; padding: 10px 13px; background: rgb(217 155 38 / .06); border-radius: 8px; margin-top: 12px; }
.scan-warning summary { cursor: pointer; }
.scan-warning p { margin-top: 5px; overflow-wrap: anywhere; }
.dark .scan-settings { border-color: rgb(255 255 255 / .10); background: rgb(255 255 255 / .025); }
.dark .segmented-control { background: rgb(0 0 0 / .15); }
.dark .segmented-control button.active { background: rgb(255 255 255 / .085); color: #ff9393; }
.dark .scan-settings-footer { border-color: var(--settings-divider); }
.dark .duplicate-workbench { --dup-accent: #ff9393; }
.dark .search-field, .dark .secondary-button { background: rgb(255 255 255 / .035); border-color: rgb(255 255 255 / .12); }
.dark .empty-state { background: rgb(255 255 255 / .015); border-color: rgb(255 255 255 / .13); }
.dark .empty-illustration { background: rgb(255 255 255 / .04); border-color: rgb(255 255 255 / .06); color: #c58b86; }
.dark .illustration-search { background: #463233; color: #ff9393; border-color: #292a2e; }
.dark .step-number { background: rgb(255 255 255 / .06); }
.dark .selection-bar { background: rgb(30 31 36 / .9); border-color: rgb(255 255 255 / .09); }
.dark .error-banner { color: #ffaaaa; }
.dark .delete-button, .dark .delete-report summary { color: #ff9393; }
.dark .delete-button { border-color: rgb(255 147 147 / .35); }
.dark .delete-report { background: rgb(255 255 255 / .025); border-color: rgb(255 255 255 / .1); }
@container duplicates (max-width: 760px) {
  .settings-grid { grid-template-columns: 1fr; gap: 16px; }
  .rule-settings { padding-left: 0; border-left: 0; padding-top: 15px; border-top: 1px solid var(--settings-divider); }
  .search-field { flex: 1; }
  .smart-select { margin-left: auto; }
  .smart-hint { order: 1; margin: 0; width: 100%; }
}
@media (max-width: 750px) { .duplicate-workbench { padding: 8px 0 0; } }
@media (prefers-reduced-motion: reduce) { .animate-spin { animation: none; } button { transition: none; } }
</style>
