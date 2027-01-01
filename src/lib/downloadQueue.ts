import { fetchFullCatalog, scrapeBook, type ContentMode } from './scraper';
import { generateEpub } from './exporters';
import { getScrapeSettings, subscribeScrapeSettings } from './scrapeSettings';
import { recordDownloadHistory } from './downloadHistory';
import {
  clearOldScrapeCheckpoints,
  deleteScrapeCheckpoint,
  getScrapeCheckpoint,
  saveScrapeCheckpoint,
  toLightweightBookMeta,
} from './storage';
import { syncAndroidBackgroundTask } from './androidBridge';
import type {
  BookRecord,
  CatalogResult,
  ChapterContent,
  EncodingOption,
  ScrapeLogEntry,
  ScrapeProgress,
} from '../types';

const QUEUE_STORAGE_KEY = 'inkforge.downloadQueue.v1';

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
  /** 预分配的稳定书籍 ID，保证漫画/小说断点续传复用同一 bookId */
  bookId?: string;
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
  /** 断点续传：当前已持久化缓存的章节数 */
  cachedChaptersCount?: number;
  /** 是否是从上次中断恢复的待续传任务 */
  restoredFromCrash?: boolean;
}

interface PersistedQueueTask {
  id: string;
  bookId?: string;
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
  createdAt: number;
  cachedChaptersCount?: number;
}

let tasks: DownloadTask[] = [];
const controllers = new Map<string, AbortController>();
const pausedFlags = new Map<string, boolean>();
const listeners = new Set<() => void>();
let completedHandler: ((book: BookRecord) => Promise<void> | void) | null = null;
let autoStartedCount = 0;
let queueInitialized = false;
let lastNotifSyncAt = 0;

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function persistQueueToStorage(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    // 仅持久化未完成（活跃/排队/暂停）的任务，且限制目录体积防 localStorage 配额超限
    const toSave: PersistedQueueTask[] = tasks
      .filter((t) => isQueueTaskActiveStatus(t.status))
      .slice(0, 20)
      .map((t) => ({
        id: t.id,
        bookId: t.bookId,
        title: t.title,
        author: t.author,
        sourceUrl: t.sourceUrl,
        catalog: t.catalog && t.catalog.chapters.length <= 2500 ? t.catalog : null,
        startChap: t.startChap,
        endChap: t.endChap,
        encoding: t.encoding,
        contentMode: t.contentMode,
        fetchCover: t.fetchCover,
        applyPurify: t.applyPurify,
        autoSortByNumber: t.autoSortByNumber,
        ruleId: t.ruleId,
        status: t.status,
        progress: t.progress,
        createdAt: t.createdAt,
        cachedChaptersCount: t.cachedChaptersCount,
      }));
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(toSave));
  } catch {
    // 忽略配额异常
  }
}

function syncForegroundNotification(force = false): void {
  const now = Date.now();
  if (!force && now - lastNotifSyncAt < 800) return;
  lastNotifSyncAt = now;

  const summary = getQueueSummary();
  const hasRunning = tasks.some(
    (t) => t.status === 'catalog' || t.status === 'running' || t.status === 'packing'
  );
  if (!hasRunning) {
    syncAndroidBackgroundTask('download', false);
    return;
  }
  const active = tasks.find(
    (t) => t.status === 'running' || t.status === 'catalog' || t.status === 'packing'
  );
  const subtitle = active
    ? `${active.title} · ${active.progress.done}/${active.progress.total || '?'} 章${
        summary.queued > 0 ? `（另有 ${summary.queued} 本排队）` : ''
      }`
    : `后台下载 ${summary.running}/${summary.active} 本`;
  syncAndroidBackgroundTask(
    'download',
    true,
    '墨铸阅读 · 后台抓取中',
    subtitle,
    active?.progress.done || 0,
    active?.progress.total || 0
  );
}

function emit(persist = true): void {
  if (persist) persistQueueToStorage();
  syncForegroundNotification();
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // 忽略单个监听异常
    }
  }
}

export function initDownloadQueue(): void {
  if (queueInitialized) return;
  queueInitialized = true;
  void clearOldScrapeCheckpoints();

  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as PersistedQueueTask[];
    if (!Array.isArray(parsed) || parsed.length === 0) return;

    const restored: DownloadTask[] = parsed
      .filter((t) => t && t.id && t.sourceUrl)
      .map((t) => ({
        ...t,
        status: 'paused',
        restoredFromCrash: true,
        progress: {
          ...t.progress,
          phase: 'paused',
          currentTitle:
            t.cachedChaptersCount && t.cachedChaptersCount > 0
              ? `上次已缓存 ${t.cachedChaptersCount} 章，点击「继续」断点续传`
              : '上次中断，点击「继续」恢复下载',
        },
        logs: [
          {
            time: nowTime(),
            level: 'info',
            message:
              t.cachedChaptersCount && t.cachedChaptersCount > 0
                ? `已恢复中断任务（含 ${t.cachedChaptersCount} 章本地断点缓存）`
                : '已从上次会话恢复排队任务，点击继续即可开抓',
          },
        ],
      }));

    if (restored.length > 0) {
      tasks = [...restored, ...tasks];
      emit(false);
    }
  } catch {
    // 忽略损坏的队列缓存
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
    (t) =>
      t.status === 'catalog' ||
      t.status === 'running' ||
      t.status === 'packing' ||
      (t.status === 'paused' && controllers.has(t.id))
  ).length;
}

export function getQueueSummary(): {
  active: number;
  running: number;
  queued: number;
  paused: number;
  done: number;
  avgPct: number;
  currentTitle: string;
} {
  const activeTasks = tasks.filter((t) => isQueueTaskActiveStatus(t.status));
  const runningTasks = activeTasks.filter(
    (t) => t.status === 'catalog' || t.status === 'running' || t.status === 'packing'
  );
  const pausedCount = activeTasks.filter((t) => t.status === 'paused').length;
  const queued = activeTasks.filter((t) => t.status === 'queued').length;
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
    paused: pausedCount,
    done,
    avgPct,
    currentTitle: primary?.title || '',
  };
}

function updateTask(id: string, patch: Partial<DownloadTask>, persist = true): void {
  tasks = tasks.map((t) => (t.id === id ? { ...t, ...patch } : t));
  emit(persist);
}

function appendTaskLog(id: string, entry: ScrapeLogEntry): void {
  tasks = tasks.map((t) =>
    t.id === id ? { ...t, logs: [...t.logs.slice(-79), entry] } : t
  );
  emit(false);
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
        restoredFromCrash: false,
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
      startChap = initialTask.startChap > 1 ? Math.min(initialTask.startChap, parsed.chapters.length) : 1;
      endChap =
        initialTask.endChap > 1
          ? Math.min(initialTask.endChap, parsed.chapters.length)
          : parsed.chapters.length;
      updateTask(taskId, {
        catalog: parsed,
        title: parsed.title || initialTask.title,
        author: parsed.author || initialTask.author,
        startChap,
        endChap,
      });
    }

    const totalTargets = Math.max(1, endChap - startChap + 1);
    // 先同步置为 running，避免在异步读取断点前并发入队重复拉起超额任务
    updateTask(taskId, {
      status: 'running',
      error: undefined,
      restoredFromCrash: false,
      progress: {
        phase: 'chapters',
        done: initialTask.cachedChaptersCount || 0,
        total: totalTargets,
        failed: 0,
        currentTitle: '准备抓取章节...',
        speedCharsPerSec: 0,
      },
    });

    // 加载该任务的断点缓存（若有），并复用稳定 bookId 防止漫画图片成为孤儿数据
    let taskBookId = initialTask.bookId;
    const resumeMap = new Map<number, ChapterContent>();
    try {
      const checkpoint = await getScrapeCheckpoint(taskId);
      if (
        checkpoint &&
        checkpoint.sourceUrl === initialTask.sourceUrl &&
        checkpoint.startChap === startChap &&
        checkpoint.endChap === endChap &&
        Array.isArray(checkpoint.chapters)
      ) {
        if (!taskBookId && checkpoint.bookId) {
          taskBookId = checkpoint.bookId;
        }
        for (const item of checkpoint.chapters) {
          resumeMap.set(item.offset, item.chapter);
        }
      }
    } catch {
      // 忽略断点读取失败
    }

    if (ctrl.signal.aborted) {
      updateTask(taskId, { status: 'cancelled' });
      return;
    }

    if (resumeMap.size > 0) {
      updateTask(taskId, {
        cachedChaptersCount: resumeMap.size,
        progress: {
          phase: 'chapters',
          done: resumeMap.size,
          total: totalTargets,
          failed: 0,
          currentTitle: `断点续传中（已跳过 ${resumeMap.size} 章）...`,
          speedCharsPerSec: 0,
        },
      });
    }

    const isComicMode =
      initialTask.contentMode === 'comic' || catalog.kind === 'comic';
    if (!taskBookId) {
      taskBookId = `${isComicMode ? 'comic' : 'book'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }
    updateTask(taskId, { bookId: taskBookId }, true);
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
      existingBookId: taskBookId,
      resumeChapters: resumeMap.size > 0 ? resumeMap : undefined,
      onCheckpoint: (completed) => {
        updateTask(taskId, { cachedChaptersCount: completed.length }, true);
        void saveScrapeCheckpoint({
          id: taskId,
          bookId: taskBookId,
          sourceUrl: initialTask.sourceUrl,
          title: catalog?.title || initialTask.title,
          kind: isComicMode ? 'comic' : 'novel',
          startChap,
          endChap,
          chapters: completed,
          updatedAt: Date.now(),
        });
      },
      onLog: (entry) => appendTaskLog(taskId, entry),
      onProgress: (p) => {
        lastFailedChapters = p.failed;
        const nextStatus: QueueTaskStatus =
          p.phase === 'cancelled' || ctrl.signal.aborted
            ? 'cancelled'
            : p.phase === 'paused' || Boolean(pausedFlags.get(taskId))
              ? 'paused'
              : 'running';
        updateTask(taskId, { status: nextStatus, progress: p }, false);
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

    // 全部成功后清理该任务的断点缓存
    void deleteScrapeCheckpoint(taskId);

    // 仅在队列内存中保留轻量化元信息，释放整本正文与 EPUB Blob 避免内存泄漏
    updateTask(taskId, {
      status: 'done',
      catalog: null,
      resultBook: toLightweightBookMeta(readyBook),
      title: readyBook.title,
      author: readyBook.author,
      cachedChaptersCount: 0,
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
          currentTitle: '已取消（已缓存进度可点重试续传）',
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
    syncForegroundNotification(true);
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
  if (!target || (target.status !== 'error' && target.status !== 'cancelled' && target.status !== 'paused')) return;
  const oldCtrl = controllers.get(id);
  if (oldCtrl) {
    oldCtrl.abort();
    controllers.delete(id);
  }
  pausedFlags.delete(id);
  const reset: DownloadTask = {
    ...target,
    status: 'queued',
    error: undefined,
    restoredFromCrash: false,
    progress: {
      phase: 'idle',
      done: target.cachedChaptersCount || 0,
      total: target.catalog ? Math.max(1, target.endChap - target.startChap + 1) : 0,
      failed: 0,
      currentTitle: target.cachedChaptersCount ? '等待断点续传...' : '等待重试...',
      speedCharsPerSec: 0,
    },
  };
  tasks = tasks.filter((t) => t.id !== id);
  insertTaskInOrder(reset);
}

export function resumeAllPausedTasks(): number {
  let resumed = 0;
  for (const t of [...tasks]) {
    if (t.status === 'paused') {
      if (controllers.has(t.id)) {
        pausedFlags.set(t.id, false);
        updateTask(t.id, { status: 'running' });
      } else {
        retryQueueTask(t.id);
      }
      resumed++;
    }
  }
  return resumed;
}

export function togglePauseQueueTask(id: string): void {
  const task = tasks.find((t) => t.id === id);
  if (!task) return;
  // 若该任务是重启恢复的暂停任务（没有活跃 controller），点继续时直接重新入队断点续传
  if (task.status === 'paused' && !controllers.has(id)) {
    retryQueueTask(id);
    return;
  }
  const current = Boolean(pausedFlags.get(id));
  pausedFlags.set(id, !current);
  if (task.status === 'running' || task.status === 'paused') {
    updateTask(id, { status: !current ? 'paused' : 'running' });
    syncForegroundNotification(true);
  }
}

export function cancelQueueTask(id: string): void {
  const ctrl = controllers.get(id);
  if (ctrl) {
    ctrl.abort();
  } else {
    const task = tasks.find((t) => t.id === id);
    if (task && (task.status === 'queued' || task.status === 'paused')) {
      updateTask(id, {
        status: 'cancelled',
        progress: { ...task.progress, phase: 'cancelled', currentTitle: '已取消' },
      });
    }
    syncForegroundNotification(true);
    pumpQueue();
  }
}

export function removeQueueTask(id: string): void {
  const ctrl = controllers.get(id);
  if (ctrl) ctrl.abort();
  controllers.delete(id);
  pausedFlags.delete(id);
  void deleteScrapeCheckpoint(id);
  tasks = tasks.filter((t) => t.id !== id);
  emit();
  syncForegroundNotification(true);
  pumpQueue();
}

export function clearFinishedQueueTasks(): void {
  const removed = tasks.filter((t) => !isQueueTaskActiveStatus(t.status));
  for (const t of removed) {
    void deleteScrapeCheckpoint(t.id);
  }
  tasks = tasks.filter((t) => isQueueTaskActiveStatus(t.status));
  emit();
}

export function getAutoStartedCountForTest(): number {
  return autoStartedCount;
}
