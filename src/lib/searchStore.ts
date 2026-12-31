import { getSearchableCount, searchBooksAcrossSources } from './search';
import { getScrapeSettings } from './scrapeSettings';
import { syncAndroidBackgroundTask } from './androidBridge';
import type { AggregatedSearchBook, SearchBookSourceHit, SourceKind } from '../types';

export type BackgroundSearchStatus = 'idle' | 'running' | 'paused' | 'done' | 'stopped';

export interface BackgroundSearchState {
  status: BackgroundSearchStatus;
  keyword: string;
  activeKeyword: string;
  filter: 'all' | SourceKind;
  done: number;
  total: number;
  batchDone: number;
  batchTotal: number;
  totalAvailable: number;
  hitSources: number;
  books: AggregatedSearchBook[];
  hits: SearchBookSourceHit[];
  nextOffset: number;
  hasMore: boolean;
  error?: string;
}

export const MANUAL_SEARCH_BATCH_SIZE = 24;

let state: BackgroundSearchState = {
  status: 'idle',
  keyword: '',
  activeKeyword: '',
  filter: 'all',
  done: 0,
  total: 0,
  batchDone: 0,
  batchTotal: 0,
  totalAvailable: 0,
  hitSources: 0,
  books: [],
  hits: [],
  nextOffset: 0,
  hasMore: false,
};

let abortCtrl: AbortController | null = null;
let paused = false;
let emitTimer: ReturnType<typeof setTimeout> | null = null;
let lastEmitAt = 0;
const listeners = new Set<(snapshot: BackgroundSearchState) => void>();

function flushEmit(): void {
  if (emitTimer) {
    clearTimeout(emitTimer);
    emitTimer = null;
  }
  lastEmitAt = Date.now();
  const snap = state;
  for (const cb of listeners) {
    try {
      cb(snap);
    } catch {
      // 忽略单个监听异常
    }
  }
}

function scheduleEmit(force = false): void {
  if (force) {
    flushEmit();
    return;
  }
  const elapsed = Date.now() - lastEmitAt;
  if (elapsed >= 120) {
    flushEmit();
    return;
  }
  if (!emitTimer) {
    emitTimer = setTimeout(flushEmit, Math.max(20, 120 - elapsed));
  }
}

function updateState(patch: Partial<BackgroundSearchState>, forceEmit = false): void {
  state = { ...state, ...patch };
  if (state.status === 'running') {
    syncAndroidBackgroundTask(
      'search',
      true,
      `墨铸阅读 · 正在搜书「${state.activeKeyword}」`,
      `已查 ${state.done}/${state.total || '?'} 源 · 找到 ${state.books.length} 本`,
      state.done,
      state.total
    );
  } else if (state.status === 'idle' || state.status === 'done' || state.status === 'stopped') {
    syncAndroidBackgroundTask('search', false);
  }
  scheduleEmit(forceEmit);
}

export function getSearchState(): BackgroundSearchState {
  return state;
}

export function subscribeSearch(listener: (snapshot: BackgroundSearchState) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setSearchDraftKeyword(keyword: string): void {
  updateState({ keyword }, true);
}

export function setSearchFilter(filter: 'all' | SourceKind): void {
  updateState({ filter }, true);
}

export async function runBackgroundSearch(
  rawKeyword?: string,
  options: { appendMore?: boolean; filter?: 'all' | SourceKind } = {}
): Promise<void> {
  const targetFilter = options.filter ?? state.filter;
  const trimmed = (rawKeyword ?? (options.appendMore ? state.activeKeyword : state.keyword)).trim();
  if (!trimmed) {
    throw new Error('请输入书名或作者关键词');
  }

  abortCtrl?.abort();
  const ctrl = new AbortController();
  abortCtrl = ctrl;
  paused = false;

  const settings = getScrapeSettings();
  const counts = getSearchableCount();
  const totalAvailable =
    targetFilter === 'all' ? counts.all : targetFilter === 'comic' ? counts.comic : counts.novel;

  const appendMore = Boolean(options.appendMore && state.activeKeyword === trimmed && state.filter === targetFilter);
  const startOffset = appendMore ? state.nextOffset : 0;
  const baseHits = appendMore ? state.hits : [];
  const baseHitSources = new Set(baseHits.map((h) => h.ruleId)).size;
  const remaining = Math.max(0, totalAvailable - startOffset);
  const batchSize = settings.searchAutoContinue ? Infinity : MANUAL_SEARCH_BATCH_SIZE;
  const plannedBatchTotal = settings.searchAutoContinue
    ? remaining
    : Math.min(MANUAL_SEARCH_BATCH_SIZE, remaining);

  updateState(
    {
      status: 'running',
      keyword: trimmed,
      activeKeyword: trimmed,
      filter: targetFilter,
      done: startOffset,
      total: totalAvailable,
      batchDone: 0,
      batchTotal: plannedBatchTotal,
      totalAvailable,
      hitSources: baseHitSources,
      books: appendMore ? state.books : [],
      hits: baseHits,
      nextOffset: startOffset,
      hasMore: remaining > 0,
      error: undefined,
    },
    true
  );

  try {
    const res = await searchBooksAcrossSources(trimmed, {
      filter: targetFilter,
      offset: startOffset,
      batchSize,
      getConcurrency: () => getScrapeSettings().searchConcurrency,
      getDelayMs: () => getScrapeSettings().searchDelayMs,
      timeoutMs: 8000,
      initialHits: baseHits,
      signal: ctrl.signal,
      isPaused: () => paused,
      onUpdate: (agg, allHits, done, total, hitSources, hitsChanged) => {
        if (ctrl.signal.aborted) return;
        const absDone = startOffset + done;
        updateState(
          {
            status: paused ? 'paused' : 'running',
            books: agg,
            hits: allHits,
            done: absDone,
            total: Math.max(totalAvailable, absDone),
            batchDone: done,
            batchTotal: total,
            hitSources,
            nextOffset: absDone,
            hasMore: absDone < totalAvailable,
          },
          hitsChanged
        );
      },
    });

    if (abortCtrl !== ctrl) return;
    if (ctrl.signal.aborted) {
      updateState(
        {
          status: 'stopped',
          nextOffset: res.nextOffset,
          done: res.nextOffset,
          totalAvailable: res.totalAvailable,
          hasMore: res.hasMore,
        },
        true
      );
      return;
    }

    updateState(
      {
        status: 'done',
        books: res.books,
        hits: res.hits,
        done: res.nextOffset,
        total: res.totalAvailable,
        totalAvailable: res.totalAvailable,
        nextOffset: res.nextOffset,
        hasMore: res.hasMore,
      },
      true
    );
  } catch (err) {
    if (abortCtrl !== ctrl) return;
    if (ctrl.signal.aborted) {
      updateState({ status: 'stopped' }, true);
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    updateState({ status: 'stopped', error: msg }, true);
  } finally {
    if (abortCtrl === ctrl) {
      abortCtrl = null;
      paused = false;
    }
  }
}

export function startBackgroundSearch(
  keyword: string,
  filter?: 'all' | SourceKind
): Promise<void> {
  return runBackgroundSearch(keyword, { appendMore: false, filter });
}

export function continueBackgroundSearch(): Promise<void> {
  return runBackgroundSearch(state.activeKeyword, { appendMore: true, filter: state.filter });
}

export function togglePauseBackgroundSearch(): boolean {
  if (state.status !== 'running' && state.status !== 'paused') return paused;
  paused = !paused;
  updateState({ status: paused ? 'paused' : 'running' }, true);
  return paused;
}

export function stopBackgroundSearch(): void {
  paused = false;
  if (abortCtrl) {
    abortCtrl.abort();
  } else if (state.status === 'running' || state.status === 'paused') {
    updateState({ status: 'stopped' }, true);
  }
}
