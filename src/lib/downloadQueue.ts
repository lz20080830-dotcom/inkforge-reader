import { scrapeBook } from './scraper';
import { generateEpub } from './exporters';
import type { BookRecord, CatalogResult, EncodingOption, ScrapeProgress } from '../types';

export type QueueTaskStatus = 'queued' | 'running' | 'paused' | 'packing' | 'done' | 'error' | 'cancelled';

export interface DownloadTask {
  id: string;
  catalog: CatalogResult;
  startChap: number;
  endChap: number;
  encoding: EncodingOption;
  concurrency: number;
  delayMs: number;
  fetchCover: boolean;
  applyPurify?: boolean;
  ruleId: string;
  status: QueueTaskStatus;
  progress: ScrapeProgress;
  error?: string;
  resultBook?: BookRecord;
  createdAt: number;
}

const MAX_CONCURRENT_BOOKS = 2;

let tasks: DownloadTask[] = [];
const controllers = new Map<string, AbortController>();
const pausedFlags = new Map<string, boolean>();
const listeners = new Set<() => void>();
let completedHandler: ((book: BookRecord) => Promise<void> | void) | null = null;

function emit(): void {
  const snapshot = tasks.slice();
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // 忽略单个监听异常
    }
  }
  void snapshot;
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

export function getActiveQueueCount(): number {
  return tasks.filter((t) => t.status === 'queued' || t.status === 'running' || t.status === 'paused' || t.status === 'packing').length;
}

function updateTask(id: string, patch: Partial<DownloadTask>): void {
  tasks = tasks.map((t) => (t.id === id ? { ...t, ...patch } : t));
  emit();
}

function pumpQueue(): void {
  const activeCount = tasks.filter(
    (t) => t.status === 'running' || t.status === 'paused' || t.status === 'packing'
  ).length;
  const availableSlots = MAX_CONCURRENT_BOOKS - activeCount;
  if (availableSlots <= 0) return;

  const waiting = tasks.filter((t) => t.status === 'queued').slice(0, availableSlots);
  for (const task of waiting) {
    void runTask(task);
  }
}

async function runTask(task: DownloadTask): Promise<void> {
  const ctrl = new AbortController();
  controllers.set(task.id, ctrl);
  pausedFlags.set(task.id, false);
  updateTask(task.id, {
    status: 'running',
    error: undefined,
    progress: {
      phase: 'chapters',
      done: 0,
      total: Math.max(1, task.endChap - task.startChap + 1),
      failed: 0,
      currentTitle: '准备抓取...',
      speedCharsPerSec: 0,
    },
  });

  try {
    const book = await scrapeBook(task.catalog, {
      url: task.catalog.url,
      ruleId: task.ruleId === 'auto' ? task.catalog.ruleId : task.ruleId,
      encoding: task.encoding,
      concurrency: task.concurrency,
      delayMs: task.delayMs,
      startIndex: Math.max(0, task.startChap - 1),
      endIndex: Math.min(task.catalog.chapters.length - 1, task.endChap - 1),
      fetchCover: task.fetchCover,
      applyPurify: task.applyPurify ?? true,
      onProgress: (p) => {
        const nextStatus: QueueTaskStatus =
          p.phase === 'paused' ? 'paused' : p.phase === 'cancelled' ? 'cancelled' : 'running';
        updateTask(task.id, { status: nextStatus, progress: p });
      },
      signal: ctrl.signal,
      isPaused: () => Boolean(pausedFlags.get(task.id)),
    });

    if (ctrl.signal.aborted) {
      updateTask(task.id, { status: 'cancelled' });
      return;
    }

    let readyBook: BookRecord;
    if (book.kind === 'comic') {
      readyBook = { ...book, annotations: [] };
    } else {
      updateTask(task.id, {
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

    updateTask(task.id, {
      status: 'done',
      resultBook: readyBook,
      progress: {
        phase: 'done',
        done: readyBook.chapters.length,
        total: readyBook.chapters.length,
        failed: 0,
        currentTitle:
          readyBook.kind === 'comic'
            ? `抓图完成（${readyBook.totalImages || 0} 页），已加入书架`
            : '打包完成，已加入书架',
        speedCharsPerSec: 0,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (ctrl.signal.aborted || msg.includes('取消')) {
      updateTask(task.id, {
        status: 'cancelled',
        progress: {
          ...task.progress,
          phase: 'cancelled',
          currentTitle: '已取消',
        },
      });
    } else {
      updateTask(task.id, {
        status: 'error',
        error: msg,
        progress: {
          ...task.progress,
          phase: 'error',
          currentTitle: msg,
        },
      });
    }
  } finally {
    controllers.delete(task.id);
    pausedFlags.delete(task.id);
    pumpQueue();
  }
}

export function enqueueBookTask(input: {
  catalog: CatalogResult;
  startChap: number;
  endChap: number;
  encoding: EncodingOption;
  concurrency: number;
  delayMs: number;
  fetchCover: boolean;
  applyPurify?: boolean;
  ruleId: string;
}): DownloadTask {
  const task: DownloadTask = {
    id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    catalog: input.catalog,
    startChap: input.startChap,
    endChap: input.endChap,
    encoding: input.encoding,
    concurrency: input.concurrency,
    delayMs: input.delayMs,
    fetchCover: input.fetchCover,
    applyPurify: input.applyPurify ?? true,
    ruleId: input.ruleId,
    status: 'queued',
    progress: {
      phase: 'idle',
      done: 0,
      total: Math.max(1, input.endChap - input.startChap + 1),
      failed: 0,
      currentTitle: '排队等待中...',
      speedCharsPerSec: 0,
    },
    createdAt: Date.now(),
  };
  tasks = [task, ...tasks];
  emit();
  pumpQueue();
  return task;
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
    updateTask(id, { status: 'cancelled' });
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
  tasks = tasks.filter((t) => t.status === 'queued' || t.status === 'running' || t.status === 'paused' || t.status === 'packing');
  emit();
}
