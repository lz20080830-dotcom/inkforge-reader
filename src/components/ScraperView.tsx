import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BookOpenCheck,
  ChevronDown,
  ChevronUp,
  ChevronsUp,
  Download,
  Globe,
  History,
  ListPlus,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Share2,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import { DEFAULT_RULES, getRuleCount, loadCustomRules, subscribeRulesChange } from '../lib/rules';
import { fetchFullCatalog, type ContentMode } from '../lib/scraper';
import { sortChaptersByNumber } from '../lib/parser';
import { saveExportedBook } from '../lib/clientExporter';
import { isAndroidEnvironment } from '../lib/fetcher';
import {
  getScrapeSettings,
  resetScrapeSettings,
  subscribeScrapeSettings,
  updateScrapeSettings,
} from '../lib/scrapeSettings';
import { getScraperSession, patchScraperSession } from '../lib/scraperSession';
import {
  cancelQueueTask,
  clearFinishedQueueTasks,
  enqueueBookTask,
  enqueueUrlTask,
  getQueueTasks,
  moveQueueTask,
  removeQueueTask,
  resumeAllPausedTasks,
  retryQueueTask,
  subscribeQueue,
  togglePauseQueueTask,
  type QueueTaskStatus,
} from '../lib/downloadQueue';
import {
  clearDownloadHistory,
  getDownloadHistory,
  removeDownloadHistory,
  subscribeDownloadHistory,
  type DownloadHistoryRecord,
} from '../lib/downloadHistory';
import { ResetScrapeSettingsModal } from './ResetScrapeSettingsModal';
import type {
  BookRecord,
  CatalogResult,
  EncodingOption,
  ExportFormat,
  ScrapeLogEntry,
} from '../types';

const SAMPLE_URL = 'https://www.sdbwx.net/wx_360/';

export interface PendingScrapeRequest {
  url: string;
  ruleId?: string;
  contentMode?: ContentMode;
  nonce: number;
}

interface ScraperViewProps {
  pendingScrape?: PendingScrapeRequest | null;
  onBookReady: (book: BookRecord, openImmediately: boolean) => Promise<void>;
  onOpenBookById?: (bookId: string) => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export function ScraperView({ pendingScrape, onBookReady, onOpenBookById, onNotify }: ScraperViewProps) {
  const initialDraft = useMemo(() => getScraperSession(), []);
  const [settings, setSettings] = useState(() => getScrapeSettings());

  const [url, setUrl] = useState(initialDraft.url);
  const [ruleId, setRuleId] = useState(initialDraft.ruleId);
  const [catalog, setCatalog] = useState<CatalogResult | null>(initialDraft.catalog);
  const [startChap, setStartChap] = useState(initialDraft.startChap);
  const [endChap, setEndChap] = useState(initialDraft.endChap);
  const [logs, setLogs] = useState<ScrapeLogEntry[]>(initialDraft.logs);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [expandedTaskLogId, setExpandedTaskLogId] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'done' | 'failed'>('all');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const [parsingCatalog, setParsingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [queueVersion, setQueueVersion] = useState(0);
  const [rulesVersion, setRulesVersion] = useState(0);

  const lastPendingNonceRef = useRef<number>(0);

  useEffect(() => subscribeScrapeSettings(setSettings), []);
  useEffect(() => subscribeQueue(() => setQueueVersion((v) => v + 1)), []);
  useEffect(() => subscribeDownloadHistory(() => setHistoryVersion((v) => v + 1)), []);
  useEffect(() => subscribeRulesChange(() => setRulesVersion((v) => v + 1)), []);

  // 同步当前解析草稿到会话缓存，切换标签页再回来不丢失目录与输入
  useEffect(() => {
    patchScraperSession({ url, ruleId, catalog, startChap, endChap, logs });
  }, [url, ruleId, catalog, startChap, endChap, logs]);

  const queueTasks = useMemo(() => getQueueTasks(), [queueVersion]);
  const downloadHistory = useMemo(() => getDownloadHistory(), [historyVersion]);
  const filteredHistory = useMemo(() => {
    if (historyFilter === 'done') return downloadHistory.filter((h) => h.status === 'done');
    if (historyFilter === 'failed') return downloadHistory.filter((h) => h.status !== 'done');
    return downloadHistory;
  }, [downloadHistory, historyFilter]);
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
    settings.encoding === 'auto' ? '自动编码' : settings.encoding.toUpperCase();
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
    const targetContentMode = override?.contentMode ?? settings.contentMode;
    if (!targetUrl) {
      onNotify('请先输入小说目录页网址', 'error');
      return;
    }
    setCatalogError(null);
    setParsingCatalog(true);
    setCatalog(null);
    setLogs([]);

    try {
      const parsed = await fetchFullCatalog(targetUrl, {
        ruleId: targetRuleId,
        contentMode: targetContentMode,
        encoding: settings.encoding,
        autoSortByNumber: settings.autoSortByNumber,
        onLog: appendLog,
      });
      setCatalog(parsed);
      setStartChap(1);
      setEndChap(Math.max(1, parsed.chapters.length));
      if (parsed.chapters.length === 0) {
        setCatalogError(
          '已抓回网页 HTML，但未识别到章节目录链接，可在「规则管理」中调整选择器或切换其他规则。'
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
    updateScrapeSettings({ contentMode: nextMode });
    void handleParseCatalog({
      url: pendingScrape.url,
      ruleId: nextRule,
      contentMode: nextMode,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingScrape]);

  const handleEnqueueCurrentCatalog = (clearDraftAfter: boolean) => {
    if (!catalog || catalog.chapters.length === 0) return;
    const count = Math.max(1, endChap - startChap + 1);
    enqueueBookTask({
      catalog,
      startChap,
      endChap,
      encoding: settings.encoding,
      contentMode: settings.contentMode,
      fetchCover: settings.fetchCover,
      applyPurify: settings.applyPurify,
      autoSortByNumber: settings.autoSortByNumber,
      ruleId,
    });
    onNotify(
      clearDraftAfter
        ? `已加入后台排队：《${catalog.title}》（${count} 章），可继续解析下一本`
        : `已启动后台抓取：《${catalog.title}》（${count} 章），切走页面不会中断`,
      'success'
    );
    if (clearDraftAfter) {
      setCatalog(null);
      setUrl('');
    }
  };

  const handleQueueExport = async (
    taskId: string,
    book: BookRecord,
    format: ExportFormat,
    preferShare = false
  ) => {
    const key = `${taskId}:${format}`;
    setExportingKey(key);
    try {
      const res = await saveExportedBook(book, format, {
        preferShareOnAndroid: preferShare,
      });
      if (!res.cancelled) {
        onNotify(res.message, res.success ? 'success' : 'error');
      }
    } catch (err) {
      onNotify(`导出失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExportingKey(null);
    }
  };

  const STATUS_BADGE: Record<QueueTaskStatus, { label: string; cls: string }> = {
    queued: { label: '排队中', cls: 'bg-paper-soft text-ink-600' },
    catalog: { label: '解析目录', cls: 'bg-brand-soft text-brand' },
    running: { label: '抓取中', cls: 'bg-seal-soft text-seal' },
    paused: { label: '已暂停', cls: 'bg-amber-100 text-amber-700' },
    packing: { label: '打包中', cls: 'bg-brand-soft text-brand' },
    done: { label: '已完成', cls: 'bg-jade-soft text-jade' },
    error: { label: '失败', cls: 'bg-red-100 text-red-700' },
    cancelled: { label: '已取消', cls: 'bg-paper-soft text-ink-400' },
  };

  const queuedIds = queueTasks.filter((t) => t.status === 'queued').map((t) => t.id);

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 md:px-9 md:py-8">
      <div>
        <h1 className="font-serif text-2xl font-bold tracking-wide text-brand md:text-[28px]">
          抓书工坊
        </h1>
        <p className="mt-1 text-xs text-ink-500 md:text-sm">
          统一后台多书排队抓取 · 切回书架/阅读器绝不中断 · 线程与间隔支持运行中实时更改并自动记忆
        </p>
      </div>

      {/* 后台下载与多书排队队列实时卡片（含实时调速条） */}
      {queueTasks.length > 0 && (
        <section className="animate-fade-in mt-5 rounded-2xl border border-paper-line bg-paper-card p-4 shadow-soft md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListPlus className="h-4 w-4 text-seal" />
              <h2 className="font-serif text-sm font-bold text-brand md:text-base">
                后台下载与排队队列（{queueTasks.length}）
              </h2>
            </div>
            <div className="flex items-center gap-2">
              {queueTasks.some((t) => t.status === 'paused') && (
                <button
                  type="button"
                  onClick={() => {
                    const n = resumeAllPausedTasks();
                    if (n > 0) onNotify(`已恢复 ${n} 个断点任务继续抓取`, 'success');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-seal px-2.5 py-1 text-[11px] font-medium text-white shadow-sm hover:opacity-95"
                >
                  <Play className="h-3 w-3" />
                  <span>一键续传全部</span>
                </button>
              )}
              {queueTasks.some(
                (t) => t.status === 'done' || t.status === 'error' || t.status === 'cancelled'
              ) && (
                <button
                  type="button"
                  onClick={clearFinishedQueueTasks}
                  className="rounded-lg border border-paper-line px-2.5 py-1 text-[11px] text-ink-500 transition hover:bg-paper-soft hover:text-brand"
                >
                  清空已完成
                </button>
              )}
            </div>
          </div>

          {/* 实时调速条：无需展开设置即可边下载边改速度 */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-paper-line/80 bg-paper/70 px-3 py-2 text-[11px] text-ink-600">
            <label className="inline-flex items-center gap-1.5">
              <span>线程</span>
              <input
                type="number"
                min={1}
                max={12}
                value={settings.concurrency}
                onChange={(e) =>
                  updateScrapeSettings({
                    concurrency: Math.max(1, Math.min(12, Number(e.target.value) || 1)),
                  })
                }
                className="w-12 rounded-lg border border-paper-line bg-paper-card px-1.5 py-1 text-center font-mono text-xs text-brand outline-none focus:border-brand"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span>间隔</span>
              <input
                type="number"
                min={0}
                max={5000}
                step={50}
                value={settings.delayMs}
                onChange={(e) =>
                  updateScrapeSettings({
                    delayMs: Math.max(0, Math.min(5000, Number(e.target.value) || 0)),
                  })
                }
                className="w-16 rounded-lg border border-paper-line bg-paper-card px-1.5 py-1 text-center font-mono text-xs text-brand outline-none focus:border-brand"
              />
              <span className="text-ink-400">ms</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span>并行书数</span>
              <select
                value={settings.maxConcurrentBooks}
                onChange={(e) =>
                  updateScrapeSettings({
                    maxConcurrentBooks: Math.max(1, Math.min(3, Number(e.target.value) || 1)),
                  })
                }
                className="rounded-lg border border-paper-line bg-paper-card px-1.5 py-1 text-xs text-brand outline-none focus:border-brand"
              >
                <option value={1}>1 本（顺序排队）</option>
                <option value={2}>2 本并行</option>
                <option value={3}>3 本并行</option>
              </select>
            </label>
            <span className="ml-auto text-[10px] text-ink-400">运行中实时生效</span>
          </div>

          <div className="mt-3 space-y-2.5">
            {queueTasks.map((task) => {
              const badge = STATUS_BADGE[task.status];
              const tPct =
                task.progress.total > 0
                  ? Math.min(100, Math.round((task.progress.done / task.progress.total) * 100))
                  : task.status === 'done'
                    ? 100
                    : 0;
              const isActive = task.status === 'running' || task.status === 'paused';
              const isCataloging = task.status === 'catalog';
              const isQueued = task.status === 'queued';
              const qIdx = isQueued ? queuedIds.indexOf(task.id) : -1;
              const isLogsOpen = expandedTaskLogId === task.id;

              return (
                <div
                  key={task.id}
                  className="rounded-xl border border-paper-line/90 bg-paper/65 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}
                      >
                        {(task.status === 'running' ||
                          task.status === 'catalog' ||
                          task.status === 'packing') && (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        )}
                        {badge.label}
                      </span>
                      <span className="truncate font-serif text-sm font-bold text-brand">
                        {task.title}
                      </span>
                      {task.catalog && (
                        <span className="hidden shrink-0 font-mono text-[11px] text-ink-400 sm:inline">
                          第 {task.startChap}-{task.endChap} 章
                        </span>
                      )}
                      {task.cachedChaptersCount && task.cachedChaptersCount > 0 && task.status !== 'done' && (
                        <span className="shrink-0 rounded-full bg-jade/10 px-2 py-0.5 font-mono text-[10px] font-medium text-jade">
                          已缓存 {task.cachedChaptersCount} 章
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      {isQueued && qIdx > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => moveQueueTask(task.id, 'top')}
                            className="rounded-lg border border-paper-line bg-paper-card p-1 text-ink-600 hover:border-brand/40 hover:text-brand"
                            title="置顶优先下载"
                          >
                            <ChevronsUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveQueueTask(task.id, 'up')}
                            className="rounded-lg border border-paper-line bg-paper-card p-1 text-ink-600 hover:border-brand/40 hover:text-brand"
                            title="上移一位"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      {isQueued && qIdx >= 0 && qIdx < queuedIds.length - 1 && (
                        <button
                          type="button"
                          onClick={() => moveQueueTask(task.id, 'down')}
                          className="rounded-lg border border-paper-line bg-paper-card p-1 text-ink-600 hover:border-brand/40 hover:text-brand"
                          title="下移一位"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {isActive && (
                        <button
                          type="button"
                          onClick={() => togglePauseQueueTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-paper-deep bg-paper-card px-2 py-1 text-[11px] text-brand hover:bg-paper-soft"
                        >
                          {task.status === 'paused' ? (
                            <Play className="h-3 w-3" />
                          ) : (
                            <Pause className="h-3 w-3" />
                          )}
                          <span>{task.status === 'paused' ? '继续' : '暂停'}</span>
                        </button>
                      )}
                      {(isActive || isCataloging || isQueued) && (
                        <button
                          type="button"
                          onClick={() => cancelQueueTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-seal/30 bg-seal-soft px-2 py-1 text-[11px] text-seal"
                        >
                          <Square className="h-3 w-3" />
                          <span>取消</span>
                        </button>
                      )}
                      {(task.status === 'error' || task.status === 'cancelled') && (
                        <button
                          type="button"
                          onClick={() => retryQueueTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-brand/30 bg-brand-soft px-2 py-1 text-[11px] font-medium text-brand hover:bg-brand hover:text-paper"
                        >
                          <RotateCw className="h-3 w-3" />
                          <span>重试</span>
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
                            <span>阅读</span>
                          </button>
                          {(task.resultBook.kind === 'comic'
                            ? (['cbz', 'epub', 'html'] as ExportFormat[])
                            : (['epub', 'txt', 'md', 'html'] as ExportFormat[])
                          ).map((fmt) => (
                            <button
                              key={fmt}
                              type="button"
                              disabled={exportingKey === `${task.id}:${fmt}`}
                              onClick={() => handleQueueExport(task.id, task.resultBook!, fmt)}
                              className="inline-flex items-center gap-0.5 rounded-lg border border-paper-deep bg-paper-card px-2 py-1 text-[10px] font-medium uppercase text-brand hover:bg-paper-soft disabled:opacity-50"
                            >
                              <Download className="h-2.5 w-2.5" />
                              <span>{fmt}</span>
                            </button>
                          ))}
                          {isAndroid && (
                            <button
                              type="button"
                              onClick={() =>
                                handleQueueExport(
                                  task.id,
                                  task.resultBook!,
                                  task.resultBook!.kind === 'comic' ? 'cbz' : 'epub',
                                  true
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-seal/30 bg-seal-soft px-2 py-1 text-[10px] font-medium text-seal"
                            >
                              <Share2 className="h-2.5 w-2.5" />
                              <span>分享</span>
                            </button>
                          )}
                        </>
                      )}
                      {task.logs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpandedTaskLogId(isLogsOpen ? null : task.id)}
                          className={`rounded-lg border px-1.5 py-1 text-[10px] transition ${
                            isLogsOpen
                              ? 'border-brand bg-brand text-paper'
                              : 'border-paper-line bg-paper-card text-ink-500 hover:text-brand'
                          }`}
                          title="查看抓取日志"
                        >
                          <Terminal className="h-3 w-3" />
                        </button>
                      )}
                      {task.status !== 'running' &&
                        task.status !== 'catalog' &&
                        task.status !== 'packing' && (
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
                              : task.status === 'paused'
                                ? 'bg-amber-500'
                                : 'bg-seal'
                        }`}
                        style={{ width: `${tPct}%` }}
                      />
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-ink-500">
                      {task.progress.total > 0
                        ? `${task.progress.done}/${task.progress.total} (${tPct}%)`
                        : task.status === 'catalog'
                          ? '解析中'
                          : '等待中'}
                      {task.progress.speedCharsPerSec > 0
                        ? ` · ${task.progress.speedCharsPerSec}${task.resultBook?.kind === 'comic' || task.catalog?.kind === 'comic' ? '图' : '字'}/s`
                        : ''}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-[11px] text-ink-400">
                    {task.error || task.progress.currentTitle}
                  </div>

                  {isLogsOpen && task.logs.length > 0 && (
                    <div className="mt-2.5 max-h-40 overflow-auto rounded-lg bg-[#171b22] p-2.5 font-mono text-[11px] leading-relaxed text-ink-100 scrollbar-thin">
                      {task.logs.map((item, i) => (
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
                          <span className="mr-1.5 text-ink-500">[{item.time}]</span>
                          {item.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 持久化下载历史记录卡片 */}
      <section className="mt-5 overflow-hidden rounded-2xl border border-paper-line bg-paper-card shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            className="inline-flex min-w-0 items-center gap-2 text-left"
          >
            <History className="h-4 w-4 shrink-0 text-seal" />
            <h2 className="font-serif text-sm font-bold text-brand md:text-base">
              下载历史
            </h2>
            <span className="rounded-full bg-paper-soft px-2 py-0.5 font-mono text-[11px] text-ink-600">
              {downloadHistory.length}
            </span>
            {historyOpen ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-ink-400" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-ink-400" />
            )}
          </button>

          {downloadHistory.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {confirmClearHistory ? (
                <>
                  <span className="text-seal">确认清空？</span>
                  <button
                    type="button"
                    onClick={() => {
                      clearDownloadHistory();
                      setConfirmClearHistory(false);
                      onNotify('已清空下载历史', 'info');
                    }}
                    className="rounded-lg bg-seal px-2 py-1 font-medium text-white hover:bg-seal-hover"
                  >
                    确认
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(false)}
                    className="rounded-lg border border-paper-line px-2 py-1 text-ink-600 hover:bg-paper-soft"
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearHistory(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-paper-line px-2.5 py-1 text-ink-500 transition hover:border-seal/40 hover:text-seal"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>清空历史</span>
                </button>
              )}
            </div>
          )}
        </div>

        {historyOpen && (
          <div className="border-t border-paper-line/80 px-4 pb-4 pt-3">
            {downloadHistory.length > 0 && (
              <div className="mb-3 inline-flex overflow-hidden rounded-lg border border-paper-line bg-paper-soft/70 p-0.5 text-[11px]">
                {(
                  [
                    { id: 'all', label: `全部 (${downloadHistory.length})` },
                    { id: 'done', label: `已完成 (${downloadHistory.filter((h) => h.status === 'done').length})` },
                    { id: 'failed', label: `失败/取消 (${downloadHistory.filter((h) => h.status !== 'done').length})` },
                  ] as const
                ).map((tabOpt) => (
                  <button
                    key={tabOpt.id}
                    type="button"
                    onClick={() => setHistoryFilter(tabOpt.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      historyFilter === tabOpt.id
                        ? 'bg-brand text-paper shadow-sm'
                        : 'text-ink-600 hover:text-brand'
                    }`}
                  >
                    {tabOpt.label}
                  </button>
                ))}
              </div>
            )}

            {filteredHistory.length === 0 ? (
              <p className="rounded-xl border border-dashed border-paper-deep/80 bg-paper/50 px-3 py-5 text-center text-xs text-ink-400">
                {downloadHistory.length === 0
                  ? '暂无下载历史。抓取完成、失败或取消的任务会自动保存在这里，重启应用不丢失。'
                  : '当前筛选下没有历史记录。'}
              </p>
            ) : (
              <div className="max-h-96 space-y-2.5 overflow-auto pr-0.5 scrollbar-thin">
                {filteredHistory.map((item: DownloadHistoryRecord) => {
                  let host = item.sourceUrl;
                  try {
                    host = new URL(item.sourceUrl).hostname;
                  } catch {
                    // 保留原字符串
                  }
                  const timeLabel = new Date(item.finishedAt).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  });
                  const badge =
                    item.status === 'done'
                      ? { label: '已完成', cls: 'bg-jade-soft text-jade' }
                      : item.status === 'cancelled'
                        ? { label: '已取消', cls: 'bg-paper-soft text-ink-500' }
                        : { label: '失败', cls: 'bg-red-100 text-red-700' };

                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-paper-line/90 bg-paper/65 p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                            <span
                              className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                                item.kind === 'comic'
                                  ? 'bg-seal-soft text-seal'
                                  : 'bg-brand-soft text-brand'
                              }`}
                            >
                              {item.kind === 'comic' ? '漫画' : '小说'}
                            </span>
                            <span className="truncate font-serif text-sm font-bold text-brand">
                              {item.title}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-500">
                            {item.author && <span>{item.author}</span>}
                            <span className="font-mono text-ink-400">{host}</span>
                            {item.ruleName && <span>{item.ruleName}</span>}
                            <span>
                              第 {item.startChap}-{item.endChap} {item.kind === 'comic' ? '话' : '章'}
                            </span>
                            {item.status === 'done' && (
                              <span>
                                {item.kind === 'comic'
                                  ? `${item.totalImages || 0} 页`
                                  : `${item.totalWords.toLocaleString()} 字`}
                              </span>
                            )}
                            {item.failedChapters ? (
                              <span className="text-amber-600">失败 {item.failedChapters} 章</span>
                            ) : null}
                            <span className="font-mono text-ink-400">{timeLabel}</span>
                          </div>
                          {item.error && (
                            <div className="mt-1 line-clamp-2 text-[11px] text-seal">
                              {item.error}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {item.status === 'done' && item.bookId && onOpenBookById && (
                          <button
                            type="button"
                            onClick={() => void onOpenBookById(item.bookId!)}
                            className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[11px] font-medium text-paper transition hover:bg-brand-hover"
                          >
                            <BookOpenCheck className="h-3 w-3" />
                            <span>打开阅读</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            enqueueUrlTask({
                              url: item.sourceUrl,
                              title: item.title,
                              author: item.author,
                              ruleId: item.ruleId || 'auto',
                              contentMode: item.kind,
                            });
                            onNotify(`已重新加入后台队列：《${item.title}》`, 'success');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-brand/30 bg-brand-soft px-2.5 py-1 text-[11px] font-medium text-brand transition hover:bg-brand hover:text-paper"
                        >
                          <RotateCw className="h-3 w-3" />
                          <span>再次入队</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setUrl(item.sourceUrl);
                            if (item.ruleId) setRuleId(item.ruleId);
                            updateScrapeSettings({ contentMode: item.kind });
                            onNotify(`已填入网址：《${item.title}》`, 'info');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-card px-2.5 py-1 text-[11px] text-ink-700 transition hover:border-brand/40 hover:text-brand"
                        >
                          <Globe className="h-3 w-3" />
                          <span>填入网址</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => removeDownloadHistory(item.id)}
                          className="ml-auto inline-flex items-center gap-1 rounded-lg p-1 text-ink-400 transition hover:bg-seal-soft hover:text-seal"
                          title="删除该条历史"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 步骤 ①：网址与记忆参数设置 */}
      <section className="mt-6 rounded-2xl border border-paper-line bg-paper-card p-5 shadow-soft md:p-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand font-mono text-xs font-semibold text-paper">
            1
          </span>
          <h2 className="font-serif text-base font-bold text-brand">输入小说或漫画目录页网址</h2>
        </div>

        <div className="mt-3.5 flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !parsingCatalog && handleParseCatalog()}
              placeholder="例如：https://www.sdbwx.net/wx_360/"
              className="w-full rounded-xl border border-paper-line bg-paper/75 py-2.5 pl-10 pr-3 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-brand/60 focus:bg-paper-card focus:ring-2 focus:ring-brand/10"
            />
          </div>
          <button
            type="button"
            disabled={parsingCatalog}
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
                  onClick={() => updateScrapeSettings({ contentMode: m.id })}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    settings.contentMode === m.id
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
              {selectedRuleLabel} · {encodingLabel} · {settings.concurrency}线程 · {settings.delayMs}ms · 并行{settings.maxConcurrentBooks}本
            </span>
            {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {showAdvanced && (
          <div className="animate-fade-in mt-4 border-t border-paper-line/80 pt-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-xs font-medium text-ink-500">书源规则</label>
                <select
                  value={ruleId}
                  onChange={(e) => setRuleId(e.target.value)}
                  className="mt-1 w-full truncate rounded-xl border border-paper-line bg-paper/60 px-2.5 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                >
                  <option value="auto">自动匹配（{ruleStats.total}）</option>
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
                  value={settings.encoding}
                  onChange={(e) =>
                    updateScrapeSettings({ encoding: e.target.value as EncodingOption })
                  }
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-2.5 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                >
                  <option value="auto">自动识别</option>
                  <option value="utf-8">UTF-8</option>
                  <option value="gb18030">GB18030 (兼容 GBK)</option>
                  <option value="gbk">GBK</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-500">并发线程 (1-12)</label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={settings.concurrency}
                  onChange={(e) =>
                    updateScrapeSettings({
                      concurrency: Math.max(1, Math.min(12, Number(e.target.value) || 1)),
                    })
                  }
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
                  value={settings.delayMs}
                  onChange={(e) =>
                    updateScrapeSettings({
                      delayMs: Math.max(0, Math.min(5000, Number(e.target.value) || 0)),
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-3 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-xs font-medium text-ink-500">同时下载书数</label>
                <select
                  value={settings.maxConcurrentBooks}
                  onChange={(e) =>
                    updateScrapeSettings({
                      maxConcurrentBooks: Math.max(1, Math.min(3, Number(e.target.value) || 1)),
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-paper-line bg-paper/60 px-2.5 py-2 text-sm text-ink-800 outline-none focus:border-brand"
                >
                  <option value={1}>1 本（顺序排队）</option>
                  <option value={2}>2 本并行</option>
                  <option value={3}>3 本并行</option>
                </select>
              </div>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-600">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.fetchCover}
                    onChange={(e) => updateScrapeSettings({ fetchCover: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-paper-deep accent-[#c24531]"
                  />
                  <span>抓取并内嵌封面</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.autoSortByNumber}
                    onChange={(e) => updateScrapeSettings({ autoSortByNumber: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-paper-deep accent-[#c24531]"
                  />
                  <span>按章节数字整理顺序</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.applyPurify}
                    onChange={(e) => updateScrapeSettings({ applyPurify: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-paper-deep accent-[#c24531]"
                  />
                  <span>自动启用净化规则</span>
                </label>
              </div>

              <button
                type="button"
                onClick={() => setShowResetConfirm(true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-paper-line bg-paper-soft/80 px-3 py-1.5 text-xs font-medium text-ink-700 transition hover:border-seal/40 hover:text-seal"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>还原初始设置</span>
              </button>
            </div>
            <p className="mt-2 text-[11px] text-ink-400">
              所有参数改动会自动记忆，重启应用依然生效，并实时作用于正在运行的后台任务。
            </p>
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

      {/* 步骤 ②：书目确认与加入后台队列 */}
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
              <button
                type="button"
                onClick={() => handleEnqueueCurrentCatalog(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-brand/35 bg-brand-soft px-4 py-2.5 text-sm font-medium text-brand transition hover:bg-brand hover:text-paper"
                title="加入后台队列并清空当前草稿，方便连续解析下一本"
              >
                <ListPlus className="h-4 w-4" />
                <span>入队并继续解析</span>
              </button>
              <button
                type="button"
                onClick={() => handleEnqueueCurrentCatalog(false)}
                className="inline-flex items-center gap-2 rounded-xl bg-seal px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-seal-hover"
              >
                <Play className="h-4 w-4" />
                <span>加入后台抓取</span>
              </button>
            </div>
          </div>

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
              >
                <ArrowUpDown className="h-3 w-3" />
                <span>翻转顺序</span>
              </button>
              {[
                { label: '前 20 章', end: Math.min(20, catalog.chapters.length) },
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

      {/* 目录解析日志抽屉 */}
      {logs.length > 0 && (
        <div className="mt-5 overflow-hidden rounded-2xl border border-paper-line bg-paper-card shadow-card">
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium text-ink-700 transition hover:bg-paper-soft/50"
          >
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-ink-500" />
              <span>目录解析日志</span>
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

      {showResetConfirm && (
        <ResetScrapeSettingsModal
          onCancel={() => setShowResetConfirm(false)}
          onConfirm={() => {
            resetScrapeSettings();
            setShowResetConfirm(false);
            onNotify('已还原为初始设置（3 线程 / 150ms / 同时下载 2 本 / 搜书 8 线程）', 'success');
          }}
        />
      )}
    </div>
  );
}
