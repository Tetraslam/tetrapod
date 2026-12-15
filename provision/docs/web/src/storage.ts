import type { LibraryEntry } from "./types";

const KEY_RECENT = "tetrapod_docs_recent_v1";
const KEY_SAVED = "tetrapod_docs_saved_v1";
const KEY_NAME = "tetrapod_docs_author_v1";
const MAX_RECENT = 40;

function readList(key: string): LibraryEntry[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LibraryEntry =>
        Boolean(item) && typeof item.fileName === "string" && item.fileName.length > 0,
    );
  } catch {
    return [];
  }
}

function writeList(key: string, items: LibraryEntry[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // ignore quota errors
  }
}

export function getSavedDisplayName(): string {
  try {
    return localStorage.getItem(KEY_NAME) ?? "";
  } catch {
    return "";
  }
}

export function setSavedDisplayName(name: string): void {
  try {
    localStorage.setItem(KEY_NAME, name.trim());
  } catch {
    // ignore
  }
}

export function getLocalRecent(): LibraryEntry[] {
  return readList(KEY_RECENT).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
}

export function getLocalSaved(): LibraryEntry[] {
  return readList(KEY_SAVED).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
}

export function isLocalSaved(fileName: string): boolean {
  return readList(KEY_SAVED).some((item) => item.fileName === fileName);
}

export function recordLocalOpen(entry: {
  fileName: string;
  title: string;
  hasPassword?: boolean;
  openThreads?: number;
  author?: string | null;
}): void {
  const now = Date.now();
  const savedSet = new Set(readList(KEY_SAVED).map((i) => i.fileName));
  const prev = readList(KEY_RECENT).filter((i) => i.fileName !== entry.fileName);
  const next: LibraryEntry = {
    fileName: entry.fileName,
    title: entry.title || entry.fileName,
    saved: savedSet.has(entry.fileName),
    lastOpenedAt: now,
    hasPassword: entry.hasPassword,
    openThreads: entry.openThreads,
    author: entry.author ?? null,
  };
  writeList(KEY_RECENT, [next, ...prev].slice(0, MAX_RECENT));

  // Keep saved title fresh too
  if (savedSet.has(entry.fileName)) {
    const saved = readList(KEY_SAVED).map((item) =>
      item.fileName === entry.fileName
        ? {
            ...item,
            title: entry.title || item.title,
            hasPassword: entry.hasPassword ?? item.hasPassword,
            openThreads: entry.openThreads ?? item.openThreads,
            lastOpenedAt: now,
          }
        : item,
    );
    writeList(KEY_SAVED, saved);
  }
}

export function toggleLocalSaved(entry: {
  fileName: string;
  title: string;
  saved: boolean;
  hasPassword?: boolean;
  openThreads?: number;
}): void {
  const now = Date.now();
  const currentSaved = readList(KEY_SAVED).filter((i) => i.fileName !== entry.fileName);
  if (entry.saved) {
    currentSaved.unshift({
      fileName: entry.fileName,
      title: entry.title || entry.fileName,
      saved: true,
      lastOpenedAt: now,
      hasPassword: entry.hasPassword,
      openThreads: entry.openThreads,
    });
  }
  writeList(KEY_SAVED, currentSaved);

  const recent = readList(KEY_RECENT).map((i) =>
    i.fileName === entry.fileName ? { ...i, saved: entry.saved } : i,
  );
  writeList(KEY_RECENT, recent);
}

/**
 * Merge local browser history/bookmarks with synced server library for signed-in users.
 */
export function mergeLibrary(local: LibraryEntry[], server: LibraryEntry[]): LibraryEntry[] {
  const byName = new Map<string, LibraryEntry>();
  for (const item of local) {
    byName.set(item.fileName, item);
  }
  for (const item of server) {
    const existing = byName.get(item.fileName);
    if (!existing) {
      byName.set(item.fileName, item);
    } else {
      byName.set(item.fileName, {
        fileName: item.fileName,
        title: item.title && item.title !== item.fileName ? item.title : existing.title,
        saved: item.saved || existing.saved,
        lastOpenedAt: Math.max(item.lastOpenedAt, existing.lastOpenedAt),
        hasPassword: item.hasPassword ?? existing.hasPassword,
        openThreads: item.openThreads ?? existing.openThreads,
        author: item.author ?? existing.author,
      });
    }
  }
  return [...byName.values()].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
}

/**
 * Extract a Zipline filename from a pasted URL or plain filename:
 * - https://i.tetraslam.world/u/abc123.md -> abc123.md
 * - https://i.tetraslam.world/raw/abc123.md -> abc123.md
 * - https://i.tetraslam.world/view/abc123.md -> abc123.md
 * - https://doc.tetraslam.world/abc123.md -> abc123.md
 * - abc123.md -> abc123.md
 */
export function extractFileNameFromInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const parts = u.pathname.split("/").filter(Boolean);
      const last = parts[parts.length - 1];
      return last ? decodeURIComponent(last) : null;
    }
  } catch {
    return null;
  }
  const clean = trimmed.replace(/^\/+/, "").split(/[?#]/)[0] ?? "";
  const segs = clean.split("/").filter(Boolean);
  return segs[segs.length - 1] ?? null;
}
