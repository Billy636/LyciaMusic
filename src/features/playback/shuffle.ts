interface LegacyCycle {
  members: string[];
  remaining: string[];
  recent: string[];
}

interface ShuffleProgress {
  cursor: number;
  skipped: number[];
  recent: string[];
}

const RECENT_LIMIT = 256;

const readPaths = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((path): path is string => typeof path === 'string' && !!path))]
  : [];

const shufflePaths = (paths: string[]): string[] => {
  const result = [...paths];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
};

/** A path-only shuffle cycle. Browsing and metadata reloads do not reset it. */
export function createShuffleCycle(saved?: unknown, savedOrder?: unknown) {
  const legacy = saved as Partial<LegacyCycle> | undefined;
  const progress = saved as Partial<ShuffleProgress> | undefined;
  let order = readPaths(savedOrder);
  const restoredCursor = progress?.cursor ?? 0;
  let cursor = Number.isInteger(restoredCursor) ? Math.min(order.length, Math.max(0, restoredCursor)) : 0;
  const skipped = new Set<number>();
  if (Array.isArray(progress?.skipped)) {
    for (const i of progress.skipped) if (Number.isInteger(i) && i >= cursor && i < order.length) skipped.add(i);
  }
  if (legacy?.members) {
    const members = new Set(readPaths(legacy.members));
    const pending = readPaths(legacy.remaining).filter(path => members.delete(path));
    cursor = members.size;
    order = [...members, ...pending];
  }
  let positions = new Map(order.map((path, index) => [path, index]));
  let recent = readPaths(progress?.recent).slice(-RECENT_LIMIT);
  let lastPaths: string[] | undefined;
  let revision = 0;

  const installOrder = (played: string[], pending: string[]) => {
    cursor = played.length;
    order = played.concat(pending);
    positions = new Map(order.map((path, index) => [path, index]));
    skipped.clear();
    revision++;
  };

  const advance = () => {
    while (skipped.delete(cursor)) cursor++;
  };
  advance();
  const discard = (path: string) => {
    const index = positions.get(path);
    if (index === undefined || index < cursor) return;
    skipped.add(index);
    advance();
  };

  const newRound = (paths: string[], currentPath?: string): string[] => {
    // Keep recent tracks out of the opening portion, while leaving the rest
    // shuffled so the same group does not remain at the end of every round.
    const cooldown = Math.min(20, Math.floor(paths.length / 3));
    const avoid = new Set(cooldown > 0 ? recent.slice(-cooldown) : []);
    if (currentPath) avoid.add(currentPath);
    const shuffled = shufflePaths(paths);
    for (let index = 0; index < cooldown; index += 1) {
      if (!avoid.has(shuffled[index])) continue;
      const freshIndex = shuffled.findIndex((path, position) => position >= cooldown && !avoid.has(path));
      if (freshIndex >= 0) {
        [shuffled[index], shuffled[freshIndex]] = [shuffled[freshIndex], shuffled[index]];
      }
    }
    if (shuffled.length > 1 && shuffled[0] === currentPath) {
      const other = 1 + Math.floor(Math.random() * (shuffled.length - 1));
      [shuffled[0], shuffled[other]] = [shuffled[other], shuffled[0]];
    }
    return shuffled;
  };

  const reconcile = (paths: string[], currentPath?: string) => {
    // Both queue and source orders are shallow refs replaced on membership edits.
    if (paths === lastPaths) return;
    lastPaths = paths;
    const members = new Set(paths.filter(Boolean));
    if (members.size === order.length && order.every(path => members.has(path))) return;

    const played: string[] = [];
    const pending: string[] = [];
    order.forEach((path, index) => {
      if (!members.delete(path)) return;
      if (index < cursor || skipped.has(index)) played.push(path);
      else pending.push(path);
    });
    if (currentPath && members.delete(currentPath)) played.push(currentPath);
    if (!members.size) {
      installOrder(played, pending);
      return;
    }
    for (const path of members) pending.push(path);
    installOrder(played, newRound(pending, currentPath));
  };

  const remember = (path: string) => {
    recent = [...recent.filter(candidate => candidate !== path), path].slice(-RECENT_LIMIT);
  };

  return {
    has(path: string, paths: string[], currentPath?: string) {
      reconcile(paths, currentPath);
      return positions.has(path);
    },
    peekNext(paths: string[], currentPath?: string): string | undefined {
      reconcile(paths, currentPath);
      if (cursor === order.length && order.length) installOrder([], newRound(order, currentPath));
      return order[cursor];
    },
    record(path: string, paths: string[], currentPath?: string) {
      reconcile(paths, currentPath);
      discard(path);
      remember(path);
    },
    remember,
    discard,
    reset() {
      lastPaths = undefined;
      installOrder([], []);
    },
    snapshot() {
      // Compact manual out-of-order selections only when saving, off the play path.
      if (skipped.size > RECENT_LIMIT) {
        const played = order.slice(0, cursor);
        const pending: string[] = [];
        for (let i = cursor; i < order.length; i++) {
          (skipped.has(i) ? played : pending).push(order[i]);
        }
        installOrder(played, pending);
      }
      return { revision, order, progress: { cursor, skipped: [...skipped], recent } };
    },
  };
}
