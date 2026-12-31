import type { DuplicateSong } from './types';

export type DuplicateMatchMode = 'tags' | 'filename';

export const duplicateKinds = {
  exact: '完全一致',
  likely: '高度疑似',
  review: '需试听',
} as const;
export type DuplicateKind = keyof typeof duplicateKinds;

export const versionLabel = (index: number) =>
  index >= 0 && index < 26 ? String.fromCharCode(65 + index) : String(index + 1);

export const duplicateDuration = (seconds: number) => {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

export interface DuplicateGroup {
  id: string;
  title: string;
  artist: string;
  songs: DuplicateSong[];
  recommendedPath: string;
  kind: DuplicateKind;
  reason: string;
}

export interface DuplicateMatchOptions {
  mode: DuplicateMatchMode;
  matchDuration: boolean;
  preference?: (song: DuplicateSong) => number;
}

const DURATION_TOLERANCE_SECONDS = 3;

/** 只归一化宽窄字符、大小写和空格，不移除 Live、伴奏等版本信息。 */
export function normalizeDuplicateText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function filenameStem(song: DuplicateSong): string {
  const filename = (song.name || song.path).split(/[\\/]/u).pop() || '';
  const extensionStart = filename.lastIndexOf('.');
  return extensionStart > 0 ? filename.slice(0, extensionStart) : filename;
}

function matchKey(song: DuplicateSong, mode: DuplicateMatchMode): string | null {
  if (mode === 'filename') {
    const filename = normalizeDuplicateText(filenameStem(song));
    return filename ? JSON.stringify(['filename', filename]) : null;
  }

  const title = normalizeDuplicateText(song.title);
  const artist = normalizeDuplicateText(song.artist);
  // 不将缺失标签的文件归为一个“未知歌名 / 未知歌手”组。
  return title && artist ? JSON.stringify(['tags', title, artist]) : null;
}

function positiveNumber(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function isLossless(song: DuplicateSong): boolean {
  const codec = normalizeDuplicateText(song.codec || '');
  if (/^(?:flac|alac|ape|wavpack|wav pack|pcm|dsd|truehd)(?:$|\b|_)/u.test(codec)) {
    return true;
  }
  // 未识别的编码（包括 ADPCM）不能因 WAV/AIFF 容器而被视为无损。
  if (codec) return false;
  const format = normalizeDuplicateText(song.format).replace(/^\./u, '');
  return ['flac', 'alac', 'ape', 'wv', 'dsf', 'dff'].includes(format);
}

function compareAudioSpecs(left: DuplicateSong, right: DuplicateSong): number {
  return (
    Number(isLossless(right)) - Number(isLossless(left)) ||
    positiveNumber(right.bit_depth) - positiveNumber(left.bit_depth) ||
    positiveNumber(right.sample_rate) - positiveNumber(left.sample_rate) ||
    positiveNumber(right.bitrate) - positiveNumber(left.bitrate)
  );
}

/** 参数推荐并不代表听感或真实音源质量；路径仅用于相同参数时稳定排序。 */
export function compareDuplicateQuality(left: DuplicateSong, right: DuplicateSong): number {
  return compareAudioSpecs(left, right) || left.path.localeCompare(right.path);
}

function reviewReason(songs: DuplicateSong[]): string {
  const first = songs[0];
  if (songs.some(song => !song.title.trim() || !song.artist.trim())) return '歌名或歌手缺失';
  if (songs.some(song => normalizeDuplicateText(song.artist) !== normalizeDuplicateText(first.artist))) return '歌手不同';
  if (songs.some(song => normalizeDuplicateText(song.title) !== normalizeDuplicateText(first.title))) return '歌名不同';
  if (new Set(songs.map(song => normalizeDuplicateText(song.album)).filter(Boolean)).size > 1) return '专辑不同';
  // 同一首歌的演唱会版、伴奏版可能沿用原曲的全部标签。
  const versions = new Set(songs.map(song =>
    normalizeDuplicateText(filenameStem(song)).match(/\b(?:live|remix|instrumental|acoustic|remaster(?:ed)?)\b|现场|演唱会|伴奏|翻唱|纯音乐/gu)?.join('/') ?? ''));
  if (versions.size > 1) return '文件名中的版本不同';
  let shortest = Infinity;
  let longest = 0;
  for (const { duration } of songs) {
    if (!positiveNumber(duration)) return '时长未知';
    shortest = Math.min(shortest, duration);
    longest = Math.max(longest, duration);
  }
  if (longest - shortest > DURATION_TOLERANCE_SECONDS) return '时长差超过 3 秒';
  if (!compareAudioSpecs(first, songs[1])) return '音质参数相同';
  return '';
}

function recommendation(rankedSongs: DuplicateSong[], options: DuplicateMatchOptions) {
  const { mode, preference } = options;
  // 更改保留偏好时不改变试听用的 A / B 编号，偏好相同时仍按音质排序。
  const recommended = preference
    ? rankedSongs.reduce((best, song) => preference(song) > preference(best) ? song : best)
    : rankedSongs[0];
  const artists = new Set(rankedSongs.map((song) => normalizeDuplicateText(song.artist)).filter(Boolean));

  return {
    title: mode === 'tags' && recommended.title.trim() ? recommended.title.trim() : filenameStem(recommended),
    artist: artists.size > 1 ? '不同歌手' : recommended.artist.trim() || '未知歌手',
    recommendedPath: recommended.path,
  };
}

function createGroup(songs: DuplicateSong[], options: DuplicateMatchOptions, exact = false): DuplicateGroup {
  const rankedSongs = [...songs].sort(compareDuplicateQuality);
  const concern = exact ? '' : reviewReason(rankedSongs);
  return {
    // 完整路径列表避免哈希碰撞，排序确保扫描遍历顺序变化不会改变组 ID。
    id: JSON.stringify(songs.map((song) => song.path).sort()),
    ...recommendation(rankedSongs, options),
    songs: rankedSongs,
    kind: exact ? 'exact' : concern ? 'review' : 'likely',
    reason: exact ? '已核对文件内容' : concern || (options.mode === 'tags' ? '同名、同歌手，时长接近' : '文件名相同，时长接近'),
  };
}

function compareGroups(left: DuplicateGroup, right: DuplicateGroup) {
  return left.title.localeCompare(right.title, 'zh-CN') || left.id.localeCompare(right.id);
}

/** 保留偏好只影响组内推荐和展示信息，不影响哪些文件属于同一组。 */
export function refreshDuplicateRecommendations(groups: DuplicateGroup[], options: DuplicateMatchOptions) {
  let changed = false;
  const next = groups.map(group => {
    const updated = recommendation(group.songs, options);
    if (updated.recommendedPath === group.recommendedPath) return group;
    changed = true;
    return { ...group, ...updated };
  });
  return changed ? next.sort(compareGroups) : groups;
}

export function findDuplicateGroups(
  songs: DuplicateSong[],
  options: DuplicateMatchOptions,
): DuplicateGroup[] {
  const buckets = new Map<string, DuplicateSong[]>();
  const exactSets = new Map<string, DuplicateSong[]>();
  const uniqueSongs = new Map<string, DuplicateSong>();

  for (const song of songs) {
    if (uniqueSongs.has(song.path)) continue;
    uniqueSongs.set(song.path, song);
    if (!song.content_id) continue;
    const matches = exactSets.get(song.content_id);
    if (matches) matches.push(song);
    else exactSets.set(song.content_id, [song]);
  }

  // Do not let a file appear in two groups with conflicting retention choices.
  // Once identical copies are removed the remaining version rejoins tag matching.
  const groups: DuplicateGroup[] = [];
  for (const matches of exactSets.values()) {
    if (matches.length < 2) continue;
    groups.push(createGroup(matches, options, true));
    for (const song of matches) uniqueSongs.delete(song.path);
  }
  for (const song of uniqueSongs.values()) {
    const key = matchKey(song, options.mode);
    if (!key || (options.matchDuration && positiveNumber(song.duration) === 0)) continue;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(song);
    else buckets.set(key, [song]);
  }

  for (const songsWithSameKey of buckets.values()) {
    if (songsWithSameKey.length < 2) continue;
    if (!options.matchDuration) {
      groups.push(createGroup(songsWithSameKey, options));
      continue;
    }

    const byDuration = [...songsWithSameKey].sort(
      (left, right) => left.duration - right.duration || left.path.localeCompare(right.path),
    );
    let cluster: DuplicateSong[] = [];
    for (const song of byDuration) {
      // 对照整组的最短时长，防止 180、183、186 秒经链式匹配合并。
      if (cluster.length > 0 && song.duration - cluster[0].duration > DURATION_TOLERANCE_SECONDS) {
        if (cluster.length > 1) groups.push(createGroup(cluster, options));
        cluster = [];
      }
      cluster.push(song);
    }
    if (cluster.length > 1) groups.push(createGroup(cluster, options));
  }

  return groups.sort(compareGroups);
}

export function duplicateSongBytes(song: DuplicateSong): number {
  return positiveNumber(song.file_size);
}
