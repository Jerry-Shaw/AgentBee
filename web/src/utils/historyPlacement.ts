interface LocalNode {
  role: string;
  time?: string;
  status?: string;
}

/** Position whole unmatched turns, never independently sort their messages.
 * Identity anchors remain authoritative; timestamps are only a fallback.
 */
export function unmatchedBlockPlacement(
  local: readonly LocalNode[],
  index: number,
  hasAnchor: (index: number) => boolean,
): { end: number; time: number | null; live: boolean } {
  let end = index + 1;
  while (end < local.length && !hasAnchor(end) && local[end].role !== 'user') end += 1;
  const block = local.slice(index, end);
  const times = block.map(item => parseHistoryTime(item.time));
  return {
    end,
    time: times.find(time => time !== null) ?? null,
    live: block.some(item => item.status === 'loading'),
  };
}

export function parseHistoryTime(value?: string): number | null {
  if (!value?.trim()) return null;
  // Explicit local ISO syntax avoids implementation-dependent parsing of SQL dates.
  const normalized = value.trim().replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T');
  const result = Date.parse(normalized);
  return Number.isFinite(result) ? result : null;
}

export function historyPrecedesBlock(
  historyTime: string,
  block: { time: number | null; live: boolean },
): boolean {
  // Unknown timestamps retain the previous conservative placement.
  if (block.live || block.time === null) return true;
  const time = parseHistoryTime(historyTime);
  return time === null || time <= block.time;
}
