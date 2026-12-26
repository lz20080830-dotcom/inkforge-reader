import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  History,
  Loader2,
  Search,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { getSearchableCount, searchBooksAcrossSources } from '../lib/search';
import { subscribeRulesChange } from '../lib/rules';
import { BookCover } from './BookCover';
import type { AggregatedSearchBook, SearchBookSourceHit, SourceKind } from '../types';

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
const BATCH_SIZE = 24;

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
  const [keyword, setKeyword] = useState('');
  const [activeKeyword, setActiveKeyword] = useState('');
  const [filter, setFilter] = useState<'all' | SourceKind>('all');
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, hitSources: 0 });
  const [books, setBooks] = useState<AggregatedSearchBook[]>([]);
  const [allHits, setAllHits] = useState<SearchBookSourceHit[]>([]);
  const [nextOffset, setNextOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [rulesVersion, setRulesVersion] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const lastPendingNonceRef = useRef<number>(0);

  useEffect(() => subscribeRulesChange(() => setRulesVersion((v) => v + 1)), []);
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const counts = useMemo(() => getSearchableCount(), [rulesVersion]);

  useImperativeHandle(ref, () => ({
    handleBack() {
      if (searching) {
        abortRef.current?.abort();
        setSearching(false);
        return true;
      }
      if (expandedKeys.size > 0) {
        setExpandedKeys(new Set());
        return true;
      }
      return false;
    },
  }));

  const runSearch = async (rawKw: string, appendMore = false) => {
    const trimmed = rawKw.trim();
    if (!trimmed) {
      onNotify('请输入书名或作者关键词', 'info');
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const startOffset = appendMore ? nextOffset : 0;
    const baseHits = appendMore ? allHits : [];

    if (!appendMore) {
      setBooks([]);
      setAllHits([]);
      setExpandedKeys(new Set());
      setActiveKeyword(trimmed);
      const nextHist = [trimmed, ...history.filter((h) => h !== trimmed)].slice(0, 12);
      setHistory(nextHist);
      saveHistory(nextHist);
    }

    setSearching(true);
    setProgress({ done: 0, total: Math.min(BATCH_SIZE, Math.max(0, (filter === 'all' ? counts.all : filter === 'comic' ? counts.comic : counts.novel) - startOffset)), hitSources: new Set(baseHits.map((h) => h.ruleId)).size });

    try {
      const res = await searchBooksAcrossSources(trimmed, {
        filter,
        offset: startOffset,
        batchSize: BATCH_SIZE,
        concurrency: 6,
        timeoutMs: 8000,
        initialHits: baseHits,
        signal: ctrl.signal,
        onUpdate: (agg, hits, done, total, hitSources) => {
          if (ctrl.signal.aborted) return;
          setBooks(agg);
          setAllHits(hits);
          setProgress({ done, total, hitSources });
        },
      });
      if (!ctrl.signal.aborted) {
        setBooks(res.books);
        setAllHits(res.hits);
        setNextOffset(res.nextOffset);
        setHasMore(res.hasMore);
        if (res.books.length === 0) {
          onNotify(
            res.hasMore ? '当前批次未命中结果，可点击「继续搜索下一批书源」' : '未搜到相关书籍，可尝试缩短关键词或检查网络',
            'info'
          );
        }
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        onNotify(`搜索异常: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
      }
      setSearching(false);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setSearching(false);
    onNotify('已停止继续搜索，保留当前已命中的书源', 'info');
  };

  useEffect(() => {
    if (!pendingSearch || !pendingSearch.query.trim()) return;
    if (pendingSearch.nonce === lastPendingNonceRef.current) return;
    lastPendingNonceRef.current = pendingSearch.nonce;
    setKeyword(pendingSearch.query);
    void runSearch(pendingSearch.query, false);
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

  const totalForFilter = filter === 'all' ? counts.all : filter === 'comic' ? counts.comic : counts.novel;
  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-9 md:py-8">
      <div>
        <h1 className="font-serif text-2xl font-bold tracking-wide text-brand md:text-[28px]">
          聚合搜书
        </h1>
        <p className="mt-1 text-xs text-ink-500 md:text-sm">
          移植《阅读 (Legado)》多源并发搜索 · 当前可用{' '}
          <span className="font-mono font-semibold text-brand">{counts.all}</span> 个可搜书源
          （小说 {counts.novel} · 漫画 {counts.comic}）
        </p>
      </div>

      {/* 搜索栏卡片 */}
      <section className="mt-5 rounded-2xl border border-paper-line bg-paper-card p-4 shadow-soft md:p-5">
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !searching && runSearch(keyword, false)}
              placeholder="输入书名、漫画名或作者（如：诡秘之主、凡人修仙传）..."
              className="w-full rounded-xl border border-paper-line bg-paper/75 py-2.5 pl-10 pr-3 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-brand/60 focus:bg-paper-card focus:ring-2 focus:ring-brand/10"
            />
          </div>
          {!searching ? (
            <button
              type="button"
              onClick={() => runSearch(keyword, false)}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-paper shadow-sm transition hover:bg-brand-hover"
            >
              <Sparkles className="h-4 w-4" />
              <span>开始搜书</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-seal/30 bg-seal-soft px-5 py-2.5 text-sm font-medium text-seal transition hover:bg-seal/15"
            >
              <Square className="h-3.5 w-3.5" />
              <span>停止</span>
            </button>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="inline-flex overflow-hidden rounded-lg border border-paper-line bg-paper-soft/70 p-0.5 text-[11px]">
            {(
              [
                { id: 'all', label: `全部 (${counts.all})` },
                { id: 'novel', label: `小说 (${counts.novel})` },
                { id: 'comic', label: `漫画 (${counts.comic})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  filter === opt.id ? 'bg-brand text-paper shadow-sm' : 'text-ink-600 hover:text-brand'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <span className="text-[11px] text-ink-400">
            每批并发搜索 {BATCH_SIZE} 个源，支持继续搜更多源
          </span>
        </div>

        {history.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-paper-line/70 pt-3 text-[11px]">
            <History className="mr-0.5 h-3.5 w-3.5 text-ink-400" />
            {history.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => {
                  setKeyword(h);
                  void runSearch(h, false);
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
      {(searching || (activeKeyword && progress.total > 0)) && (
        <div className="mt-4 rounded-xl border border-paper-line bg-paper-card/90 px-4 py-3 text-xs shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-ink-700">
              {searching && <Loader2 className="h-3.5 w-3.5 animate-spin text-seal" />}
              <span>
                {searching ? '正在搜索' : '本批搜索完成'}{' '}
                <span className="font-mono font-semibold text-brand">
                  {progress.done} / {progress.total}
                </span>{' '}
                个书源 · 已聚合{' '}
                <span className="font-mono font-semibold text-seal">{books.length}</span> 本书（命中{' '}
                {progress.hitSources} 个源，共查 {Math.min(nextOffset || progress.done, totalForFilter)} / {totalForFilter}）
              </span>
            </div>
            {!searching && hasMore && (
              <button
                type="button"
                onClick={() => runSearch(activeKeyword, true)}
                className="rounded-lg border border-seal/35 bg-seal-soft px-3 py-1 font-medium text-seal transition hover:bg-seal hover:text-white"
              >
                继续搜索下一批书源
              </button>
            )}
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-paper-soft">
            <div
              className={`h-full rounded-full transition-all duration-200 ${searching ? 'bg-seal' : 'bg-jade'}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {/* 聚合结果列表 */}
      {books.length === 0 ? (
        !searching && (
          <div className="mt-6 rounded-2xl border border-dashed border-paper-deep bg-paper-card/60 px-6 py-14 text-center text-sm text-ink-500">
            <Search className="mx-auto mb-3 h-8 w-8 text-ink-300" />
            {activeKeyword ? (
              <p>未在当前批次搜到「{activeKeyword}」，可点击上方「继续搜索下一批书源」或换个关键词。</p>
            ) : (
              <p>输入书名或作者，系统将并发查询多个《阅读》书源并按书名聚合去重，一键跳「抓书工坊」抓取阅读。</p>
            )}
          </div>
        )
      ) : (
        <div className="mt-4 space-y-3">
          {books.map((book) => {
            const expanded = expandedKeys.has(book.key);
            const primary = book.sources[0];
            return (
              <article
                key={book.key}
                className="rounded-2xl border border-paper-line bg-paper-card p-4 shadow-card transition hover:border-brand/35"
              >
                <div className="flex gap-3.5 sm:gap-4">
                  <div className="w-16 shrink-0 sm:w-[74px]">
                    <BookCover
                      book={{ title: book.name, author: book.author, coverDataUrl: book.coverUrl }}
                      hideBrandMark
                      className="aspect-[5/7] w-full"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate font-serif text-base font-bold text-brand sm:text-lg">
                            {book.name}
                          </h3>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                              book.kind === 'comic'
                                ? 'bg-seal-soft text-seal'
                                : 'bg-brand-soft text-brand'
                            }`}
                          >
                            {book.kind === 'comic' ? '漫画' : '小说'}
                          </span>
                          <span className="rounded-full bg-jade-soft px-2 py-0.5 font-mono text-[10px] font-semibold text-jade">
                            {book.sources.length} 个书源
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-ink-500">
                          作者：{book.author || '佚名'}
                          {book.lastChapter ? ` · 最新：${book.lastChapter}` : ''}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {book.sources.length > 1 && (
                          <button
                            type="button"
                            onClick={() => toggleExpand(book.key)}
                            className="inline-flex items-center gap-1 rounded-xl border border-paper-deep bg-paper-card px-2.5 py-1.5 text-xs font-medium text-ink-700 transition hover:bg-paper-soft"
                          >
                            <span>{expanded ? '收起书源' : `全部书源 (${book.sources.length})`}</span>
                            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onPickSource(primary)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-seal px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-seal-hover"
                        >
                          <Compass className="h-3.5 w-3.5" />
                          <span>立即抓取</span>
                        </button>
                      </div>
                    </div>

                    {book.intro && (
                      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-ink-600">
                        {book.intro}
                      </p>
                    )}

                    <div className="mt-2 text-[11px] text-ink-400">
                      首选源：{primary.ruleName}
                      {book.sources.length > 1 && !expanded && (
                        <span className="ml-2">
                          另有 {book.sources.slice(1, 3).map((s) => s.ruleName).join('、')}
                          {book.sources.length > 3 ? ' 等' : ''}
                        </span>
                      )}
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
                        <button
                          type="button"
                          onClick={() => onPickSource(src)}
                          className="shrink-0 rounded-lg border border-brand/35 bg-brand-soft px-3 py-1 text-[11px] font-medium text-brand transition hover:bg-brand hover:text-paper"
                        >
                          抓取此源
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
});
