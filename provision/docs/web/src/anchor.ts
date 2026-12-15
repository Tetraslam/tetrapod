import type { Anchor } from "./types";

export type ResolvedSpan = {
  id: string;
  start: number;
  end: number;
  isDraft?: boolean;
};

/**
 * Pure offset resolver: validates exact text at [start, end), and falls back to
 * prefix/suffix-scored exact matching if the document HTML changed slightly.
 */
export function resolveTextOffset(
  fullText: string,
  anchor: Anchor,
): { start: number; end: number } | null {
  if (!anchor.exact) return null;
  if (
    anchor.start >= 0 &&
    anchor.end <= fullText.length &&
    anchor.end > anchor.start &&
    fullText.slice(anchor.start, anchor.end) === anchor.exact
  ) {
    return { start: anchor.start, end: anchor.end };
  }

  // Find all exact occurrences and score them by prefix/suffix match + proximity.
  const matches: Array<{ start: number; end: number; score: number }> = [];
  let from = 0;
  while (from <= fullText.length) {
    const idx = fullText.indexOf(anchor.exact, from);
    if (idx === -1) break;
    let score = 0;
    if (anchor.prefix) {
      const actualPrefix = fullText.slice(Math.max(0, idx - anchor.prefix.length), idx);
      if (actualPrefix.endsWith(anchor.prefix.slice(-24))) score += 4;
      else if (actualPrefix.endsWith(anchor.prefix.slice(-8))) score += 2;
    }
    if (anchor.suffix) {
      const actualSuffix = fullText.slice(
        idx + anchor.exact.length,
        idx + anchor.exact.length + anchor.suffix.length,
      );
      if (actualSuffix.startsWith(anchor.suffix.slice(0, 24))) score += 4;
      else if (actualSuffix.startsWith(anchor.suffix.slice(0, 8))) score += 2;
    }
    const dist = Math.abs(idx - anchor.start);
    score -= Math.min(dist / 10000, 1);
    matches.push({ start: idx, end: idx + anchor.exact.length, score });
    from = idx + 1;
  }

  if (matches.length === 0) return null;
  matches.sort((a, b) => b.score - a.score);
  return { start: matches[0]!.start, end: matches[0]!.end };
}

function isIgnoredNode(node: Node, container: HTMLElement): boolean {
  let cur: Node | null = node.parentNode;
  while (cur && cur !== container) {
    if (cur instanceof HTMLElement && cur.hasAttribute("data-no-anchor")) {
      return true;
    }
    cur = cur.parentNode;
  }
  return false;
}

export function collectTextNodes(
  container: HTMLElement,
): Array<{ node: Text; start: number; end: number }> {
  const result: Array<{ node: Text; start: number; end: number }> = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (!isIgnoredNode(textNode, container) && textNode.data.length > 0) {
      const len = textNode.data.length;
      result.push({ node: textNode, start: offset, end: offset + len });
      offset += len;
    }
    current = walker.nextNode();
  }
  return result;
}

export function getFullText(container: HTMLElement): string {
  return collectTextNodes(container)
    .map((n) => n.node.data)
    .join("");
}

function rangePointToOffset(
  container: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number | null {
  const nodes = collectTextNodes(container);
  if (nodes.length === 0) return 0;

  if (targetNode.nodeType === Node.TEXT_NODE) {
    const entry = nodes.find((n) => n.node === targetNode);
    if (entry) {
      return entry.start + Math.min(targetOffset, entry.node.data.length);
    }
  }

  // Element boundary: count all text before (targetNode, targetOffset).
  try {
    const pre = document.createRange();
    pre.selectNodeContents(container);
    pre.setEnd(targetNode, targetOffset);
    let total = 0;
    for (const entry of nodes) {
      const cmpEnd = pre.comparePoint(entry.node, entry.node.data.length);
      if (cmpEnd <= 0) {
        total += entry.node.data.length;
        continue;
      }
      const cmpStart = pre.comparePoint(entry.node, 0);
      if (cmpStart <= 0) {
        // Point lands inside this text node
        if (entry.node === targetNode) {
          total += Math.min(targetOffset, entry.node.data.length);
        }
        break;
      }
      break;
    }
    return total;
  } catch {
    return null;
  }
}

export function getSelectionAnchor(
  container: HTMLElement,
  selection: Selection | null,
): { anchor: Anchor; rect: DOMRect } | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;

  const rawStart = rangePointToOffset(container, range.startContainer, range.startOffset);
  const rawEnd = rangePointToOffset(container, range.endContainer, range.endOffset);
  if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;

  const fullText = getFullText(container);
  let start = rawStart;
  let end = rawEnd;
  // Trim leading/trailing whitespace from the anchor so highlights look crisp.
  while (start < end && /\s/.test(fullText[start] ?? "")) start++;
  while (end > start && /\s/.test(fullText[end - 1] ?? "")) end--;
  if (end <= start) return null;

  const exact = fullText.slice(start, end);
  if (!exact.trim() || exact.length > 2000) return null;

  const prefix = fullText.slice(Math.max(0, start - 64), start);
  const suffix = fullText.slice(end, Math.min(fullText.length, end + 64));
  const rects = range.getClientRects();
  const rect = rects.length > 0 ? rects[rects.length - 1]! : range.getBoundingClientRect();

  return {
    anchor: { start, end, exact, prefix, suffix },
    rect,
  };
}

export function clearHighlights(container: HTMLElement): void {
  const marks = container.querySelectorAll("mark.hl");
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
  }
  container.normalize();
}

export function applyHighlights(
  container: HTMLElement,
  spans: ResolvedSpan[],
  activeId: string | null,
  hoverId: string | null,
): Map<string, HTMLElement> {
  clearHighlights(container);
  const firstMarkById = new Map<string, HTMLElement>();
  if (spans.length === 0) return firstMarkById;

  const nodes = collectTextNodes(container);
  if (nodes.length === 0) return firstMarkById;

  const boundaries = new Set<number>();
  for (const s of spans) {
    boundaries.add(s.start);
    boundaries.add(s.end);
  }

  for (const entry of nodes) {
    const covering = spans.filter((s) => s.start < entry.end && s.end > entry.start);
    if (covering.length === 0) continue;

    const points = new Set<number>([entry.start, entry.end]);
    for (const s of covering) {
      if (s.start > entry.start && s.start < entry.end) points.add(s.start);
      if (s.end > entry.start && s.end < entry.end) points.add(s.end);
    }
    const sorted = [...points].sort((a, b) => a - b);

    const frag = document.createDocumentFragment();
    for (let i = 0; i < sorted.length - 1; i++) {
      const segStart = sorted[i]!;
      const segEnd = sorted[i + 1]!;
      const sliceText = entry.node.data.slice(segStart - entry.start, segEnd - entry.start);
      if (!sliceText) continue;

      const activeHere = covering.filter((s) => s.start <= segStart && s.end >= segEnd);
      if (activeHere.length === 0) {
        frag.appendChild(document.createTextNode(sliceText));
        continue;
      }

      const mark = document.createElement("mark");
      const ids = activeHere.map((s) => s.id);
      mark.className = "hl";
      if (activeHere.some((s) => s.isDraft)) mark.classList.add("hl-draft");
      if (activeId && ids.includes(activeId)) mark.classList.add("hl-active");
      if (hoverId && ids.includes(hoverId)) mark.classList.add("hl-hover");
      if (ids.length > 1) mark.classList.add("hl-overlap");
      mark.dataset.threads = ids.join(",");
      mark.textContent = sliceText;

      for (const id of ids) {
        if (!firstMarkById.has(id)) firstMarkById.set(id, mark);
      }
      frag.appendChild(mark);
    }

    entry.node.parentNode?.replaceChild(frag, entry.node);
  }

  return firstMarkById;
}
