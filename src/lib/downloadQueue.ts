import { fetchFullCatalog, scrapeBook, type ContentMode } from './scraper';
import { generateEpub } from './exporters';
import { getScrapeSettings, subscribeScrapeSettings } from './scrapeSettings';
import { recordDownloadHistory } from './downloadHistory';
import type {
  BookRecord,
  CatalogResult,
  EncodingOption,
  ScrapeLogEntry,
  ScrapeProgress,
} from '../types';

export type QueueTaskStatus =
  | 'queued'
  | 'catalog'
  | 'running'
  | 'paused'
  | 'packing'
  | 'done'
  | 'error'
  | 'cancelled';

export interface DownloadTask {
  id: string;
  title: string;
  author?: string;
  sourceUrl: string;
  catalog: CatalogResult | null;
  startChap: number;
  endChap: number;
  encoding: EncodingOption;
  contentMode: ContentMode;
  fetchCover: boolean;
  applyPurify: boolean;
  autoSortByNumber: boolean;
  ruleId: string;
  status: QueueTaskStatus;
  progress: ScrapeProgress;
  logs: ScrapeLogEntry[];
  error?: string;
  resultBook?: BookRecord;
  createdAt: number;
}

let tasks: DownloadTask[] = [];
const controllers = new Map<string, AbortController>();
const pausedFlags = new Map<string, boolean>();
const listeners = new Set<() => void>();
let completedHandler: ((book: BookRecord) => Promise<void> | void) | null = null;
let autoStartedCount = 0;

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function emit(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // 忽略单个监听异常
    }
  }
}

export function subscribeQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerQueueBookHandler(handler: (book: BookRecord) => Promise<void> | void): void {
  completedHandler = handler;
}

export function getQueueTasks(): DownloadTask[] {
  return tasks;
}

export function isQueueTaskActiveStatus(status: QueueTaskStatus): boolean {
  return (
    status === 'queued' ||
    status === 'catalog' ||
    status === 'running' ||
    status === 'paused' ||
    status === 'packing'
  );
}

export function getActiveQueueCount(): number {
  return tasks.filter((t) => isQueueTaskActiveStatus(t.status)).length;
}

export function getRunningQueueCount(): number {
  return tasks.filter(
    (t) => t.status === 'catalog' || t.status === 'running' || t.status === 'paused' || t.status === 'packing'
  ).length;
}

export function getQueueSummary(): {
  active: number;
  running: number;
  queued: number;
  done: number;
  avgPct: number;
  currentTitle: string;
} {
  const activeTasks = tasks.filter((t) => isQueueTaskActiveStatus(t.status));
  const runningTasks = activeTasks.filter((t) => t.status !== 'queued');
  const queued = activeTasks.length - runningTasks.length;
  const done = tasks.filter((t) => t.status === 'done').length;
  let pctSum = 0;
  for (const t of runningTasks) {
    const p = t.progress.total > 0 ? Math.min(100, (t.progress.done / t.progress.total) * 100) : 0;
    pctSum += p;
  }
  const avgPct = runningTasks.length > 0 ? Math.round(pctSum / runningTasks.length) : 0;
  const primary = runningTasks[0] || activeTasks[0];
  return {
    active: activeTasks.length,
    running: runningTasks.length,
    queued,
    done,
    avgPct,
    currentTitle: primary?.title || '',
  };
}

function updateTask(id: string, patch: Partial<DownloadTask>): void {
  tasks = tasks.map((t) => (t.id === id ? { ...t, ...patch } : t));
  emit();
}

function appendTaskLog(id: string, entry: ScrapeLogEntry): void {
  tasks = tasks.map((t) =>
    t.id === id ? { ...t, logs: [...t.logs.slice(-79), entry] } : t
  );
  emit();
}

function pumpQueue(): void {
  const maxBooks = Math.max(1, Math.min(3, getScrapeSettings().maxConcurrentBooks));
  const activeCount = getRunningQueueCount();
  const availableSlots = maxBooks - activeCount;
  if (availableSlots <= 0) return;

  // 按队列顺序 FIFO 取出等待中的任务
  const waiting = tasks.filter((t) => t.status === 'queued').slice(0, availableSlots);
  for (const task of waiting) {
    autoStartedCount++;
    void runTask(task.id);
  }
}

// 当用户调高「同时下载书本数」时，立即唤醒排队中的下一本书
subscribeScrapeSettings(() => {
  pumpQueue();
});

async function runTask(taskId: string): Promise<void> {
  const initialTask = tasks.find((t) => t.id === taskId);
  if (!initialTask || initialTask.status !== 'queued') return;

  const ctrl = new AbortController();
  controllers.set(taskId, ctrl);
  pausedFlags.set(taskId, false);
  const startedAt = Date.now();
  let lastFailedChapters = 0;
  let resolvedRuleId = initialTask.ruleId;
  let resolvedRuleName: string | undefined;

  try {
    let catalog = initialTask.catalog;
    let startChap = initialTask.startChap;
    let endChap = initialTask.endChap;
    if (catalog) {
      resolvedRuleId = catalog.ruleId || initialTask.ruleId;
      resolvedRuleName = catalog.ruleName;
    }

    if (!catalog) {
      updateTask(taskId, {
        status: 'catalog',
        error: undefined,
        progress: {
          phase: 'catalog',
          done: 0,
          total: 0,
          failed: 0,
          currentTitle: '正在解析目录...',
          speedCharsPerSec: 0,
        },
      });
      appendTaskLog(taskId, {
        time: nowTime(),
        level: 'info',
        message: `开始解析目录：${initialTask.sourceUrl}`,
      });

      const parsed = await fetchFullCatalog(initialTask.sourceUrl, {
        ruleId: initialTask.ruleId,
        contentMode: initialTask.contentMode,
        encoding: initialTask.encoding,
        autoSortByNumber: initialTask.autoSortByNumber,
        onLog: (entry) => appendTaskLog(taskId, entry),
      });

      if (ctrl.signal.aborted) {
        updateTask(taskId, {
          status: 'cancelled',
          progress: { ...initialTask.progress, phase: 'cancelled', currentTitle: '已取消' },
        });
        return;
      }

      if (!parsed.chapters || parsed.chapters.length === 0) {
        throw new Error('未识别到章节目录链接，可在抓书工坊手动切换规则重试');
      }

      catalog = parsed;
      resolvedRuleId = parsed.ruleId || initialTask.ruleId;
      resolvedRuleName = parsed.ruleName;
      startChap = 1;
      endChap = parsed.chapters.length;
      updateTask(taskId, {
        catalog: parsed,
        title: parsed.title || initialTask.title,
        author: parsed.author || initialTask.author,
        startChap,
        endChap,
      });
    }

    const totalTargets = Math.max(1, endChap - startChap + 1);
    updateTask(taskId, {
      status: 'running',
      error: undefined,
      progress: {
        phase: 'chapters',
        done: 0,
        total: totalTargets,
        failed: 0,
        currentTitle: '准备抓取章节...',
        speedCharsPerSec: 0,
      },
    });

    const book = await scrapeBook(catalog, {
      url: catalog.url,
      ruleId: initialTask.ruleId === 'auto' ? catalog.ruleId : initialTask.ruleId,
      contentMode:
        initialTask.contentMode === 'auto' ? catalog.kind || 'auto' : initialTask.contentMode,
      encoding: initialTask.encoding,
      getConcurrency: () => getScrapeSettings().concurrency,
      getDelayMs: () => getScrapeSettings().delayMs,
      startIndex: Math.max(0, startChap - 1),
      endIndex: Math.min(catalog.chapters.length - 1, endChap - 1),
      fetchCover: initialTask.fetchCover,
      applyPurify: initialTask.applyPurify,
      onLog: (entry) => appendTaskLog(taskId, entry),
      onProgress: (p) => {
        lastFailedChapters = p.failed;
        const nextStatus: QueueTaskStatus =
          p.phase === 'paused' ? 'paused' : p.phase === 'cancelled' ? 'cancelled' : 'running';
        updateTask(taskId, { status: nextStatus, progress: p });
      },
      signal: ctrl.signal,
      isPaused: () => Boolean(pausedFlags.get(taskId)),
    });

    if (ctrl.signal.aborted) {
      updateTask(taskId, { status: 'cancelled' });
      return;
    }

    let readyBook: BookRecord;
    if (book.kind === 'comic') {
      readyBook = { ...book, annotations: [] };
    } else {
      updateTask(taskId, {
        status: 'packing',
        progress: {
          phase: 'packing',
          done: book.chapters.length,
          total: book.chapters.length,
          failed: 0,
          currentTitle: '正在打包 EPUB 3...',
          speedCharsPerSec: 0,
        },
      });
      const epubBlob = await generateEpub(book);
      readyBook = { ...book, epubBlob, annotations: [] };
    }

    if (completedHandler) {
      await completedHandler(readyBook);
    }

    updateTask(taskId, {
      status: 'done',
      resultBook: readyBook,
      title: readyBook.title,
      author: readyBook.author,
      progress: {
        phase: 'done',
        done: readyBook.chapters.length,
        total: readyBook.chapters.length,
        failed: lastFailedChapters,
        currentTitle:
          readyBook.kind === 'comic'
            ? `抓图完成（${readyBook.totalImages || 0} 页），已加入书架`
            : `打包完成（${readyBook.chapters.length} 章 · ${readyBook.totalWords.toLocaleString()} 字），已加入书架`,
        speedCharsPerSec: 0,
      },
    });
    recordDownloadHistory({
      bookId: readyBook.id,
      title: readyBook.title,
      author: readyBook.author,
      kind: readyBook.kind || 'novel',
      sourceUrl: initialTask.sourceUrl,
      ruleId: resolvedRuleId,
      ruleName: resolvedRuleName,
      startChap,
      endChap,
      chapterCount: readyBook.chapters.length,
      totalWords: readyBook.totalWords,
      totalImages: readyBook.totalImages,
      failedChapters: lastFailedChapters,
      status: 'done',
      startedAt,
      finishedAt: Date.now(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const current = tasks.find((t) => t.id === taskId);
    const finalKind =
      current?.catalog?.kind === 'comic' || initialTask.contentMode === 'comic' ? 'comic' : 'novel';
    if (ctrl.signal.aborted || msg.includes('取消')) {
      updateTask(taskId, {
        status: 'cancelled',
        progress: {
          ...(current?.progress ?? initialTask.progress),
          phase: 'cancelled',
          currentTitle: '已取消',
        },
      });
      recordDownloadHistory({
        title: current?.title || initialTask.title,
        author: current?.author || initialTask.author,
        kind: finalKind,
        sourceUrl: initialTask.sourceUrl,
        ruleId: resolvedRuleId,
        ruleName: resolvedRuleName,
        startChap: current?.startChap ?? initialTask.startChap,
        endChap: current?.endChap ?? initialTask.endChap,
        chapterCount: current?.progress.done ?? 0,
        totalWords: 0,
        failedChapters: lastFailedChapters,
        status: 'cancelled',
        error: '已手动取消',
        startedAt,
        finishedAt: Date.now(),
      });
    } else {
      appendTaskLog(taskId, { time: nowTime(), level: 'error', message: msg });
      updateTask(taskId, {
        status: 'error',
        error: msg,
        progress: {
          ...(current?.progress ?? initialTask.progress),
          phase: 'error',
          currentTitle: msg,
        },
      });
      recordDownloadHistory({
        title: current?.title || initialTask.title,
        author: current?.author || initialTask.author,
        kind: finalKind,
        sourceUrl: initialTask.sourceUrl,
        ruleId: resolvedRuleId,
        ruleName: resolvedRuleName,
        startChap: current?.startChap ?? initialTask.startChap,
        endChap: current?.endChap ?? initialTask.endChap,
        chapterCount: current?.progress.done ?? 0,
        totalWords: 0,
        failedChapters: lastFailedChapters,
        status: 'error',
        error: msg,
        startedAt,
        finishedAt: Date.now(),
      });
    }
  } finally {
    controllers.delete(taskId);
    pausedFlags.delete(taskId);
    pumpQueue();
  }
}

function insertTaskInOrder(task: DownloadTask): void {
  // 保持「活跃与排队任务按 FIFO 顺序在上方，已完成/失败任务在下方」
  const activeOrQueued = tasks.filter((t) => isQueueTaskActiveStatus(t.status));
  const finished = tasks.filter((t) => !isQueueTaskActiveStatus(t.status));
  tasks = [...activeOrQueued, task, ...finished];
  emit();
  pumpQueue();
}

export function enqueueBookTask(input: {
  catalog: CatalogResult;
  startChap: number;
  endChap: number;
  encoding?: EncodingOption;
  contentMode?: ContentMode;
  concurrency?: number;
  delayMs?: number;
  fetchCover?: boolean;
  applyPurify?: boolean;
  autoSortByNumber?: boolean;
  ruleId?: string;
}): DownloadTask {
  const settings = getScrapeSettings();
  const safeStart = Math.max(1, input.startChap);
  const safeEnd = Math.max(safeStart, input.endChap);
  const task: DownloadTask = {
    id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.catalog.title,
    author: input.catalog.author,
    sourceUrl: input.catalog.url,
    catalog: input.catalog,
    startChap: safeStart,
    endChap: safeEnd,
    encoding: input.encoding ?? settings.encoding,
    contentMode: input.contentMode ?? settings.contentMode,
    fetchCover: input.fetchCover ?? settings.fetchCover,
    applyPurify: input.applyPurify ?? settings.applyPurify,
    autoSortByNumber: input.autoSortByNumber ?? settings.autoSortByNumber,
    ruleId: input.ruleId ?? 'auto',
    status: 'queued',
    progress: {
      phase: 'idle',
      done: 0,
      total: Math.max(1, safeEnd - safeStart + 1),
      failed: 0,
      currentTitle: '排队等待中...',
      speedCharsPerSec: 0,
    },
    logs: [],
    createdAt: Date.now(),
  };
  insertTaskInOrder(task);
  return task;
}

export function enqueueUrlTask(input: {
  url: string;
  title?: string;
  author?: string;
  ruleId?: string;
  contentMode?: ContentMode;
  encoding?: EncodingOption;
}): DownloadTask {
  const settings = getScrapeSettings();
  const trimmedUrl = input.url.trim();
  const task: DownloadTask = {
    id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title?.trim() || trimmedUrl,
    author: input.author,
    sourceUrl: trimmedUrl,
    catalog: null,
    startChap: 1,
    endChap: 1,
    encoding: input.encoding ?? settings.encoding,
    contentMode: input.contentMode ?? settings.contentMode,
    fetchCover: settings.fetchCover,
    applyPurify: settings.applyPurify,
    autoSortByNumber: settings.autoSortByNumber,
    ruleId: input.ruleId ?? 'auto',
    status: 'queued',
    progress: {
      phase: 'idle',
      done: 0,
      total: 0,
      failed: 0,
      currentTitle: '排队等待解析目录...',
      speedCharsPerSec: 0,
    },
    logs: [],
    createdAt: Date.now(),
  };
  insertTaskInOrder(task);
  return task;
}

export function moveQueueTask(id: string, direction: 'up' | 'down' | 'top'): void {
  const target = tasks.find((t) => t.id === id);
  if (!target || target.status !== 'queued') return;

  const queuedIds = tasks.filter((t) => t.status === 'queued').map((t) => t.id);
  const idx = queuedIds.indexOf(id);
  if (idx < 0) return;

  if (direction === 'top' && idx > 0) {
    queuedIds.splice(idx, 1);
    queuedIds.unshift(id);
  } else if (direction === 'up' && idx > 0) {
    [queuedIds[idx - 1], queuedIds[idx]] = [queuedIds[idx], queuedIds[idx - 1]];
  } else if (direction === 'down' && idx < queuedIds.length - 1) {
    [queuedIds[idx], queuedIds[idx + 1]] = [queuedIds[idx + 1], queuedIds[idx]];
  } else {
    return;
  }

  const queuedMap = new Map(tasks.filter((t) => t.status === 'queued').map((t) => [t.id, t]));
  let qCursor = 0;
  tasks = tasks.map((t) => {
    if (t.status !== 'queued') return t;
    const nextId = queuedIds[qCursor++];
    return queuedMap.get(nextId) || t;
  });
  emit();
}

export function retryQueueTask(id: string): void {
  const target = tasks.find((t) => t.id === id);
  if (!target || (target.status !== 'error' && target.status !== 'cancelled')) return;
  const reset: DownloadTask = {
    ...target,
    status: 'queued',
    error: undefined,
    progress: {
      phase: 'idle',
      done: 0,
      total: target.catalog ? Math.max(1, target.endChap - target.startChap + 1) : 0,
      failed: 0,
      currentTitle: '等待重试...',
      speedCharsPerSec: 0,
    },
  };
  tasks = tasks.filter((t) => t.id !== id);
  insertTaskInOrder(reset);
}

export function togglePauseQueueTask(id: string): void {
  const current = Boolean(pausedFlags.get(id));
  pausedFlags.set(id, !current);
  const task = tasks.find((t) => t.id === id);
  if (task && (task.status === 'running' || task.status === 'paused')) {
    updateTask(id, { status: !current ? 'paused' : 'running' });
  }
}

export function cancelQueueTask(id: string): void {
  const ctrl = controllers.get(id);
  if (ctrl) {
    ctrl.abort();
  } else {
    const task = tasks.find((t) => t.id === id);
    if (task && task.status === 'queued') {
      updateTask(id, {
        status: 'cancelled',
        progress: { ...task.progress, phase: 'cancelled', currentTitle: '已取消' },
      });
    }
    pumpQueue();
  }
}

export function removeQueueTask(id: string): void {
  const ctrl = controllers.get(id);
  if (ctrl) ctrl.abort();
  controllers.delete(id);
  pausedFlags.delete(id);
  tasks = tasks.filter((t) => t.id !== id);
  emit();
  pumpQueue();
}

export function clearFinishedQueueTasks(): void {
  tasks = tasks.filter((t) => isQueueTaskActiveStatus(t.status));
  emit();
}

export function getAutoStartedCountForTest(): number {
  return autoStartedCount;
}
