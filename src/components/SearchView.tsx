import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  History,
  ListPlus,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { getSearchableCount } from '../lib/search';
import { subscribeRulesChange } from '../lib/rules';
import {
  getScrapeSettings,
  resetScrapeSettings,
  subscribeScrapeSettings,
  updateScrapeSettings,
} from '../lib/scrapeSettings';
import {
  continueBackgroundSearch,
  getSearchState,
  MANUAL_SEARCH_BATCH_SIZE,
  setSearchDraftKeyword,
  setSearchFilter,
  startBackgroundSearch,
  stopBackgroundSearch,
  subscribeSearch,
  togglePauseBackgroundSearch,
} from '../lib/searchStore';
import { enqueueUrlTask } from '../lib/downloadQueue';
import { hasDownloadedUrlOrTitle, subscribeDownloadHistory } from '../lib/downloadHistory';
import { BookCover } from './BookCover';
import { ResetScrapeSettingsModal } from './ResetScrapeSettingsModal';
import type { SearchBookSourceHit } from '../types';

export interface SearchViewHandle {
  handleBack: () => boolean;
}

export interface PendingSearchRequest {
  query: string;
  nonce: number;
}

interface SearchViewProps {
  pendingSearch?: PendingSearchRequest | null;
  onPickSource: (hit: SearchBookSourceHit) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const HISTORY_KEY = 'inkforge.searchHistory.v1';

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

function saveHistory(items: string[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 12)));
  } catch {
    // 忽略存储异常
  }
}

export const SearchView = forwardRef<SearchViewHandle, SearchViewProps>(function SearchView(
  { pendingSearch, onPickSource, onNotify },
  ref
) {
  const [searchState, setSearchState] = useState(() => getSearchState());
  const [settings, setSettings] = useState(() => getScrapeSettings());
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [showSpeedSettings, setShowSpeedSettings] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [rulesVersion, setRulesVersion] = useState(0);
  const [historyVersion, setHistoryVersion] = useState(0);

  const lastPendingNonceRef = useRef<number>(0);

  // 注意：卸载组件时绝不中止 searchStore，确保切到书架/阅读器后仍继续后台搜书！
  useEffect(() => subscribeSearch(setSearchState), []);
  useEffect(() => subscribeScrapeSettings(setSettings), []);
  useEffect(() => subscribeRulesChange(() => setRulesVersion((v) => v + 1)), []);
  useEffect(() => subscribeDownloadHistory(() => setHistoryVersion((v) => v + 1)), []);

  const counts = useMemo(() => getSearchableCount(), [rulesVersion]);

  const isRunning = searchState.status === 'running';
  const isPaused = searchState.status === 'paused';
  const isActive = isRunning || isPaused;

  useImperativeHandle(ref, () => ({
    handleBack() {
      if (showResetConfirm) {
        setShowResetConfirm(false);
        return true;
      }
      if (expandedKeys.size > 0) {
        setExpandedKeys(new Set());
        return true;
      }
      return false;
    },
  }));

  const triggerSearch = (rawKw: string) => {
    const trimmed = rawKw.trim();
    if (!trimmed) {
      onNotify('请输入书名或作者关键词', 'info');
      return;
    }
    const nextHist = [trimmed, ...history.filter((h) => h !== trimmed)].slice(0, 12);
    setHistory(nextHist);
    saveHistory(nextHist);
    setExpandedKeys(new Set());
    void startBackgroundSearch(trimmed, searchState.filter).catch((err) => {
      onNotify(`搜索异常: ${err instanceof Error ? err.message : String(err)}`, 'error');
    });
  };

  const handleStop = () => {
    stopBackgroundSearch();
    onNotify('已停止后台搜书，保留当前已命中的书源', 'info');
  };

  const handleTogglePause = () => {
    const nextPaused = togglePauseBackgroundSearch();
    onNotify(nextPaused ? '已暂停后台搜书' : '已继续后台搜书', 'info');
  };

  const handleEnqueueHit = (hit: SearchBookSourceHit) => {
    enqueueUrlTask({
      url: hit.bookUrl,
      title: hit.name,
      author: hit.author,
      ruleId: hit.ruleId,
      contentMode: hit.kind === 'comic' ? 'comic' : 'novel',
    });
    onNotify(`已加入后台下载队列：《${hit.name}》（来源：${hit.ruleName}）`, 'success');
  };

  useEffect(() => {
    if (!pendingSearch || !pendingSearch.query.trim()) return;
    if (pendingSearch.nonce === lastPendingNonceRef.current) return;
    lastPendingNonceRef.current = pendingSearch.nonce;
    setSearchDraftKeyword(pendingSearch.query);
    triggerSearch(pendingSearch.query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSearch?.nonce]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const totalDisplay = searchState.total || (searchState.filter === 'all' ? counts.all : searchState.filter === 'comic' ? counts.comic : counts.novel);
  const pct = totalDisplay > 0 ? Math.min(100, Math.round((searchState.done / totalDisplay) * 100)) : 0;

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 md:px-9 md:py-7">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-xl font-bold tracking-wide text-brand md:text-[26px]">
            聚合搜书
          </h1>
          <p className="mt-0.5 text-xs text-ink-400">
            {counts.all} 个可搜书源 · 后台连续搜索
          </p>
        </div>
      </div>

      {/* 极简搜索卡片 */}
      <section className="mt-4 rounded-2xl border border-paper-line/90 bg-paper-card p-3.5 shadow-card sm:p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
            />
            <input
              type="text"
              value={searchState.keyword}
              onChange={(e) => setSearchDraftKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && triggerSearch(searchState.keyword)}
              placeholder="输入书名、漫画名或作者..."
              className="w-full rounded-xl border border-paper-line bg-paper/75 py-2.5 pl-10 pr-3 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-brand/60 focus:bg-paper-card focus:ring-2 focus:ring-brand/10"
            />
          </div>
          {!isActive ? (
            <button
              type="button"
              onClick={() => triggerSearch(searchState.keyword)}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-paper shadow-sm transition hover:bg-brand-hover"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>搜书</span>
            </button>
          ) : (
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={handleTogglePause}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-paper-deep bg-paper-card px-4 py-2.5 text-sm font-medium text-brand transition hover:bg-paper-soft sm:flex-none"
              >
                {isPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                <span>{isPaused ? '继续' : '暂停'}</span>
              </button>
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-seal/30 bg-seal-soft px-4 py-2.5 text-sm font-medium text-seal transition hover:bg-seal/15 sm:flex-none"
              >
                <Square className="h-3.5 w-3.5" />
                <span>停止</span>
              </button>
            </div>
          )}
        </div>

        <div className="mt-3 flex items-center justify-between gap-2 text-xs">
          <div className="inline-flex overflow-hidden rounded-xl border border-paper-line/80 bg-paper-soft/55 p-0.5 text-[11px]">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'novel', label: '小说' },
                { id: 'comic', label: '漫画' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSearchFilter(opt.id)}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  searchState.filter === opt.id
                    ? 'bg-paper-card text-brand shadow-sm ring-1 ring-paper-line/80'
                    : 'text-ink-500 hover:text-brand'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowSpeedSettings((v) => !v)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium text-ink-500 transition hover:bg-paper-soft hover:text-brand"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {settings.searchConcurrency}线程 · {settings.searchAutoContinue ? '连续' : '分批'}
            </span>
            {showSpeedSettings ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* 搜书速度与自动连续设置（实时生效 + 自动记忆） */}
        {showSpeedSettings && (
          <div className="animate-fade-in mt-3 border-t border-paper-line/80 pt-3.5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-[11px] font-medium text-ink-500">
                  搜书线程 (1-16，实时生效)
                </label>
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={settings.searchConcurrency}
                  onChange={(e) =>
                    updateScrapeSettings({
                      searchConcurrency: Math.max(1, Math.min(16, Number(e.target.value) || 1)),
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-3 py-1.5 text-sm text-ink-800 outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-ink-500">
                  请求间隔 (ms，实时生效)
                </label>
                <input
                  type="number"
                  min={0}
                  max={2000}
                  step={50}
                  value={settings.searchDelayMs}
                  onChange={(e) =>
                    updateScrapeSettings({
                      searchDelayMs: Math.max(0, Math.min(2000, Number(e.target.value) || 0)),
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-3 py-1.5 text-sm text-ink-800 outline-none focus:border-brand"
                />
              </div>
              <div className="col-span-2 flex items-end sm:col-span-1">
                <button
                  type="button"
                  onClick={() => setShowResetConfirm(true)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-paper-line bg-paper-soft/70 px-3 py-2 text-xs font-medium text-ink-700 transition hover:border-seal/40 hover:text-seal"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>还原初始设置</span>
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-600">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={settings.searchAutoContinue}
                  onChange={(e) => updateScrapeSettings({ searchAutoContinue: e.target.checked })}
                  className="h-3.5 w-3.5 rounded border-paper-deep accent-[#c24531]"
                />
                <span>自动连续搜索全部书源（关闭则每次仅搜 {MANUAL_SEARCH_BATCH_SIZE} 个源）</span>
              </label>
              <span className="text-[11px] text-ink-400">修改会自动记忆，切走页面继续后台搜书</span>
            </div>
          </div>
        )}

        {history.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-paper-line/70 pt-3 text-[11px]">
            <History className="mr-0.5 h-3.5 w-3.5 text-ink-400" />
            {history.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => {
                  setSearchDraftKeyword(h);
                  triggerSearch(h);
                }}
                className="rounded-full border border-paper-line bg-paper/75 px-2.5 py-0.5 text-ink-600 transition hover:border-brand/40 hover:text-brand"
              >
                {h}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setHistory([]);
                saveHistory([]);
              }}
              className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ink-400 transition hover:text-seal"
            >
              <Trash2 className="h-3 w-3" />
              <span>清空</span>
            </button>
          </div>
        )}
      </section>

      {/* 搜索进度条 */}
      {(isActive || (searchState.activeKeyword && totalDisplay > 0)) && (
        <div className="mt-4 rounded-xl border border-paper-line bg-paper-card/90 px-4 py-3 text-xs shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-ink-700">
              {isRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-seal" />}
              <span>
                {isRunning
                  ? settings.searchAutoContinue
                    ? '后台自动搜书中'
                    : '本批搜书中'
                  : isPaused
                    ? '已暂停搜书'
                    : searchState.status === 'done'
                      ? searchState.hasMore
                        ? '本批搜索完成'
                        : '全部书源搜索完成'
                      : '已停止搜书'}{' '}
                <span className="font-mono font-semibold text-brand">
                  {searchState.done} / {totalDisplay}
                </span>{' '}
                个书源 · 已聚合{' '}
                <span className="font-mono font-semibold text-seal">{searchState.books.length}</span> 本书
                （命中 {searchState.hitSources} 个源）
              </span>
            </div>
            {!isActive && searchState.hasMore && (
              <button
                type="button"
                onClick={() => void continueBackgroundSearch()}
                className="rounded-lg border border-seal/35 bg-seal-soft px-3 py-1 font-medium text-seal transition hover:bg-seal hover:text-white"
              >
                {settings.searchAutoContinue ? '继续搜完剩余书源' : '继续搜索下一批书源'}
              </button>
            )}
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-paper-soft">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                isRunning ? 'bg-seal' : isPaused ? 'bg-amber-500' : 'bg-jade'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {/* 聚合结果列表 */}
      {searchState.books.length === 0 ? (
        !isActive && (
          <div className="mt-6 rounded-2xl border border-dashed border-paper-deep bg-paper-card/60 px-6 py-14 text-center text-sm text-ink-500">
            <Search className="mx-auto mb-3 h-8 w-8 text-ink-300" />
            {searchState.activeKeyword ? (
              <p>
                {searchState.hasMore
                  ? `未在已查的 ${searchState.done} 个源中搜到「${searchState.activeKeyword}」，可点击上方继续搜索或换个关键词。`
                  : `已查完所有书源，未搜到「${searchState.activeKeyword}」，可尝试缩短关键词或检查网络。`}
              </p>
            ) : (
              <p>
                输入书名或作者，系统将自动在后台连续搜索全部《阅读》书源并实时聚合去重；切到书架看书也不会中断，还能直接一键加入后台下载队列。
              </p>
            )}
          </div>
        )
      ) : (
        <div className="mt-4 space-y-3">
          {searchState.books.map((book) => {
            const expanded = expandedKeys.has(book.key);
            const primary = book.sources[0];
            const isDownloaded =
              historyVersion >= 0 &&
              hasDownloadedUrlOrTitle(primary.bookUrl, book.name);
            return (
              <article
                key={book.key}
                className="rounded-2xl border border-paper-line/90 bg-paper-card p-3.5 shadow-card transition hover:border-brand/30 sm:p-4"
              >
                <div className="flex gap-3.5">
                  <div className="w-14 shrink-0 sm:w-16">
                    <BookCover
                      book={{ title: book.name, author: book.author, coverDataUrl: book.coverUrl }}
                      hideBrandMark
                      className="aspect-[5/7] w-full"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate font-serif text-[15px] font-bold text-brand sm:text-base">
                        {book.name}
                      </h3>
                      {book.kind === 'comic' && (
                        <span className="shrink-0 rounded bg-seal-soft px-1.5 py-0.5 text-[10px] font-semibold text-seal">
                          漫画
                        </span>
                      )}
                      {isDownloaded && (
                        <span className="shrink-0 rounded-full bg-jade-soft px-2 py-0.5 text-[10px] font-medium text-jade">
                          已下载
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate text-xs text-ink-500">
                      {book.author || '佚名'}
                      {book.lastChapter ? ` · ${book.lastChapter}` : ''}
                    </div>

                    {book.intro && (
                      <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-ink-500">
                        {book.intro}
                      </p>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-paper-line/60 pt-2.5">
                      {book.sources.length > 1 ? (
                        <button
                          type="button"
                          onClick={() => toggleExpand(book.key)}
                          className="inline-flex min-w-0 items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-medium text-ink-500 transition hover:bg-paper-soft hover:text-brand"
                        >
                          <span className="truncate">{primary.ruleName}</span>
                          <span className="shrink-0 font-mono text-seal">
                            · {book.sources.length} 源
                          </span>
                          {expanded ? (
                            <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                          )}
                        </button>
                      ) : (
                        <span className="truncate text-[11px] text-ink-400">
                          {primary.ruleName}
                        </span>
                      )}

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleEnqueueHit(primary)}
                          className="inline-flex items-center gap-1 rounded-xl border border-paper-line bg-paper-card px-2.5 py-1.5 text-xs font-medium text-ink-700 transition hover:border-brand/40 hover:text-brand"
                          title="不离开搜书页，直接加入后台下载队列"
                        >
                          <ListPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>排队</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onPickSource(primary)}
                          className="inline-flex items-center gap-1 rounded-xl bg-brand px-3 py-1.5 text-xs font-medium text-paper shadow-sm transition hover:bg-brand-hover"
                        >
                          <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>抓取</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {expanded && (
                  <div className="mt-3 divide-y divide-paper-line/70 rounded-xl border border-paper-line/80 bg-paper/55 px-3">
                    {book.sources.map((src, i) => (
                      <div
                        key={`${src.ruleId}-${src.bookUrl}-${i}`}
                        className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-semibold text-brand">{src.ruleName}</span>
                            {src.lastChapter && (
                              <span className="truncate text-[11px] text-ink-500">
                                {src.lastChapter}
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[10px] text-ink-400">
                            {src.bookUrl}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleEnqueueHit(src)}
                            className="rounded-lg border border-paper-deep bg-paper-card px-2.5 py-1 text-[11px] font-medium text-ink-700 transition hover:border-brand/40 hover:text-brand"
                          >
                            排队下载
                          </button>
                          <button
                            type="button"
                            onClick={() => onPickSource(src)}
                            className="rounded-lg border border-brand/35 bg-brand-soft px-2.5 py-1 text-[11px] font-medium text-brand transition hover:bg-brand hover:text-paper"
                          >
                            解析此源
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {showResetConfirm && (
        <ResetScrapeSettingsModal
          onCancel={() => setShowResetConfirm(false)}
          onConfirm={() => {
            resetScrapeSettings();
            setShowResetConfirm(false);
            onNotify('已还原为初始设置（抓书 3 线程/150ms、搜书 8 线程/自动连续搜全部源）', 'success');
          }}
        />
      )}
    </div>
  );
});
