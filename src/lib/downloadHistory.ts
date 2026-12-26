import type { SourceKind } from '../types';

export type DownloadHistoryStatus = 'done' | 'error' | 'cancelled';

export interface DownloadHistoryRecord {
  id: string;
  bookId?: string;
  title: string;
  author?: string;
  kind: SourceKind;
  sourceUrl: string;
  ruleId?: string;
  ruleName?: string;
  startChap: number;
  endChap: number;
  chapterCount: number;
  totalWords: number;
  totalImages?: number;
  failedChapters?: number;
  status: DownloadHistoryStatus;
  error?: string;
  startedAt: number;
  finishedAt: number;
}

const STORAGE_KEY = 'inkforge.downloadHistory.v1';
const MAX_RECORDS = 200;
const DEDUP_WINDOW_MS = 5000;

let cachedHistory: DownloadHistoryRecord[] | null = null;
const listeners = new Set<() => void>();

function normalizeUrlForMatch(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.origin.toLowerCase()}${pathname}${u.search}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

function normalizeTitleForMatch(raw?: string): string {
  if (!raw) return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[《》「」【】()（）\[\]\s·•:：\-—_]/g, '');
}

function loadFromStorage(): DownloadHistoryRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is DownloadHistoryRecord =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.title === 'string' &&
          typeof item.sourceUrl === 'string' &&
          typeof item.finishedAt === 'number'
      )
      .sort((a, b) => b.finishedAt - a.finishedAt)
      .slice(0, MAX_RECORDS);
  } catch {
    return [];
  }
}

function ensureLoaded(): DownloadHistoryRecord[] {
  if (cachedHistory === null) {
    cachedHistory = loadFromStorage();
  }
  return cachedHistory;
}

function persist(next: DownloadHistoryRecord[]): void {
  const sorted = next.slice().sort((a, b) => b.finishedAt - a.finishedAt).slice(0, MAX_RECORDS);
  cachedHistory = sorted;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sorted));
    }
  } catch {
    // 忽略存储空间配额异常
  }
  emit();
}

function emit(): void {
  const snap = getDownloadHistory();
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // 忽略单个监听异常
    }
  }
  void snap;
}

export function subscribeDownloadHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reloadDownloadHistoryFromStorage(): DownloadHistoryRecord[] {
  cachedHistory = loadFromStorage();
  return cachedHistory.slice();
}

export function getDownloadHistory(): DownloadHistoryRecord[] {
  return ensureLoaded().slice();
}

export function recordDownloadHistory(
  entry: Omit<DownloadHistoryRecord, 'id'>
): DownloadHistoryRecord {
  const current = ensureLoaded();
  const normUrl = normalizeUrlForMatch(entry.sourceUrl);
  const dupIdx = current.findIndex(
    (item) =>
      normalizeUrlForMatch(item.sourceUrl) === normUrl &&
      item.status === entry.status &&
      Math.abs(entry.finishedAt - item.finishedAt) <= DEDUP_WINDOW_MS
  );

  if (dupIdx >= 0) {
    const updated: DownloadHistoryRecord = {
      ...current[dupIdx],
      ...entry,
      id: current[dupIdx].id,
    };
    const next = current.slice();
    next[dupIdx] = updated;
    persist(next);
    return updated;
  }

  const created: DownloadHistoryRecord = {
    ...entry,
    id: `hist-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
  };
  persist([created, ...current]);
  return created;
}

export function removeDownloadHistory(id: string): void {
  const next = ensureLoaded().filter((item) => item.id !== id);
  persist(next);
}

export function clearDownloadHistory(): void {
  persist([]);
}

export function hasDownloadedUrlOrTitle(sourceUrl?: string, title?: string): boolean {
  const normUrl = normalizeUrlForMatch(sourceUrl);
  const normTitle = normalizeTitleForMatch(title);
  if (!normUrl && !normTitle) return false;

  const list = ensureLoaded();
  for (const item of list) {
    if (item.status !== 'done') continue;
    if (normUrl && normalizeUrlForMatch(item.sourceUrl) === normUrl) {
      return true;
    }
    if (normTitle && normalizeTitleForMatch(item.title) === normTitle) {
      return true;
    }
  }
  return false;
}
