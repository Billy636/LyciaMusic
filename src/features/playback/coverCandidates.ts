/** Keep the current artwork, temporary next song and ordered neighbours in the same four slots. */
export function coverCandidates(path: string, order: string[], temporary?: string): string[] {
  const candidates = new Set([path]);
  if (temporary) candidates.add(temporary);
  const index = order.indexOf(path);
  if (index >= 0 && order.length > 1) {
    candidates.add(order[(index + order.length - 1) % order.length]);
    candidates.add(order[(index + 1) % order.length]);
  }
  return [...candidates];
}
