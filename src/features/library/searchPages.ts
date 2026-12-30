import { toRaw } from 'vue';

// Only a successful page append can carry this identity forward. Do not keep
// earlier arrays alive or compare the entire prefix on each scroll.
const series = new WeakMap<string[], symbol>();

export function appendSearchPage(paths: string[], page: string[]) {
  if (!page.length) return paths;
  const previous = toRaw(paths);
  const next = previous.concat(page);
  const id = series.get(previous) ?? Symbol();
  series.set(previous, id);
  series.set(next, id);
  return next;
}

export function extendsSearchPage(previous: string[], next: string[]) {
  const id = series.get(toRaw(previous));
  return id !== undefined && next.length > previous.length && series.get(toRaw(next)) === id;
}
