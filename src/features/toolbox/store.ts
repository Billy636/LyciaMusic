import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';

import { ensureMusicTagPath, getSavedMusicTagPath, selectMusicTagPath } from '../../composables/musicTag';
import { ensureLddcPath, getSavedLddcPath, selectLddcPath } from '../../composables/lddc';
import { localStore } from '../../services/storage/localStore';
import { libraryApi } from '../../services/tauri/libraryApi';
import type { MovedMusicFilePath, RenameApplyResult, ToolboxPreviewItem } from '../../services/tauri/contracts';
import { toolboxApi } from '../../services/tauri/toolboxApi';

export interface ToolboxRules {
  remove_track_prefix: boolean;
  remove_source_prefix: boolean;
  replace_underscore: boolean;
  collapse_spaces: boolean;
}

export const DEFAULT_TOOLBOX_TEMPLATE = '{title} - {artist}';

export const DEFAULT_TOOLBOX_RULES: ToolboxRules = {
  remove_track_prefix: true,
  remove_source_prefix: false,
  replace_underscore: false,
  collapse_spaces: false,
};

const WORKBENCH_STORAGE_KEY = 'toolbox_workbench_state';
export type PreviewFilter = 'all' | 'changed' | 'missing' | 'conflict' | 'unchanged' | 'failed';
type SyncMovedPaths = (paths: MovedMusicFilePath[]) => Promise<void>;

export const isMissingTags = (item: ToolboxPreviewItem) =>
  !item.tag_name || item.missing_fields.length > 0;
export const isSelectable = (item: ToolboxPreviewItem) => item.will_change && !item.conflict;

interface ToolboxPersistedState {
  targetPath: string;
  rules: ToolboxRules;
  template: string;
  autoRefresh: boolean;
  resolveConflicts: boolean;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

export const normalizeToolboxRules = (raw: unknown): ToolboxRules => {
  const source = asRecord(raw);
  return {
    remove_track_prefix: source?.remove_track_prefix === true,
    remove_source_prefix: source?.remove_source_prefix === true,
    replace_underscore: source?.replace_underscore === true,
    collapse_spaces: source?.collapse_spaces === true,
  };
};

export const normalizePersistedWorkbenchState = (raw: unknown): ToolboxPersistedState => {
  const source = asRecord(raw);

  // 首次使用（无存储状态）时套用默认偏好：去序号前缀开启、重名自动加序号
  if (!source) {
    return {
      targetPath: '',
      rules: { ...DEFAULT_TOOLBOX_RULES },
      template: DEFAULT_TOOLBOX_TEMPLATE,
      autoRefresh: true,
      resolveConflicts: true,
    };
  }

  const template =
    typeof source.template === 'string' && source.template.trim().length > 0
      ? source.template
      : DEFAULT_TOOLBOX_TEMPLATE;

  return {
    targetPath: typeof source.targetPath === 'string' ? source.targetPath : '',
    rules: normalizeToolboxRules(source.rules),
    template,
    autoRefresh: source.autoRefresh !== false,
    resolveConflicts: source.resolveConflicts !== false,
  };
};

/** 默认勾选：会改名且无冲突的行 */
export const defaultSelectedPaths = (items: ToolboxPreviewItem[]): string[] =>
  items.filter(isSelectable).map((item) => item.original_path);

export interface SelectionSummary {
  selectableCount: number;
  selectedCount: number;
  allSelected: boolean;
  noneSelected: boolean;
  indeterminate: boolean;
}

export const summarizeSelection = (
  items: ToolboxPreviewItem[],
  selected: Set<string>,
): SelectionSummary => {
  const selectable = items.filter(isSelectable);
  const selectedCount = selectable.filter((item) => selected.has(item.original_path)).length;

  return {
    selectableCount: selectable.length,
    selectedCount,
    allSelected: selectable.length > 0 && selectedCount === selectable.length,
    noneSelected: selectedCount === 0,
    indeterminate: selectedCount > 0 && selectedCount < selectable.length,
  };
};

export const useToolboxStore = defineStore('toolbox', () => {
  const legacyTemplateKey = 'toolbox_default_template';
  const saved = asRecord(localStore.getJson(WORKBENCH_STORAGE_KEY));
  const persisted = normalizePersistedWorkbenchState(saved);

  // 兼容旧版工具箱的模板持久化键
  if (!saved) {
    const legacyTemplate = localStore.getString(legacyTemplateKey);
    if (legacyTemplate) {
      persisted.template = legacyTemplate;
    }
  }

  const targetPath = ref(persisted.targetPath);
  const rules = ref<ToolboxRules>(persisted.rules);
  const template = ref(persisted.template);
  const autoRefresh = ref(persisted.autoRefresh);
  const resolveConflicts = ref(persisted.resolveConflicts);
  const recursive = ref(saved?.recursive === true);
  const musicTagPath = ref(getSavedMusicTagPath() ?? '');
  const musicTagConfigured = computed(() => !!musicTagPath.value);
  const isMusicTagBusy = ref(false);
  const lddcPath = ref(getSavedLddcPath() ?? '');
  const lddcConfigured = computed(() => lddcPath.value.length > 0);
  const isLddcBusy = ref(false);
  const lddcError = ref('');

  const previewItems = shallowRef<ToolboxPreviewItem[]>([]);
  const selectedPaths = shallowRef(new Set<string>());
  // 重新扫描、更换模板或暂时出现冲突时，保留用户主动取消的勾选。
  const excludedPaths = new Set<string>();
  const manualNames = ref<Record<string, string>>({});
  const query = ref('');
  const filter = ref<PreviewFilter>('all');
  const editingPath = ref('');
  const isScanning = ref(false);
  const isApplying = ref(false);
  const isRefreshingLibrary = ref(false);
  const libraryRefreshed = ref(false);
  const scanError = ref('');
  const applyFailures = ref<Record<string, string>>({});
  const lastApplyResult = ref<RenameApplyResult | null>(null);
  const undoBatch = ref<{ path: string; token: string; count: number } | null>(null);
  const isUndoing = ref(false);
  const actionError = ref('');

  let scanToken = 0;
  let hasPreviewSession = false;
  let workbenchClosed = false;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;

  const hasTarget = computed(() => targetPath.value.trim().length > 0);
  const templateError = computed(() => {
    if (!template.value.trim()) return '请输入命名模板';
    const rest = template.value.replace(/\{(title|artist|album|track|year)\}/g, '');
    if (/[{}]/.test(rest)) return '请检查变量拼写和花括号';
    if (rest === template.value) return '请至少插入一个变量';
    if (/[\\/:*?"<>|]/.test(rest)) return '模板包含文件名不允许的字符';
    return '';
  });

  const countByFilter = computed(() => {
    const counts: Record<PreviewFilter, number> = {
      all: previewItems.value.length, changed: 0, unchanged: 0, missing: 0, conflict: 0, failed: 0,
    };
    for (const row of previewItems.value) {
      if (isMissingTags(row)) counts.missing++;
      if (row.conflict) counts.conflict++;
      else if (row.will_change) counts.changed++;
      else counts.unchanged++;
      if (applyFailures.value[row.original_path]) counts.failed++;
    }
    return counts;
  });
  const missingTagCount = computed(() => countByFilter.value.missing);
  const filteredItems = computed(() => {
    const keyword = query.value.trim().toLowerCase();
    return previewItems.value.filter(item => {
      if (keyword && !item.original_path.toLowerCase().includes(keyword)
        && !item.final_name.toLowerCase().includes(keyword)) return false;
      switch (filter.value) {
        case 'changed': return isSelectable(item);
        case 'missing': return isMissingTags(item);
        case 'conflict': return item.conflict;
        case 'unchanged': return !item.will_change;
        case 'failed': return !!applyFailures.value[item.original_path];
        default: return true;
      }
    });
  });
  // 全选、计数和应用始终针对同一筛选范围。
  const selectionSummary = computed(() => summarizeSelection(filteredItems.value, selectedPaths.value));
  const selectedItems = computed(() => filteredItems.value.filter(
    item => isSelectable(item) && selectedPaths.value.has(item.original_path),
  ));
  const busy = computed(() => isScanning.value || isApplying.value);
  const canApply = computed(() => hasTarget.value && selectionSummary.value.selectedCount > 0
    && !busy.value && !templateError.value && !editingPath.value);
  const canUndo = computed(() => !!undoBatch.value && !busy.value && !editingPath.value);

  watch([targetPath, rules, template, autoRefresh, resolveConflicts, recursive], () => {
    localStore.setJson(WORKBENCH_STORAGE_KEY, {
      targetPath: targetPath.value,
      rules: rules.value,
      template: template.value,
      autoRefresh: autoRefresh.value,
      resolveConflicts: resolveConflicts.value,
      recursive: recursive.value,
    });
  });

  function cancelPreview() {
    scanToken++;
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = null;
    editingPath.value = '';
    isScanning.value = false;
  }

  function releasePreview() {
    if (!hasPreviewSession) return;
    hasPreviewSession = false;
    void toolboxApi.releasePreview().catch(error => console.warn('Failed to release toolbox preview', error));
  }

  async function readPreview(reuse = false) {
    cancelPreview();
    scanError.value = '';
    if (workbenchClosed || !hasTarget.value || templateError.value) {
      if (!reuse || workbenchClosed) releasePreview();
      previewItems.value = [];
      selectedPaths.value = new Set();
      return;
    }

    const token = scanToken;
    isScanning.value = true;
    try {
      const preview = reuse && hasPreviewSession ? toolboxApi.recalculate : toolboxApi.preview;
      hasPreviewSession = true;
      const items = await preview(targetPath.value, {
        template: template.value,
        resolve_conflicts: resolveConflicts.value,
        ...(recursive.value ? { recursive: true } : {}),
        ...(Object.keys(manualNames.value).length ? { manual_names: { ...manualNames.value } } : {}),
        ...rules.value,
      });
      if (token !== scanToken) return;
      previewItems.value = items;
      selectedPaths.value = new Set(defaultSelectedPaths(items).filter(path => !excludedPaths.has(path)));
      if (filter.value === 'failed' && !countByFilter.value.failed) filter.value = 'all';
    } catch (error) {
      if (token !== scanToken) return;
      releasePreview();
      previewItems.value = [];
      selectedPaths.value = new Set();
      scanError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (token === scanToken) isScanning.value = false;
    }
  }

  async function refreshPreview() {
    if (!isApplying.value) await readPreview();
  }

  function openWorkbench() {
    workbenchClosed = false;
    if (hasTarget.value) void refreshPreview();
  }

  function closeWorkbench() {
    workbenchClosed = true;
    cancelPreview();
    // An ongoing apply/undo refreshes or releases its snapshot when it finishes.
    if (!isApplying.value) releasePreview();
    previewItems.value = [];
    selectedPaths.value = new Set();
  }

  function schedulePreview(delayMs = 300) {
    // 防抖期间就让旧请求失效，并禁止应用旧预览。
    cancelPreview();
    if (!hasTarget.value || templateError.value) return;
    isScanning.value = true;
    previewTimer = setTimeout(() => void readPreview(true), delayMs);
  }

  function clearFilter() {
    query.value = '';
    filter.value = 'all';
  }

  function setTargetPath(path: string) {
    if (isApplying.value) return;
    if (targetPath.value !== path) resetWorkbench();
    targetPath.value = path;
    void refreshPreview();
  }

  function setRecursive(value: boolean) {
    if (isApplying.value) return;
    recursive.value = value;
    void refreshPreview();
  }

  function patchRules(patch: Partial<ToolboxRules>) {
    if (isApplying.value) return;
    rules.value = { ...rules.value, ...patch };
    schedulePreview();
  }

  function setResolveConflicts(value: boolean) {
    if (isApplying.value) return;
    resolveConflicts.value = value;
    schedulePreview();
  }

  function setTemplate(value: string) {
    if (isApplying.value) return;
    template.value = value;
    schedulePreview();
  }

  function setManualName(path: string, filename?: string) {
    if (busy.value || templateError.value) return;
    if (filename) manualNames.value[path] = filename;
    else delete manualNames.value[path];
    delete applyFailures.value[path];
    void readPreview(true);
  }

  function setRowsSelected(rows: ToolboxPreviewItem[], select: boolean) {
    if (busy.value || editingPath.value || templateError.value) return;
    const next = new Set(selectedPaths.value);
    for (const item of rows) {
      if (!isSelectable(item)) continue;
      if (select) {
        next.add(item.original_path);
        excludedPaths.delete(item.original_path);
      } else {
        next.delete(item.original_path);
        excludedPaths.add(item.original_path);
      }
    }
    selectedPaths.value = next;
  }

  function toggleRow(path: string) {
    const item = filteredItems.value.find(row => row.original_path === path);
    if (item) setRowsSelected([item], !selectedPaths.value.has(path));
  }

  function toggleMasterSelection() {
    setRowsSelected(filteredItems.value, !selectionSummary.value.allSelected);
  }

  async function syncPaths(result: RenameApplyResult, sync?: SyncMovedPaths) {
    if (!sync || !result.moved_paths?.length) return;
    try {
      await sync(result.moved_paths);
    } catch (error) {
      actionError.value = `文件名已更改，但播放器路径未能同步，请刷新音乐库。 ${error}`;
    }
  }

  async function applySelected(minimumDurationSeconds = 0, sync?: SyncMovedPaths): Promise<RenameApplyResult | null> {
    if (!canApply.value) return null;
    const operations = selectedItems.value.map(item => ({ original_path: item.original_path, new_name: item.final_name }));

    isApplying.value = true;
    actionError.value = '';
    lastApplyResult.value = null;
    libraryRefreshed.value = false;
    try {
      const result = await toolboxApi.applyRename(operations);
      lastApplyResult.value = result;
      applyFailures.value = Object.fromEntries(
        result.failures.map(failure => [failure.original_path, failure.error]),
      );
      if (result.success_count) {
        undoBatch.value = result.undo_token ? {
          path: targetPath.value, token: result.undo_token, count: result.success_count,
        } : null;
        // 手动命名刚生效时，下一批操作不应默认把它改回模板名。
        for (const { old_path, new_path } of result.moved_paths ?? []) {
          if (manualNames.value[old_path]) excludedPaths.add(new_path);
        }
        for (const op of operations) {
          if (!applyFailures.value[op.original_path]) delete manualNames.value[op.original_path];
        }
      }
      await syncPaths(result, sync);
      if (autoRefresh.value) await refreshLibrary(minimumDurationSeconds);
      return result;
    } catch (error) {
      actionError.value = error instanceof Error ? error.message : String(error);
      return null;
    } finally {
      isApplying.value = false;
      await readPreview();
    }
  }

  async function undoRename(minimumDurationSeconds = 0, sync?: SyncMovedPaths): Promise<RenameApplyResult | null> {
    const batch = undoBatch.value;
    if (!batch || !canUndo.value) return null;
    isApplying.value = true;
    isUndoing.value = true;
    actionError.value = '';
    libraryRefreshed.value = false;
    try {
      const result = await toolboxApi.undoRename(batch.token);
      if (result.failures.length) actionError.value = result.failures[0].error;
      if (result.success_count) {
        undoBatch.value = null;
        lastApplyResult.value = null;
        applyFailures.value = {};
        await syncPaths(result, sync);
        if (autoRefresh.value) await refreshLibrary(minimumDurationSeconds, batch.path);
      }
      return result;
    } catch (error) {
      actionError.value = error instanceof Error ? error.message : String(error);
      return null;
    } finally {
      isApplying.value = false;
      isUndoing.value = false;
      await readPreview();
    }
  }

  async function refreshLibrary(minimumDurationSeconds = 0, path = targetPath.value): Promise<boolean> {
    if (!path) return false;
    isRefreshingLibrary.value = true;
    try {
      await libraryApi.refreshFolderSongs(path, minimumDurationSeconds);
      libraryRefreshed.value = true;
      return true;
    } catch (error) {
      console.error('Failed to refresh library:', error);
      return false;
    } finally {
      isRefreshingLibrary.value = false;
    }
  }

  // 歌曲信息弹窗也可以配置 MusicTag，展开工具时重新读取共享路径。
  function refreshMusicTagPath() {
    musicTagPath.value = getSavedMusicTagPath() ?? '';
  }

  async function changeMusicTagPath(): Promise<boolean> {
    if (isMusicTagBusy.value) return false;
    isMusicTagBusy.value = true;
    try {
      return Boolean(await selectMusicTagPath());
    } finally {
      refreshMusicTagPath();
      isMusicTagBusy.value = false;
    }
  }

  async function launchMusicTagForTarget(target: 'folder' | 'selection' = 'folder'): Promise<boolean> {
    if (isMusicTagBusy.value || !hasTarget.value || isApplying.value) return false;
    if (target === 'selection' && !canApply.value) return false;
    // 固定点击时的范围，使用磁盘上的原始路径，不能把预览名传给外部程序。
    const args = target === 'selection'
      ? selectedItems.value.map(item => item.original_path)
      : [targetPath.value];
    if (!args.length) return false;
    isMusicTagBusy.value = true;
    try {
      const path = await ensureMusicTagPath();
      if (!path) return false;
      await toolboxApi.launchProgram(path, args);
      return true;
    } finally {
      refreshMusicTagPath();
      isMusicTagBusy.value = false;
    }
  }

  /** LDDC 仅作为快捷入口，不传递工作台的目录或选中文件。 */
  async function launchLddc(): Promise<boolean> {
    if (isLddcBusy.value) return false;

    isLddcBusy.value = true;
    lddcError.value = '';
    try {
      const path = await ensureLddcPath();
      if (!path) return false;

      await toolboxApi.launchProgram(path, []);
      return true;
    } catch (error) {
      console.error('Failed to launch LDDC:', error);
      lddcError.value = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      lddcPath.value = getSavedLddcPath() ?? '';
      isLddcBusy.value = false;
    }
  }

  async function changeLddcPath(): Promise<boolean> {
    if (isLddcBusy.value) return false;

    isLddcBusy.value = true;
    lddcError.value = '';
    try {
      return Boolean(await selectLddcPath());
    } catch (error) {
      console.error('Failed to select LDDC:', error);
      lddcError.value = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      lddcPath.value = getSavedLddcPath() ?? '';
      isLddcBusy.value = false;
    }
  }

  /** 处理另一个文件夹：清空会话状态，保留偏好 */
  function resetWorkbench() {
    if (isApplying.value) return;
    cancelPreview();
    releasePreview();
    clearFilter();
    excludedPaths.clear();
    manualNames.value = {};
    actionError.value = '';
    targetPath.value = '';
    previewItems.value = [];
    selectedPaths.value = new Set();
    lastApplyResult.value = null;
    applyFailures.value = {};
    libraryRefreshed.value = false;
    scanError.value = '';
  }

  return {
    targetPath,
    rules,
    template,
    autoRefresh,
    resolveConflicts,
    recursive,
    manualNames,
    query,
    filter,
    editingPath,
    templateError,
    countByFilter,
    filteredItems,
    busy,
    actionError,
    isUndoing,
    undoBatch,
    canUndo,
    undoRename,
    musicTagConfigured,
    musicTagPath,
    isMusicTagBusy,
    changeMusicTagPath,
    refreshMusicTagPath,
    lddcPath,
    lddcConfigured,
    isLddcBusy,
    lddcError,
    previewItems,
    selectedPaths,
    isScanning,
    isApplying,
    isRefreshingLibrary,
    libraryRefreshed,
    scanError,
    applyFailures,
    lastApplyResult,
    hasTarget,
    missingTagCount,
    selectionSummary,
    canApply,
    openWorkbench,
    closeWorkbench,
    refreshPreview,
    schedulePreview,
    setTargetPath,
    setRecursive,
    setManualName,
    clearFilter,
    patchRules,
    setResolveConflicts,
    setTemplate,
    toggleRow,
    toggleMasterSelection,
    applySelected,
    refreshLibrary,
    launchMusicTagForTarget,
    launchLddc,
    changeLddcPath,
    resetWorkbench,
  };
});
