import type { EncodingOption } from '../types';

export type ScrapeContentMode = 'auto' | 'novel' | 'comic';

export interface ScrapeAndSearchSettings {
  concurrency: number; // 抓书并发线程 1..12，默认 3
  delayMs: number; // 抓书请求间隔 0..5000 ms，默认 150
  maxConcurrentBooks: number; // 同时下载书本数 1..3，默认 2（1 = 严格单本排队）
  fetchCover: boolean; // 同时抓取封面，默认 true
  autoSortByNumber: boolean; // 按章号整理顺序，默认 true
  applyPurify: boolean; // 启用净化规则，默认 true
  encoding: EncodingOption; // 默认 'auto'
  contentMode: ScrapeContentMode; // 默认 'auto'
  searchConcurrency: number; // 搜书并发线程 1..16，默认 8
  searchDelayMs: number; // 搜书请求间隔 0..2000 ms，默认 0
  searchAutoContinue: boolean; // 自动连续搜索全部书源，默认 true
}

export const SCRAPE_SETTINGS_KEY = 'inkforge.scrapeSettings.v1';
const LEGACY_APPLY_PURIFY_KEY = 'inkforge_apply_purify';
const LEGACY_AUTO_SORT_KEY = 'inkforge_auto_sort_chapters';

export const DEFAULT_SCRAPE_SETTINGS: ScrapeAndSearchSettings = {
  concurrency: 3,
  delayMs: 150,
  maxConcurrentBooks: 2,
  fetchCover: true,
  autoSortByNumber: true,
  applyPurify: true,
  encoding: 'auto',
  contentMode: 'auto',
  searchConcurrency: 8,
  searchDelayMs: 0,
  searchAutoContinue: true,
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeEncoding(value: unknown): EncodingOption {
  if (value === 'utf-8' || value === 'gb18030' || value === 'gbk' || value === 'auto') {
    return value;
  }
  return DEFAULT_SCRAPE_SETTINGS.encoding;
}

function sanitizeContentMode(value: unknown): ScrapeContentMode {
  if (value === 'novel' || value === 'comic' || value === 'auto') {
    return value;
  }
  return DEFAULT_SCRAPE_SETTINGS.contentMode;
}

export function sanitizeScrapeSettings(
  input: Partial<ScrapeAndSearchSettings> | null | undefined,
  base: ScrapeAndSearchSettings = DEFAULT_SCRAPE_SETTINGS
): ScrapeAndSearchSettings {
  const src = input && typeof input === 'object' ? input : {};
  return {
    concurrency: clampInt(src.concurrency ?? base.concurrency, base.concurrency, 1, 12),
    delayMs: clampInt(src.delayMs ?? base.delayMs, base.delayMs, 0, 5000),
    maxConcurrentBooks: clampInt(
      src.maxConcurrentBooks ?? base.maxConcurrentBooks,
      base.maxConcurrentBooks,
      1,
      3
    ),
    fetchCover: typeof src.fetchCover === 'boolean' ? src.fetchCover : base.fetchCover,
    autoSortByNumber:
      typeof src.autoSortByNumber === 'boolean' ? src.autoSortByNumber : base.autoSortByNumber,
    applyPurify: typeof src.applyPurify === 'boolean' ? src.applyPurify : base.applyPurify,
    encoding: src.encoding !== undefined ? sanitizeEncoding(src.encoding) : base.encoding,
    contentMode:
      src.contentMode !== undefined ? sanitizeContentMode(src.contentMode) : base.contentMode,
    searchConcurrency: clampInt(
      src.searchConcurrency ?? base.searchConcurrency,
      base.searchConcurrency,
      1,
      16
    ),
    searchDelayMs: clampInt(src.searchDelayMs ?? base.searchDelayMs, base.searchDelayMs, 0, 2000),
    searchAutoContinue:
      typeof src.searchAutoContinue === 'boolean'
        ? src.searchAutoContinue
        : base.searchAutoContinue,
  };
}

function readInitialFromStorage(): ScrapeAndSearchSettings {
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_SCRAPE_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(SCRAPE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ScrapeAndSearchSettings>;
      return sanitizeScrapeSettings(parsed, DEFAULT_SCRAPE_SETTINGS);
    }
    // 兼容迁移旧版分散保存的开关
    const legacyPurify = localStorage.getItem(LEGACY_APPLY_PURIFY_KEY);
    const legacySort = localStorage.getItem(LEGACY_AUTO_SORT_KEY);
    return sanitizeScrapeSettings(
      {
        applyPurify: legacyPurify === null ? DEFAULT_SCRAPE_SETTINGS.applyPurify : legacyPurify === '1',
        autoSortByNumber:
          legacySort === null ? DEFAULT_SCRAPE_SETTINGS.autoSortByNumber : legacySort === '1',
      },
      DEFAULT_SCRAPE_SETTINGS
    );
  } catch {
    return { ...DEFAULT_SCRAPE_SETTINGS };
  }
}

function persistSettings(next: ScrapeAndSearchSettings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SCRAPE_SETTINGS_KEY, JSON.stringify(next));
    // 同步维护旧键以防其他旧脚本读取
    localStorage.setItem(LEGACY_APPLY_PURIFY_KEY, next.applyPurify ? '1' : '0');
    localStorage.setItem(LEGACY_AUTO_SORT_KEY, next.autoSortByNumber ? '1' : '0');
  } catch {
    // 忽略配额或隐私模式异常
  }
}

let currentSettings: ScrapeAndSearchSettings = readInitialFromStorage();
const listeners = new Set<(settings: ScrapeAndSearchSettings) => void>();

function emit(): void {
  for (const cb of listeners) {
    try {
      cb(currentSettings);
    } catch {
      // 忽略单个监听异常
    }
  }
}

export function getScrapeSettings(): ScrapeAndSearchSettings {
  return currentSettings;
}

export function updateScrapeSettings(
  patch: Partial<ScrapeAndSearchSettings>
): ScrapeAndSearchSettings {
  currentSettings = sanitizeScrapeSettings(patch, currentSettings);
  persistSettings(currentSettings);
  emit();
  return currentSettings;
}

export function resetScrapeSettings(): ScrapeAndSearchSettings {
  currentSettings = { ...DEFAULT_SCRAPE_SETTINGS };
  persistSettings(currentSettings);
  emit();
  return currentSettings;
}

export function reloadScrapeSettingsFromStorage(): ScrapeAndSearchSettings {
  currentSettings = readInitialFromStorage();
  emit();
  return currentSettings;
}

export function subscribeScrapeSettings(
  listener: (settings: ScrapeAndSearchSettings) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
