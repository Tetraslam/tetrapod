export type RailInput = {
  id: string;
  targetTop: number;
  height: number;
};

/**
 * Google Docs / Tufte margin collision layout.
 * - Sorts cards by their highlight's vertical targetTop.
 * - When activeId is set, pins that card at its targetTop and pushes cards
 *   above upward and cards below downward so nothing overlaps.
 * - Keeps all positions >= 0.
 */
export function computeRailPositions(
  items: RailInput[],
  activeId: string | null,
  gap = 12,
): Map<string, number> {
  const result = new Map<string, number>();
  if (items.length === 0) return result;

  const sorted = [...items].sort((a, b) => a.targetTop - b.targetTop || a.id.localeCompare(b.id));
  const tops = new Array<number>(sorted.length).fill(0);

  const activeIdx = activeId ? sorted.findIndex((item) => item.id === activeId) : -1;

  if (activeIdx === -1) {
    let cursor = 0;
    for (let i = 0; i < sorted.length; i++) {
      const item = sorted[i]!;
      const y = Math.max(0, item.targetTop, cursor);
      tops[i] = y;
      cursor = y + item.height + gap;
    }
  } else {
    const active = sorted[activeIdx]!;
    tops[activeIdx] = Math.max(0, active.targetTop);

    // Push downward below active
    let downCursor = tops[activeIdx]! + active.height + gap;
    for (let i = activeIdx + 1; i < sorted.length; i++) {
      const item = sorted[i]!;
      const y = Math.max(item.targetTop, downCursor);
      tops[i] = y;
      downCursor = y + item.height + gap;
    }

    // Push upward above active
    let upLimit = tops[activeIdx]! - gap;
    for (let i = activeIdx - 1; i >= 0; i--) {
      const item = sorted[i]!;
      const idealBottom = item.targetTop + item.height;
      const y = idealBottom <= upLimit ? item.targetTop : upLimit - item.height;
      tops[i] = y;
      upLimit = y - gap;
    }

    // If upward push went negative, shift the whole stack down from 0 so nothing clips.
    if (tops[0]! < 0) {
      let cursor = 0;
      for (let i = 0; i < sorted.length; i++) {
        const item = sorted[i]!;
        const y = Math.max(cursor, tops[i]!);
        tops[i] = y;
        cursor = y + item.height + gap;
      }
    }
  }

  for (let i = 0; i < sorted.length; i++) {
    result.set(sorted[i]!.id, Math.round(tops[i]!));
  }
  return result;
}
