import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Globe,
  ListPlus,
  Loader2,
  Pause,
  Play,
  Share2,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import { DEFAULT_RULES, getRuleCount, loadCustomRules, subscribeRulesChange } from '../lib/rules';
import { fetchFullCatalog, scrapeBook, type ContentMode } from '../lib/scraper';
import { sortChaptersByNumber } from '../lib/parser';
import { generateEpub } from '../lib/exporters';
import { saveExportedBook } from '../lib/clientExporter';
import { isAndroidEnvironment } from '../lib/fetcher';
import {
  cancelQueueTask,
  clearFinishedQueueTasks,
  enqueueBookTask,
  getQueueTasks,
  removeQueueTask,
  subscribeQueue,
  togglePauseQueueTask,
  type QueueTaskStatus,
} from '../lib/downloadQueue';
import type {
  BookRecord,
  CatalogResult,
  EncodingOption,
  ExportFormat,
  ScrapeLogEntry,
  ScrapeProgress,
} from '../types';

const SAMPLE_URL = 'https://www.sdbwx.net/wx_360/';

const EXPORT_CARDS: Array<{ fmt: ExportFormat; title: string; badge?: string; desc: string }> = [
  { fmt: 'epub', title: 'EPUB 3', badge: '推荐', desc: '标准带目录与精排封面' },
  { fmt: 'txt', title: 'TXT 文本', desc: '通用简洁、任意设备可开' },
  { fmt: 'md', title: 'Markdown', desc: '带 Frontmatter 与锚点' },
  { fmt: 'html', title: '离线 HTML', desc: '单文件自带目录与日夜' },
];

const COMIC_EXPORT_CARDS: Array<{ fmt: ExportFormat; title: string; badge?: string; desc: string }> = [
  { fmt: 'cbz', title: 'CBZ 漫画包', badge: '推荐', desc: '无损原图、通用漫画阅读器' },
  { fmt: 'epub', title: '图文 EPUB 3', desc: '带封面与目录的标准电子书' },
  { fmt: 'html', title: '离线 HTML 画廊', desc: '单文件条漫、浏览器即开' },
];

export interface PendingScrapeRequest {
  url: string;
  ruleId?: string;
  contentMode?: ContentMode;
  nonce: number;
}

interface ScraperViewProps {
  pendingScrape?: PendingScrapeRequest | null;
  onBookReady: (book: BookRecord, openImmediately: boolean) => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export function ScraperView({ pendingScrape, onBookReady, onNotify }: ScraperViewProps) {
  const [url, setUrl] = useState(SAMPLE_URL);
  const [ruleId, setRuleId] = useState('auto');
  const [contentMode, setContentMode] = useState<ContentMode>('auto');
  const [encoding, setEncoding] = useState<EncodingOption>('auto');
  const [concurrency, setConcurrency] = useState(3);
  const [delayMs, setDelayMs] = useState(150);
  const [fetchCover, setFetchCover] = useState(true);
  const [applyPurify, setApplyPurify] = useState(() => {
    try {
      const saved = localStorage.getItem('inkforge_apply_purify');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [autoSortByNumber, setAutoSortByNumber] = useState(() => {
    try {
      const saved = localStorage.getItem('inkforge_auto_sort_chapters');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

  const [startChap, setStartChap] = useState(1);
  const [endChap, setEndChap] = useState(1);

  const [catalog, setCatalog] = useState<CatalogResult | null>(null);
  const [parsingCatalog, setParsingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [progress, setProgress] = useState<ScrapeProgress>({
    phase: 'idle',
    done: 0,
    total: 0,
    failed: 0,
    currentTitle: '',
    speedCharsPerSec: 0,
  });
  const [logs, setLogs] = useState<ScrapeLogEntry[]>([]);
  const [finishedBook, setFinishedBook] = useState<BookRecord | null>(null);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [queueVersion, setQueueVersion] = useState(0);

  useEffect(() => subscribeQueue(() => setQueueVersion((v) => v + 1)), []);
  const queueTasks = useMemo(() => getQueueTasks(), [queueVersion]);

  const abortRef = useRef<AbortController | null>(null);
  const pausedRef = useRef(false);
  const lastPendingNonceRef = useRef<number>(0);
  const [paused, setPaused] = useState(false);

  const [rulesVersion, setRulesVersion] = useState(0);
  useEffect(() => subscribeRulesChange(() => setRulesVersion((v) => v + 1)), []);

  const ruleStats = useMemo(() => getRuleCount(), [rulesVersion]);
  const dropdownRules = useMemo(() => {
    const custom = loadCustomRules().slice(0, 40);
    const seen = new Set(DEFAULT_RULES.map((r) => r.id));
    const list = [...DEFAULT_RULES];
    for (const r of custom) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        list.push(r);
      }
    }
    return list;
  }, [rulesVersion]);
  const isAndroid = isAndroidEnvironment();

  const selectedRuleLabel =
    ruleId === 'auto'
      ? `自动匹配(${ruleStats.total})`
      : dropdownRules.find((r) => r.id === ruleId)?.name || '自动匹配';
  const encodingLabel =
    encoding === 'auto' ? '自动编码' : encoding.toUpperCase();
  const errorLogCount = logs.filter((l) => l.level === 'error').length;

  const appendLog = (entry: ScrapeLogEntry) => {
    setLogs((prev) => [...prev.slice(-149), entry]);
  };

  const handleParseCatalog = async (override?: {
    url?: string;
    ruleId?: string;
    contentMode?: ContentMode;
  }) => {
    const targetUrl = (override?.url ?? url).trim();
    const targetRuleId = override?.ruleId ?? ruleId;
    const targetContentMode = override?.contentMode ?? contentMode;
    if (!targetUrl) {
      onNotify('请先输入小说目录页网址', 'error');
      return;
    }
    setCatalogError(null);
    setParsingCatalog(true);
    setCatalog(null);
    setFinishedBook(null);
    setLogs([]);
    setProgress({
      phase: 'catalog',
      done: 0,
      total: 0,
      failed: 0,
      currentTitle: '正在解析目录...',
      speedCharsPerSec: 0,
    });

    try {
      const parsed = await fetchFullCatalog(targetUrl, {
        ruleId: targetRuleId,
        contentMode: targetContentMode,
        encoding,
        autoSortByNumber,
        onLog: appendLog,
      });
      setCatalog(parsed);
      setStartChap(1);
      setEndChap(Math.max(1, parsed.chapters.length));
      setProgress({
        phase: 'idle',
        done: 0,
        total: parsed.chapters.length,
        failed: 0,
        currentTitle: '',
        speedCharsPerSec: 0,
      });
      if (parsed.chapters.length === 0) {
        setCatalogError(
          '已抓回网页 HTML，但未识别到章节目录链接，可在「书源规则」中调整选择器或切换其他规则。'
        );
      } else {
        onNotify(`解析成功：《${parsed.title}》，共 ${parsed.chapters.length} 章`, 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCatalogError(msg);
      appendLog({
        time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        level: 'error',
        message: msg,
      });
      setShowLogs(true);
      setProgress({
        phase: 'error',
        done: 0,
        total: 0,
        failed: 0,
        currentTitle: '',
        speedCharsPerSec: 0,
      });
      onNotify('目录解析失败，请查看错误提示', 'error');
    } finally {
      setParsingCatalog(false);
    }
  };

  // 从「聚合搜书」一键跳转过来时自动填地址、选规则并触发解析目录
  useEffect(() => {
    if (!pendingScrape || pendingScrape.nonce === lastPendingNonceRef.current) return;
    lastPendingNonceRef.current = pendingScrape.nonce;
    const nextRule = pendingScrape.ruleId || 'auto';
    const nextMode: ContentMode = pendingScrape.contentMode || 'auto';
    setUrl(pendingScrape.url);
    setRuleId(nextRule);
    setContentMode(nextMode);
    void handleParseCatalog({
      url: pendingScrape.url,
      ruleId: nextRule,
      contentMode: nextMode,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingScrape]);

  const handleStartScrape = async () => {
    if (!catalog || catalog.chapters.length === 0) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    pausedRef.current = false;
    setPaused(false);
    setFinishedBook(null);

    try {
      const book = await scrapeBook(catalog, {
        url: catalog.url,
        ruleId: ruleId === 'auto' ? catalog.ruleId : ruleId,
        contentMode: contentMode === 'auto' ? catalog.kind || 'auto' : contentMode,
        encoding,
        concurrency,
        delayMs,
        startIndex: Math.max(0, startChap - 1),
        endIndex: Math.min(catalog.chapters.length - 1, endChap - 1),
        fetchCover,
        applyPurify,
        onLog: appendLog,
        onProgress: setProgress,
        signal: ctrl.signal,
        isPaused: () => pausedRef.current,
      });

      let readyBook: BookRecord = book;
      if (book.kind !== 'comic') {
        setProgress({
          phase: 'packing',
          done: book.chapters.length,
          total: book.chapters.length,
          failed: 0,
          currentTitle: '正在打包 EPUB 3 电子书...',
          speedCharsPerSec: 0,
        });
        const epubBlob = await generateEpub(book);
        readyBook = { ...book, epubBlob };
      }
      setFinishedBook(readyBook);
      await onBookReady(readyBook, false);
      setProgress({
        phase: 'done',
        done: readyBook.chapters.length,
        total: readyBook.chapters.length,
        failed: 0,
        currentTitle:
          readyBook.kind === 'comic'
            ? `抓图完成（${readyBook.totalImages || 0} 页图片），已自动加入书架`
            : '打包完成，已自动加入书架',
        speedCharsPerSec: 0,
      });
      onNotify(
        readyBook.kind === 'comic'
          ? `漫画《${readyBook.title}》抓图完成（${readyBook.totalImages || 0} 页），已加入书架`
          : `《${readyBook.title}》抓取打包完成，已加入书架`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('取消')) {
        onNotify('已取消抓取任务', 'info');
      } else {
        onNotify(`抓取中断: ${msg}`, 'error');
      }
    } finally {
      abortRef.current = null;
    }
  };

  const handleTogglePause = () => {
    pausedRef.current = !pausedRef.current;
    setPaused(pausedRef.current);
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleExport = async (format: ExportFormat, preferShare = false) => {
    if (!finishedBook) return;
    setExporting(format);
    try {
      const res = await saveExportedBook(finishedBook, format, {
        preferShareOnAndroid: preferShare,
      });
      if (!res.cancelled) {
        onNotify(res.message, res.success ? 'success' : 'error');
      }
    } catch (err) {
      onNotify(`导出失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleEnqueueTask = () => {
    if (!catalog || catalog.chapters.length === 0) return;
    enqueueBookTask({
      catalog,
      startChap,
      endChap,
      encoding,
      concurrency,
      delayMs,
      fetchCover,
      applyPurify,
      ruleId,
    });
    onNotify(`已加入并行队列：《${catalog.title}》（${Math.max(1, endChap - startChap + 1)} 章），可继续解析下一本`, 'success');
    setCatalog(null);
    setUrl('');
  };

  const handleQueueExport = async (book: BookRecord, format: ExportFormat) => {
    try {
      const res = await saveExportedBook(book, format);
      if (!res.cancelled) {
        onNotify(res.message, res.success ? 'success' : 'error');
      }
    } catch (err) {
      onNotify(`导出失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const isRunning =
    progress.phase === 'chapters' ||
    progress.phase === 'cover' ||
    progress.phase === 'paused' ||
    progress.phase === 'packing';
  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  const STATUS_BADGE: Record<QueueTaskStatus, { label: string; cls: string }> = {
    queued: { label: '排队中', cls: 'bg-paper-soft text-ink-600' },
    running: { label: '抓取中', cls: 'bg-seal-soft text-seal' },
    paused: { label: '已暂停', cls: 'bg-amber-100 text-amber-700' },
    packing: { label: '打包中', cls: 'bg-brand-soft text-brand' },
    done: { label: '已完成', cls: 'bg-jade-soft text-jade' },
    error: { label: '失败', cls: 'bg-red-100 text-red-700' },
    cancelled: { label: '已取消', cls: 'bg-paper-soft text-ink-400' },
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 md:px-9 md:py-8">
      <div>
        <h1 className="font-serif text-2xl font-bold tracking-wide text-brand md:text-[28px]">
          抓书工坊
        </h1>
        <p className="mt-1 text-xs text-ink-500 md:text-sm">
          三步完成：输入目录网址 → 确认书目与章节范围 → 抓取打包 EPUB 3 / TXT / MD / HTML（支持多书并行队列）
        </p>
      </div>

      {/* 多书并行下载队列实时卡片 */}
      {queueTasks.length > 0 && (
        <section className="animate-fade-in mt-5 rounded-2xl border border-paper-line bg-paper-card p-4 shadow-soft md:p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListPlus className="h-4 w-4 text-seal" />
              <h2 className="font-serif text-sm font-bold text-brand md:text-base">
                多书并行下载队列（{queueTasks.length}）
              </h2>
              <span className="text-[11px] text-ink-400">最多同时抓取 2 本</span>
            </div>
            {queueTasks.some((t) => t.status === 'done' || t.status === 'error' || t.status === 'cancelled') && (
              <button
                type="button"
                onClick={clearFinishedQueueTasks}
                className="rounded-lg border border-paper-line px-2.5 py-1 text-[11px] text-ink-500 transition hover:bg-paper-soft hover:text-brand"
              >
                清空已完成
              </button>
            )}
          </div>

          <div className="mt-3 space-y-2.5">
            {queueTasks.map((task) => {
              const badge = STATUS_BADGE[task.status];
              const tPct =
                task.progress.total > 0
                  ? Math.min(100, Math.round((task.progress.done / task.progress.total) * 100))
                  : 0;
              const isActive = task.status === 'running' || task.status === 'paused';
              return (
                <div
                  key={task.id}
                  className="rounded-xl border border-paper-line/90 bg-paper/65 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="truncate font-serif text-sm font-bold text-brand">
                        {task.catalog.title}
                      </span>
                      <span className="hidden shrink-0 font-mono text-[11px] text-ink-400 sm:inline">
                        第 {task.startChap}-{task.endChap} 章
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {isActive && (
                        <button
                          type="button"
                          onClick={() => togglePauseQueueTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-paper-deep bg-paper-card px-2 py-1 text-[11px] text-brand hover:bg-paper-soft"
                        >
                          {task.status === 'paused' ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                          <span>{task.status === 'paused' ? '继续' : '暂停'}</span>
                        </button>
                      )}
                      {(isActive || task.status === 'queued') && (
                        <button
                          type="button"
                          onClick={() => cancelQueueTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-seal/30 bg-seal-soft px-2 py-1 text-[11px] text-seal"
                        >
                          <Square className="h-3 w-3" />
                          <span>取消</span>
                        </button>
                      )}
                      {task.status === 'done' && task.resultBook && (
                        <>
                          <button
                            type="button"
                            onClick={() => onBookReady(task.resultBook!, true)}
                            className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[11px] font-medium text-paper hover:bg-brand-hover"
                          >
                            <BookOpenCheck className="h-3 w-3" />
                            <span>打开阅读</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQueueExport(task.resultBook!, 'epub')}
                            className="inline-flex items-center gap-1 rounded-lg border border-paper-deep bg-paper-card px-2 py-1 text-[11px] text-brand hover:bg-paper-soft"
                          >
                            <Download className="h-3 w-3" />
                            <span>EPUB</span>
                          </button>
                        </>
                      )}
                      {task.status !== 'running' && task.status !== 'packing' && (
                        <button
                          type="button"
                          onClick={() => removeQueueTask(task.id)}
                          className="rounded-lg p-1 text-ink-400 hover:bg-seal-soft hover:text-seal"
                          title="移除任务"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-2.5">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-paper-soft">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          task.status === 'done'
                            ? 'bg-jade'
                            : task.status === 'error'
                              ? 'bg-red-500'
                              : 'bg-seal'
                        }`}
                        style={{ width: `${tPct}%` }}
                      />
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-ink-500">
                      {task.progress.done}/{task.progress.total} ({tPct}%)
                      {task.progress.speedCharsPerSec > 0 ? ` · ${task.progress.speedCharsPerSec}字/s` : ''}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-[11px] text-ink-400">
                    {task.error || task.progress.currentTitle}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 步骤 ①：网址与高级参数 */}
      <section className="mt-6 rounded-2xl border border-paper-line bg-paper-card p-5 shadow-soft md:p-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand font-mono text-xs font-semibold text-paper">
            1
          </span>
          <h2 className="font-serif text-base font-bold text-brand">输入小说目录页网址</h2>
        </div>

        <div className="mt-3.5 flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !parsingCatalog && !isRunning && handleParseCatalog()}
              placeholder="例如：https://www.sdbwx.net/wx_360/"
              className="w-full rounded-xl border border-paper-line bg-paper/75 py-2.5 pl-10 pr-3 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-brand/60 focus:bg-paper-card focus:ring-2 focus:ring-brand/10"
            />
          </div>
          <button
            type="button"
            disabled={parsingCatalog || isRunning}
            onClick={() => handleParseCatalog()}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-paper shadow-sm transition hover:bg-brand-hover disabled:opacity-60"
          >
            {parsingCatalog ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <BookOpenCheck className="h-4 w-4" />
            )}
            <span>{parsingCatalog ? '正在解析...' : '解析目录'}</span>
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-ink-500">
            <div className="inline-flex overflow-hidden rounded-lg border border-paper-line bg-paper-soft/70 p-0.5 text-[11px]">
              {(
                [
                  { id: 'auto', label: '自动识别' },
                  { id: 'novel', label: '小说文字' },
                  { id: 'comic', label: '漫画图片' },
                ] as Array<{ id: ContentMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setContentMode(m.id)}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    contentMode === m.id
                      ? 'bg-brand text-paper shadow-sm'
                      : 'text-ink-600 hover:text-brand'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setUrl(SAMPLE_URL)}
              className="rounded-lg border border-paper-line bg-paper-soft/75 px-2.5 py-1 font-mono text-[11px] text-ink-700 transition hover:border-seal/40 hover:text-seal"
            >
              sdbwx.net/wx_360
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-ink-600 transition hover:bg-paper-soft hover:text-brand"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>
              {selectedRuleLabel} · {encodingLabel} · {concurrency}线程 · {delayMs}ms
              {autoSortByNumber ? ' · 章号整理' : ''}
            </span>
            {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {showAdvanced && (
          <div className="animate-fade-in mt-4 border-t border-paper-line/80 pt-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="block text-xs font-medium text-ink-500">书源规则</label>
                <select
                  value={ruleId}
                  onChange={(e) => setRuleId(e.target.value)}
                  className="mt-1 w-full truncate rounded-xl border border-paper-line bg-paper/60 px-2.5 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                >
                  <option value="auto">自动匹配（{ruleStats.total} 条书源）</option>
                  {dropdownRules.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.kind === 'comic' ? `[漫画] ${r.name}` : r.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-500">网页编码</label>
                <select
                  value={encoding}
                  onChange={(e) => setEncoding(e.target.value as EncodingOption)}
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-2.5 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                >
                  <option value="auto">自动识别</option>
                  <option value="utf-8">UTF-8</option>
                  <option value="gb18030">GB18030 (兼容 GBK)</option>
                  <option value="gbk">GBK</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-500">并发线程 (1-8)</label>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-3 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-500">请求间隔 (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step={50}
                  value={delayMs}
                  onChange={(e) => setDelayMs(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-3 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                />
              </div>
            </div>
            <div className="mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-ink-600">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={fetchCover}
                  onChange={(e) => setFetchCover(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-paper-deep accent-[#c24531]"
                />
                <span>同时抓取并内嵌书籍封面图片</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={autoSortByNumber}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoSortByNumber(next);
                    try {
                      localStorage.setItem('inkforge_auto_sort_chapters', next ? '1' : '0');
                    } catch {
                      // 忽略存储异常
                    }
                  }}
                  className="h-3.5 w-3.5 rounded border-paper-deep accent-[#c24531]"
                />
                <span>按章节数字自动整理顺序</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={applyPurify}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setApplyPurify(next);
                    try {
                      localStorage.setItem('inkforge_apply_purify', next ? '1' : '0');
                    } catch {
                      // 忽略存储异常
                    }
                  }}
                  className="h-3.5 w-3.5 rounded border-paper-deep accent-[#c24531]"
                />
                <span>抓书时自动启用净化规则（去除广告、导航与乱码）</span>
              </label>
            </div>
          </div>
        )}
      </section>

      {/* 错误提示 */}
      {catalogError && (
        <div className="animate-fade-in mt-5 flex items-start gap-3 rounded-2xl border border-seal/30 bg-seal-soft/80 p-4 text-sm text-ink-800 shadow-card">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-seal" />
          <div>
            <div className="font-semibold text-seal">解析遇到问题</div>
            <p className="mt-1 leading-relaxed">{catalogError}</p>
          </div>
        </div>
      )}

      {/* 步骤 ②：书目确认与章节范围 */}
      {catalog && catalog.chapters.length > 0 && (
        <section className="animate-fade-in mt-5 rounded-2xl border border-paper-line bg-paper-card p-5 shadow-soft md:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand font-mono text-xs font-semibold text-paper">
                  2
                </span>
                <h2 className="truncate font-serif text-xl font-bold text-brand">{catalog.title}</h2>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-ink-600">作者：{catalog.author || '佚名'}</span>
                <span className="rounded-full bg-jade-soft px-2.5 py-0.5 font-medium text-jade">
                  {catalog.ruleName}
                </span>
                <span className="rounded-full bg-paper-soft px-2.5 py-0.5 font-mono text-ink-600">
                  {catalog.detectedEncoding.toUpperCase()}
                </span>
                {catalog.kind === 'comic' && (
                  <span className="rounded-full bg-seal-soft px-2.5 py-0.5 font-semibold text-seal">
                    漫画模式
                  </span>
                )}
                <span className="rounded-full bg-brand-soft px-2.5 py-0.5 font-medium text-brand">
                  共 {catalog.chapters.length} {catalog.kind === 'comic' ? '话' : '章'}
                </span>
              </div>
              {catalog.description && (
                <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-ink-600">
                  {catalog.description}
                </p>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {!isRunning ? (
                <>
                  <button
                    type="button"
                    onClick={handleEnqueueTask}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-brand/35 bg-brand-soft px-4 py-2.5 text-sm font-medium text-brand transition hover:bg-brand hover:text-paper"
                    title="加入后台并行队列，然后可以立即继续解析下一本书"
                  >
                    <ListPlus className="h-4 w-4" />
                    <span>加入并行队列</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleStartScrape}
                    className="inline-flex items-center gap-2 rounded-xl bg-seal px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-seal-hover"
                  >
                    <Play className="h-4 w-4" />
                    <span>开始抓取全书</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleTogglePause}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-paper-deep bg-paper-card px-4 py-2 text-sm text-brand hover:bg-paper-soft"
                  >
                    {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                    <span>{paused ? '继续' : '暂停'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-seal/30 bg-seal-soft px-4 py-2 text-sm text-seal hover:bg-seal/15"
                  >
                    <Square className="h-4 w-4" />
                    <span>取消</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* 快捷范围按钮 + 精确起止 */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-paper-line/80 pt-4 text-xs text-ink-600">
            <div className="flex flex-wrap items-center gap-2">
              <span>抓取范围：第</span>
              <input
                type="number"
                min={1}
                max={catalog.chapters.length}
                value={startChap}
                onChange={(e) =>
                  setStartChap(Math.max(1, Math.min(endChap, Number(e.target.value) || 1)))
                }
                className="w-16 rounded-lg border border-paper-line bg-paper/60 px-2 py-1 text-center font-mono text-ink-900"
              />
              <span>至</span>
              <input
                type="number"
                min={startChap}
                max={catalog.chapters.length}
                value={endChap}
                onChange={(e) =>
                  setEndChap(
                    Math.max(
                      startChap,
                      Math.min(catalog.chapters.length, Number(e.target.value) || catalog.chapters.length)
                    )
                  )
                }
                className="w-16 rounded-lg border border-paper-line bg-paper/60 px-2 py-1 text-center font-mono text-ink-900"
              />
              <span className="text-ink-400">（共 {Math.max(0, endChap - startChap + 1)} 章）</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (!catalog) return;
                  const res = sortChaptersByNumber(catalog.chapters);
                  if (res.sortedCount === 0) {
                    onNotify('未在章节标题中识别到数字章号', 'info');
                    return;
                  }
                  if (!res.changed) {
                    onNotify('章节顺序已按数字排好', 'info');
                    return;
                  }
                  setCatalog({ ...catalog, chapters: res.chapters });
                  onNotify(`已按章节数字整理（共 ${res.sortedCount} 章）`, 'success');
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper/60 px-2.5 py-1 text-ink-600 transition hover:border-brand/40 hover:text-brand"
                title="根据章节标题里的数字（支持中文数字和副序号）重新整理顺序"
              >
                <ArrowUpDown className="h-3 w-3" />
                <span>按章号整理</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setCatalog((prev) =>
                    prev
                      ? {
                          ...prev,
                          chapters: [...prev.chapters]
                            .reverse()
                            .map((c, idx) => ({ ...c, index: idx })),
                        }
                      : prev
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper/60 px-2.5 py-1 text-ink-600 transition hover:border-brand/40 hover:text-brand"
                title="翻转章节顺序（正序/倒序）"
              >
                <ArrowUpDown className="h-3 w-3" />
                <span>翻转顺序</span>
              </button>
              {[
                { label: '前 20 章试抓', end: Math.min(20, catalog.chapters.length) },
                { label: '前 100 章', end: Math.min(100, catalog.chapters.length) },
                { label: '全本', end: catalog.chapters.length },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setStartChap(1);
                    setEndChap(preset.end);
                  }}
                  className={`rounded-lg border px-2.5 py-1 transition ${
                    startChap === 1 && endChap === preset.end
                      ? 'border-brand/40 bg-brand-soft font-medium text-brand'
                      : 'border-paper-line bg-paper/60 text-ink-600 hover:border-paper-deep'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 max-h-44 overflow-auto rounded-xl border border-paper-line/80 bg-paper/55 p-3 scrollbar-thin">
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
              {catalog.chapters.slice(0, 30).map((ch) => (
                <div key={ch.url} className="truncate text-xs text-ink-600">
                  <span className="mr-1.5 font-mono text-ink-400">{ch.index + 1}.</span>
                  {ch.title}
                </div>
              ))}
              {catalog.chapters.length > 30 && (
                <>
                  <div className="text-xs italic text-ink-400">
                    …… 中间 {Math.max(0, catalog.chapters.length - 33)} 章省略预览
                  </div>
                  {catalog.chapters.slice(Math.max(30, catalog.chapters.length - 3)).map((ch) => (
                    <div key={`tail-${ch.url}`} className="truncate text-xs text-ink-600">
                      <span className="mr-1.5 font-mono text-ink-400">{ch.index + 1}.</span>
                      {ch.title}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 步骤 ③：抓取进度与多格式导出卡片 */}
      {(isRunning || progress.phase === 'done') && (
        <section className="animate-fade-in mt-5 rounded-2xl border border-paper-line bg-paper-card p-5 shadow-soft md:p-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-jade font-mono text-xs font-semibold text-white">
                3
              </span>
              {progress.phase === 'done' ? (
                <CheckCircle2 className="h-5 w-5 text-jade" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-seal" />
              )}
              <span className="text-sm font-semibold text-brand">
                {progress.currentTitle || (progress.phase === 'done' ? '打包完成' : '正在抓取...')}
              </span>
            </div>
            <span className="font-mono text-xs text-ink-500">
              {progress.done}/{progress.total} ({pct}%)
              {progress.speedCharsPerSec > 0 ? ` · ${progress.speedCharsPerSec} 字/秒` : ''}
            </span>
          </div>

          <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-paper-soft">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                progress.phase === 'done' ? 'bg-jade' : 'bg-seal'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>

          {finishedBook && (
            <div className="mt-5 border-t border-paper-line/80 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-serif text-lg font-bold text-brand">
                    《{finishedBook.title}》已就绪
                  </div>
                  <div className="mt-0.5 text-xs text-ink-500">
                    {finishedBook.kind === 'comic'
                      ? `${finishedBook.chapters.length} 话 · ${finishedBook.totalImages || 0} 页图片 · 已存入书架`
                      : `${finishedBook.chapters.length} 章 · ${finishedBook.totalWords.toLocaleString()} 字 · 已存入书架`}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onBookReady(finishedBook, true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-paper shadow-sm transition hover:bg-brand-hover"
                  >
                    <BookOpenCheck className="h-4 w-4" />
                    <span>立即打开阅读</span>
                  </button>
                  {isAndroid && (
                    <button
                      type="button"
                      onClick={() => handleExport('epub', true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-seal/30 bg-seal-soft px-3.5 py-2.5 text-xs font-medium text-seal"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      <span>系统分享 EPUB</span>
                    </button>
                  )}
                </div>
              </div>

              <div className={`mt-4 grid grid-cols-1 gap-3 ${finishedBook.kind === 'comic' ? 'sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'}`}>
                {(finishedBook.kind === 'comic' ? COMIC_EXPORT_CARDS : EXPORT_CARDS).map((item) => (
                  <button
                    key={item.fmt}
                    type="button"
                    disabled={exporting !== null}
                    onClick={() => handleExport(item.fmt, false)}
                    className="flex flex-col items-start rounded-xl border border-paper-line bg-paper/65 p-3.5 text-left transition hover:border-brand/40 hover:bg-paper-card hover:shadow-card disabled:opacity-50"
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="text-sm font-bold text-brand">{item.title}</span>
                      {item.badge ? (
                        <span className="rounded bg-seal-soft px-1.5 py-0.5 text-[10px] font-semibold text-seal">
                          {item.badge}
                        </span>
                      ) : (
                        <Download className="h-3.5 w-3.5 text-ink-400" />
                      )}
                    </div>
                    <span className="mt-1 text-[11px] leading-snug text-ink-500">
                      {exporting === item.fmt ? '正在导出...' : item.desc}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 可折叠抓取日志抽屉 */}
      {logs.length > 0 && (
        <div className="mt-5 overflow-hidden rounded-2xl border border-paper-line bg-paper-card shadow-card">
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium text-ink-700 transition hover:bg-paper-soft/50"
          >
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-ink-500" />
              <span>抓取运行日志</span>
              <span className="rounded-full bg-paper-soft px-2 py-0.5 font-mono text-[11px] text-ink-600">
                {logs.length} 条
              </span>
              {errorLogCount > 0 && (
                <span className="rounded-full bg-seal-soft px-2 py-0.5 font-mono text-[11px] font-medium text-seal">
                  {errorLogCount} 异常
                </span>
              )}
            </div>
            {showLogs ? <ChevronUp className="h-4 w-4 text-ink-400" /> : <ChevronDown className="h-4 w-4 text-ink-400" />}
          </button>
          {showLogs && (
            <div className="max-h-56 overflow-auto bg-[#171b22] p-4 font-mono text-xs leading-relaxed text-ink-100 scrollbar-thin">
              {logs.map((item, i) => (
                <div
                  key={i}
                  className={
                    item.level === 'error'
                      ? 'text-red-400'
                      : item.level === 'warn'
                        ? 'text-amber-300'
                        : item.level === 'success'
                          ? 'text-emerald-400'
                          : 'text-ink-300'
                  }
                >
                  <span className="mr-2 text-ink-500">[{item.time}]</span>
                  {item.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
