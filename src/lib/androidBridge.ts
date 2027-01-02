/**
 * 统一封装 Android 原生 WebView JavascriptInterface 桥接调用，
 * 在桌面端与纯 Web 环境下自动静默降级为空操作。
 */
import type { BookRecord } from '../types';

export interface AndroidBackgroundBridge {
  startOrUpdateTask: (
    kind: 'download' | 'search' | 'tts',
    title: string,
    subtitle: string,
    progress: number,
    max: number
  ) => void;
  stopTask: (kind: 'download' | 'search' | 'tts') => void;
  updateMediaState: (playing: boolean, title: string, subtitle: string) => void;
  requestNotificationPermission: () => void;
}

export interface AndroidReaderBridge {
  setVolumePaging: (enabled: boolean) => void;
  setKeepScreenOn: (enabled: boolean) => void;
  setSystemBarStyle?: (bgHex: string, isLightIcons: boolean) => void;
}

export interface AndroidExporterBridge {
  saveToDownloads: (filename: string, mimeType: string, base64Data: string) => string;
  shareFile: (filename: string, mimeType: string, base64Data: string) => string;
  beginSaveSession?: (filename: string, mimeType: string, shareMode: boolean) => string;
  appendSaveChunk?: (sessionId: string, base64Chunk: string) => string;
  finishSaveSession?: (sessionId: string) => string;
  abortSaveSession?: (sessionId: string) => void;
}

export interface AndroidBookImporterBridge {
  isAvailable: () => boolean;
  pickFiles: (requestId: string) => void;
  pickFolder: (requestId: string) => void;
  readUriBase64: (uriString: string) => string;
  openReadSession?: (uriString: string) => string;
  readSessionChunk?: (sessionId: string, chunkBytes: number) => string;
  closeReadSession?: (sessionId: string) => void;
}

export type WidgetActionKind = 'continue' | 'shelf' | 'search' | 'scraper' | 'import';

export interface WidgetActionPayload {
  action: WidgetActionKind;
  bookId?: string;
  ts?: number;
}

export interface AndroidWidgetBridge {
  isAvailable: () => boolean;
  syncState: (payloadJson: string) => void;
  getStatus: () => string;
  requestPin: (kind: 'card' | 'mini') => string;
  consumePendingAction: () => string;
}

declare global {
  interface Window {
    AndroidBackground?: AndroidBackgroundBridge;
    AndroidReader?: AndroidReaderBridge;
    AndroidExporter?: AndroidExporterBridge;
    AndroidBookImporter?: AndroidBookImporterBridge;
    AndroidWidget?: AndroidWidgetBridge;
    __inkforgeMediaAction?: (action: 'play' | 'pause' | 'next' | 'prev' | 'stop') => void;
    __inkforgeHandleWidgetAction?: (payloadJson: string) => void;
  }
}

let requestedNotifOnce = false;
let lastSyncedCoverKey = '';

export function syncAndroidBackgroundTask(
  kind: 'download' | 'search' | 'tts',
  active: boolean,
  title = '',
  subtitle = '',
  progress = 0,
  max = 0
): void {
  try {
    if (typeof window === 'undefined' || !window.AndroidBackground) return;
    if (active) {
      if (!requestedNotifOnce) {
        requestedNotifOnce = true;
        window.AndroidBackground.requestNotificationPermission();
      }
      window.AndroidBackground.startOrUpdateTask(kind, title, subtitle, progress, max);
    } else {
      window.AndroidBackground.stopTask(kind);
    }
  } catch {
    // 非 Android 或旧版壳环境静默忽略
  }
}

export function syncAndroidMediaState(playing: boolean, title: string, subtitle: string): void {
  try {
    if (typeof window === 'undefined' || !window.AndroidBackground) return;
    window.AndroidBackground.updateMediaState(playing, title, subtitle);
  } catch {
    // 忽略
  }
}

export function syncAndroidSystemBars(bgHex: string, isDarkSurface: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.AndroidReader?.setSystemBarStyle) return;
    window.AndroidReader.setSystemBarStyle(bgHex, isDarkSurface);
  } catch {
    // 忽略
  }
}

export function restoreDefaultAndroidSystemBars(): void {
  syncAndroidSystemBars('#FAF7F1', false);
}

export function isAndroidWidgetSupported(): boolean {
  try {
    return Boolean(typeof window !== 'undefined' && window.AndroidWidget?.isAvailable());
  } catch {
    return false;
  }
}

export function resolveWidgetFeaturedBook(
  books: BookRecord[],
  activeBook?: BookRecord | null
): {
  book: BookRecord | null;
  chapterTitle: string;
  progressPct: number;
} {
  const sorted = [...books].sort(
    (a, b) => (b.lastReadAt || b.updatedAt) - (a.lastReadAt || a.updatedAt)
  );
  const target = activeBook || sorted[0] || null;
  if (!target) {
    return { book: null, chapterTitle: '', progressPct: 0 };
  }
  const rawFraction = target.progress?.fraction ?? 0;
  const progressPct = Math.round(Math.max(0, Math.min(1, rawFraction)) * 100);
  const chIdx = Math.max(0, target.progress?.chapterIndex ?? 0);
  const totalCh = target.chapterCount ?? target.chapters.length;
  let chapterTitle = '';
  if (target.chapters.length > 0) {
    const ch = target.chapters[Math.min(target.chapters.length - 1, chIdx)];
    chapterTitle = ch?.title || '';
  }
  if (!chapterTitle) {
    if (target.progress) {
      chapterTitle = `第 ${chIdx + 1} ${target.kind === 'comic' ? '话' : '章'}`;
    } else if (totalCh > 0) {
      chapterTitle = `共 ${totalCh} ${target.kind === 'comic' ? '话' : '章'}`;
    } else {
      chapterTitle = target.author || '轻点继续阅读';
    }
  }
  return { book: target, chapterTitle, progressPct };
}

export function syncAndroidWidgetState(
  books: BookRecord[],
  activeBook?: BookRecord | null
): void {
  try {
    if (typeof window === 'undefined' || !window.AndroidWidget) return;
    const { book, chapterTitle, progressPct } = resolveWidgetFeaturedBook(books, activeBook);
    if (!book) {
      lastSyncedCoverKey = 'empty';
      window.AndroidWidget.syncState(
        JSON.stringify({
          hasBook: false,
          bookId: '',
          title: '墨铸阅读',
          author: '',
          chapterTitle: '',
          progressPct: 0,
          bookCount: 0,
          coverKey: 'empty',
          coverDataUrl: '',
        })
      );
      return;
    }

    const coverRaw = book.coverDataUrl || '';
    const coverKey = `${book.id}:${coverRaw.length}:${book.title}`;
    const shouldSendCover = coverKey !== lastSyncedCoverKey;
    lastSyncedCoverKey = coverKey;

    window.AndroidWidget.syncState(
      JSON.stringify({
        hasBook: true,
        bookId: book.id,
        title: book.title,
        author: book.author || '佚名',
        chapterTitle,
        progressPct,
        bookCount: Math.max(books.length, 1),
        coverKey,
        coverDataUrl: shouldSendCover ? coverRaw : '__keep__',
      })
    );
  } catch {
    // 非 Android 环境静默忽略
  }
}

export function getAndroidWidgetStatus(): {
  available: boolean;
  cardCount: number;
  miniCount: number;
  pinSupported: boolean;
} {
  try {
    if (typeof window === 'undefined' || !window.AndroidWidget) {
      return { available: false, cardCount: 0, miniCount: 0, pinSupported: false };
    }
    const parsed = JSON.parse(window.AndroidWidget.getStatus() || '{}') as {
      ok?: boolean;
      cardCount?: number;
      miniCount?: number;
      pinSupported?: boolean;
    };
    return {
      available: true,
      cardCount: parsed.cardCount ?? 0,
      miniCount: parsed.miniCount ?? 0,
      pinSupported: Boolean(parsed.pinSupported),
    };
  } catch {
    return { available: false, cardCount: 0, miniCount: 0, pinSupported: false };
  }
}

export function requestPinAndroidWidget(kind: 'card' | 'mini'): {
  ok: boolean;
  pinSupported: boolean;
  reason?: string;
} {
  try {
    if (typeof window === 'undefined' || !window.AndroidWidget) {
      return {
        ok: false,
        pinSupported: false,
        reason: '当前非 Android 手机环境，请在手机端安装 APK 后一键添加桌面小组件',
      };
    }
    const parsed = JSON.parse(window.AndroidWidget.requestPin(kind) || '{}') as {
      ok?: boolean;
      pinSupported?: boolean;
      reason?: string;
    };
    return {
      ok: Boolean(parsed.ok),
      pinSupported: Boolean(parsed.pinSupported),
      reason: parsed.reason,
    };
  } catch (err) {
    return {
      ok: false,
      pinSupported: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export function parseWidgetActionJson(raw: string): WidgetActionPayload | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as { action?: string; bookId?: string; ts?: number };
    const action = parsed.action;
    if (
      action === 'continue' ||
      action === 'shelf' ||
      action === 'search' ||
      action === 'scraper' ||
      action === 'import'
    ) {
      return {
        action,
        bookId: parsed.bookId || undefined,
        ts: parsed.ts,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function consumePendingAndroidWidgetAction(): WidgetActionPayload | null {
  try {
    if (typeof window === 'undefined' || !window.AndroidWidget) return null;
    const raw = window.AndroidWidget.consumePendingAction();
    return parseWidgetActionJson(raw);
  } catch {
    return null;
  }
}
