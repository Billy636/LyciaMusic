import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { duplicateApi } from '../../services/tauri/duplicateApi';
import { libraryApi } from '../../services/tauri/libraryApi';
import { folderPathKey, isWithinFolder } from '../../utils/folderMove';
import { useCollectionsStore } from '../collections/store';
import {
  duplicateSongBytes,
  findDuplicateGroups,
  refreshDuplicateRecommendations,
  type DuplicateGroup,
  type DuplicateMatchMode,
  type DuplicateMatchOptions,
} from './matching';
import type { DuplicateDeleteResult, DuplicateScanProgress, DuplicateSong } from './types';

export type { DuplicateGroup, DuplicateMatchMode } from './matching';

export const keepPreferences = {
  saved: '收藏或歌单中的版本',
  quality: '音质参数较高的版本',
  metadata: '标签更完整的版本',
  folder: '指定文件夹中的版本',
};

export const useDuplicateSongsStore = defineStore('duplicate-songs', () => {
  const scope = ref<'library' | 'folder'>('library');
  const folderPath = ref('');
  const recursive = ref(true);
  const matchMode = ref<DuplicateMatchMode>('tags');
  const matchDuration = ref(true);
  const verifyContent = ref(false);
  const keepPreference = ref<keyof typeof keepPreferences>('saved');
  const preferredFolder = ref('');
  const collections = useCollectionsStore();
  const savedPaths = computed(() => new Set([
    ...collections.favoritePaths, ...collections.playlists.flatMap(item => item.songPaths),
  ].map(folderPathKey)));

  const matchOptions = computed<DuplicateMatchOptions>(() => {
    const keep = keepPreference.value;
    const saved = keep === 'saved' ? savedPaths.value : null;
    const folder = keep === 'folder' ? preferredFolder.value : '';
    return {
      mode: matchMode.value,
      matchDuration: matchDuration.value,
      preference(song) {
        if (saved) return Number(saved.has(folderPathKey(song.path)));
        if (keep === 'folder') return Number(isWithinFolder(song.path, folder));
        if (keep === 'metadata') return [song.title, song.artist, song.album].filter(value => value.trim()).length;
        return 0;
      },
    };
  });

  const isScanning = ref(false);
  const isApplying = ref(false);
  const applyingAction = ref<'move' | 'delete' | null>(null);
  const lastDeleteResult = ref<DuplicateDeleteResult | null>(null);
  const lastDeletePermanent = ref(false);
  const progressLabel = ref('');
  const error = ref('');
  const hasScanned = ref(false);
  const scannedCount = ref(0);
  const skippedCount = ref(0);
  const warnings = ref<string[]>([]);
  const groups = shallowRef<DuplicateGroup[]>([]);
  const selectedPaths = ref<Set<string>>(new Set());
  const ignoredGroupIds = ref<Set<string>>(new Set());
  const manualGroupIds = ref<Set<string>>(new Set());

  // 保留全部扫描候选，移走或删除文件后可重新计算分组，不必重新读取标签。
  let scannedSongs: DuplicateSong[] = [];
  let appliedOptions: DuplicateMatchOptions | undefined;
  let generation = 0;
  let activeScanId: string | undefined;
  let restoringSettings = false;
  const readSettings = () => ({
    scope: scope.value,
    folderPath: folderPath.value,
    recursive: recursive.value,
    verifyContent: verifyContent.value,
  });
  let validSettings = readSettings();

  // 切换匹配规则时，之前的单曲也可能被纳入重复组。
  function hasScannedPath(normalizedPaths: Set<string>) {
    return scannedSongs.some(song => normalizedPaths.has(folderPathKey(song.path)));
  }

  const activeGroups = computed(() =>
    groups.value.filter((group) => !ignoredGroupIds.value.has(group.id)),
  );
  const ignoredCount = computed(
    () => groups.value.length - activeGroups.value.length,
  );
  const duplicateFileCount = computed(() =>
    activeGroups.value.reduce((count, group) => count + group.songs.length - 1, 0),
  );
  const duplicateBytes = computed(() =>
    activeGroups.value.reduce(
      (total, group) => total + group.songs.reduce(
        (bytes, song) => bytes + (song.path === group.recommendedPath ? 0 : duplicateSongBytes(song)),
        0,
      ),
      0,
    ),
  );
  const selectedSongs = computed(() =>
    activeGroups.value.flatMap((group) =>
      group.songs.filter((song) => selectedPaths.value.has(song.path)),
    ),
  );
  const selectedBytes = computed(() =>
    selectedSongs.value.reduce((total, song) => total + duplicateSongBytes(song), 0),
  );

  function clearResults() {
    scannedSongs = [];
    appliedOptions = undefined;
    groups.value = [];
    selectedPaths.value = new Set();
    manualGroupIds.value.clear();
    ignoredGroupIds.value = new Set();
    hasScanned.value = false;
    scannedCount.value = 0;
    skippedCount.value = 0;
    warnings.value = [];
    error.value = '';
    progressLabel.value = '';
    lastDeleteResult.value = null;
  }

  // 操作结果不明确时，即使仍处于操作锁中，也必须丢弃过时的文件快照。
  function invalidateResults() {
    generation += 1;
    isScanning.value = false;
    clearResults();
  }

  watch([scope, folderPath, recursive, verifyContent], () => {
    if (restoringSettings) return;
    if (isApplying.value) {
      // 即便页面卸载后从其他入口修改设置，也不能改变正在操作的候选范围。
      restoringSettings = true;
      scope.value = validSettings.scope;
      folderPath.value = validSettings.folderPath;
      recursive.value = validSettings.recursive;
      verifyContent.value = validSettings.verifyContent;
      restoringSettings = false;
      return;
    }
    validSettings = readSettings();
    cancelScan();
    invalidateResults();
  }, { flush: 'sync' });

  function regroup(options = matchOptions.value) {
    groups.value = findDuplicateGroups(scannedSongs, options);
    appliedOptions = options;
    // Keep choices only for groups whose exact membership did not change.
    const ids = new Set(groups.value.map(group => group.id));
    ignoredGroupIds.value = new Set([...ignoredGroupIds.value].filter(id => ids.has(id)));
    manualGroupIds.value = new Set([...manualGroupIds.value].filter(id => ids.has(id)));
  }

  function syncOptions(options: DuplicateMatchOptions | undefined) {
    if (!options || options === appliedOptions) return;
    const previous = groups.value;
    if (!appliedOptions || options.mode !== appliedOptions.mode || options.matchDuration !== appliedOptions.matchDuration) {
      regroup(options);
    } else {
      groups.value = refreshDuplicateRecommendations(previous, options);
      appliedOptions = options;
    }
    if (groups.value === previous || !selectedPaths.value.size) return;
    // 偏好改变时不能把新推荐保留的文件留在旧的自动勾选中。
    const prior = new Map(previous.map(group => [group.id, group.recommendedPath]));
    const unchanged = activeGroups.value.filter(group => manualGroupIds.value.has(group.id)
      || prior.get(group.id) === group.recommendedPath);
    selectedPaths.value = new Set(unchanged.flatMap(group => group.songs
      .filter(song => selectedPaths.value.has(song.path)).map(song => song.path)));
  }

  // 在查重页的 setup 中订阅，卸载后停止监听。返回时只补上离页期间的变化。
  function watchMatchOptions() {
    watch(() => hasScanned.value && !isApplying.value ? matchOptions.value : undefined,
      syncOptions, { immediate: true });
  }

  async function scan(): Promise<void> {
    if (isApplying.value || isScanning.value) return;
    const token = ++generation;
    const settings = readSettings();
    clearResults();
    isScanning.value = true;
    progressLabel.value = settings.scope === 'library'
      ? '正在读取音乐库文件夹…'
      : '正在读取文件夹中的音频文件…';

    let unlisten: UnlistenFn | undefined;
    try {
      const roots = settings.scope === 'library'
        ? (await libraryApi.getLibraryFolders()).map((folder) => folder.path.trim()).filter(Boolean)
        : [settings.folderPath.trim()].filter(Boolean);
      if (token !== generation) return;
      if (roots.length === 0) {
        error.value = settings.scope === 'library'
          ? '本地音乐库还没有文件夹，请先添加音乐库文件夹，或切换到指定文件夹。'
          : '请先选择要扫描的文件夹。';
        progressLabel.value = '';
        return;
      }

      const scanId = `${Date.now()}-${token}`;
      unlisten = await listen<DuplicateScanProgress>('duplicate-scan-progress', ({ payload }) => {
        if (payload.scanId !== scanId || token !== generation) return;
        progressLabel.value = payload.phase === 'verify'
          ? `正在核对同大小文件的内容 · ${payload.current.toLocaleString()} / ${payload.total.toLocaleString()}`
          : `已读取 ${payload.current.toLocaleString()} 个音频文件`;
      }).catch(() => undefined);
      if (token !== generation) return;
      activeScanId = scanId;
      progressLabel.value = '正在读取音频标签与文件信息…';
      const result = await duplicateApi.scan([...new Set(roots)], settings.recursive, settings.verifyContent, scanId);
      if (token !== generation) return;

      scannedSongs = result.songs;
      regroup();
      scannedCount.value = result.scanned_count;
      skippedCount.value = result.skipped_count;
      warnings.value = result.warnings;
      hasScanned.value = true;
      progressLabel.value = '扫描完成';
    } catch (cause) {
      if (token !== generation) return;
      error.value = cause instanceof Error ? cause.message : String(cause);
      progressLabel.value = '';
    } finally {
      unlisten?.();
      if (token === generation) {
        activeScanId = undefined;
        isScanning.value = false;
      }
    }
  }

  function cancelScan() {
    if (isApplying.value || !isScanning.value) return;
    generation += 1;
    isScanning.value = false;
    progressLabel.value = '';
    const scanId = activeScanId;
    activeScanId = undefined;
    if (scanId) {
      const token = generation;
      void duplicateApi.cancelScan(scanId).catch(() => {
        if (token === generation) error.value = '已取消等待，未能确认后台扫描是否停止。';
      });
    }
  }

  function retain(groupId: string, path: string): boolean {
    if (isApplying.value) return false;
    const group = activeGroups.value.find((candidate) => candidate.id === groupId);
    if (!group?.songs.some((song) => song.path === path)) return false;
    const next = new Set(selectedPaths.value);
    for (const song of group.songs) {
      if (song.path === path) next.delete(song.path);
      else next.add(song.path);
    }
    manualGroupIds.value.add(group.id);
    selectedPaths.value = next;
    return true;
  }

  /** false 表示该歌曲不可勾选；每组必须至少保留一个未勾选文件。 */
  function toggleSong(path: string): boolean {
    if (isApplying.value) return false;
    const group = activeGroups.value.find((candidate) =>
      candidate.songs.some((song) => song.path === path),
    );
    if (!group) return false;
    const next = new Set(selectedPaths.value);
    if (next.has(path)) next.delete(path);
    else {
      const selectedInGroup = group.songs.filter((song) => next.has(song.path)).length;
      if (selectedInGroup >= group.songs.length - 1) return false;
      next.add(path);
    }
    manualGroupIds.value.add(group.id);
    selectedPaths.value = next;
    return true;
  }

  function selectRecommended(targetGroups: DuplicateGroup[]) {
    if (isApplying.value || isScanning.value) return;
    const next = new Set(selectedPaths.value);
    for (const group of targetGroups) {
      if (group.kind === 'review' || manualGroupIds.value.has(group.id) || ignoredGroupIds.value.has(group.id)) continue;
      for (const song of group.songs) {
        if (song.path !== group.recommendedPath) next.add(song.path);
        else next.delete(song.path);
      }
    }
    selectedPaths.value = next;
  }

  function clearSelection() {
    if (isApplying.value) return;
    selectedPaths.value = new Set();
    manualGroupIds.value.clear();
  }

  function ignoreGroup(groupId: string) {
    if (isApplying.value) return;
    const group = groups.value.find((candidate) => candidate.id === groupId);
    if (!group) return;
    ignoredGroupIds.value = new Set([...ignoredGroupIds.value, groupId]);
    manualGroupIds.value.delete(groupId);
    const next = new Set(selectedPaths.value);
    for (const song of group.songs) next.delete(song.path);
    selectedPaths.value = next;
  }

  function restoreIgnored() {
    if (isApplying.value) return;
    ignoredGroupIds.value = new Set();
  }

  /** 仅传入后端确认已移走、删除或不存在的路径，失败项继续保留供用户检查。 */
  function removePaths(paths: string[]) {
    const removed = new Set(paths);
    const manualPaths = new Set(activeGroups.value
      .filter(group => manualGroupIds.value.has(group.id))
      .flatMap(group => group.songs.map(song => song.path)));
    scannedSongs = scannedSongs.filter((song) => !removed.has(song.path));
    // 先按操作前的偏好移除文件，解锁后再核对期间发生的收藏变更和自动勾选。
    regroup(appliedOptions);
    const next = new Set(activeGroups.value.flatMap((group) =>
      group.songs.filter((song) => selectedPaths.value.has(song.path)).map((song) => song.path),
    ));
    for (const group of activeGroups.value) {
      if (group.songs.some(song => manualPaths.has(song.path))) manualGroupIds.value.add(group.id);
      if (group.songs.every((song) => next.has(song.path))) next.delete(group.recommendedPath);
    }
    selectedPaths.value = next;
  }

  return {
    scope,
    folderPath,
    recursive,
    matchMode,
    matchDuration,
    verifyContent,
    keepPreference,
    preferredFolder,
    savedPaths,
    manualGroupIds,
    isScanning,
    isApplying,
    applyingAction,
    lastDeleteResult,
    lastDeletePermanent,
    progressLabel,
    error,
    hasScanned,
    hasScannedPath,
    scannedCount,
    skippedCount,
    warnings,
    groups,
    selectedPaths,
    ignoredGroupIds,
    activeGroups,
    ignoredCount,
    duplicateFileCount,
    duplicateBytes,
    selectedSongs,
    selectedBytes,
    invalidateResults,
    watchMatchOptions,
    scan,
    cancelScan,
    retain,
    toggleSong,
    selectRecommended,
    clearSelection,
    ignoreGroup,
    restoreIgnored,
    removePaths,
  };
});
