import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  List,
  Loader2,
  RefreshCw,
  Rows3,
  Settings2,
  X,
} from 'lucide-react';
import { getComicImagesByKeys, putComicImagesBulk } from '../lib/storage';
import { saveExportedBook } from '../lib/clientExporter';
import { fetchBinaryAsBlob } from '../lib/fetcher';
import { checkAndUpdateBook, retryFailedChapters } from '../lib/scraper';
import { restoreDefaultAndroidSystemBars, syncAndroidSystemBars } from '../lib/androidBridge';
import type {
  BookRecord,
  ComicBgId,
  ComicFitMode,
  ComicReaderMode,
  ExportFormat,
  ReaderSettings,
} from '../types';
import type { ReaderViewHandle } from './ReaderView';

type ComicDrawer = null | 'toc' | 'settings' | 'export';

interface ComicReaderViewProps {
  book: BookRecord;
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onSaveBook: (updated: BookRecord) => Promise<void>;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const BG_MAP: Record<ComicBgId, { label: string; bg: string; surface: string; text: string; muted: string; border: string }> = {
  dark: {
    label: '深灰',
    bg: '#14161a',
    surface: 'rgba(24, 27, 34, 0.94)',
    text: '#f1f3f7',
    muted: '#9aa3b2',
    border: 'rgba(255,255,255,0.1)',
  },
  black: {
    label: '纯黑',
    bg: '#000000',
    surface: 'rgba(12, 12, 14, 0.95)',
    text: '#f2f2f2',
    muted: '#8e8e93',
    border: 'rgba(255,255,255,0.12)',
  },
  paper: {
    label: '暖纸',
    bg: '#f7f3eb',
    surface: 'rgba(255, 253, 248, 0.96)',
    text: '#1e2229',
    muted: '#6c727f',
    border: 'rgba(30,34,41,0.12)',
  },
};

const MODE_OPTIONS: Array<{ id: ComicReaderMode; label: string; short: string }> = [
  { id: 'webtoon', label: '条漫滚图', short: '条漫' },
  { id: 'single-ltr', label: '左翻页 (L→R)', short: '左翻' },
  { id: 'single-rtl', label: '日漫右翻 (R→L)', short: '右翻' },
];

export const ComicReaderView = forwardRef<ReaderViewHandle, ComicReaderViewProps>(
  function ComicReaderView({ book, settings, onUpdateSettings, onSaveBook, onClose, onNotify }, ref) {
    const mode: ComicReaderMode = settings.comicMode || 'webtoon';
    const bgId: ComicBgId = settings.comicBg || 'dark';
    const fit: ComicFitMode = settings.comicFit || 'width';
    const theme = BG_MAP[bgId];

    const totalChapters = book.chapters.length;
    const [chapterIndex, setChapterIndex] = useState(() =>
      Math.max(0, Math.min(totalChapters - 1, book.progress?.chapterIndex ?? 0))
    );
    const [pageIndex, setPageIndex] = useState(() => book.progress?.pageIndex ?? 0);
    const [zoomPct, setZoomPct] = useState(100);
    const [chromeVisible, setChromeVisible] = useState(true);
    const [drawer, setDrawer] = useState<ComicDrawer>(null);
    const [loading, setLoading] = useState(true);
    const [pageUrls, setPageUrls] = useState<string[]>([]);
    const [failedPages, setFailedPages] = useState<Set<number>>(() => new Set());
    const [reloadingPage, setReloadingPage] = useState<number | null>(null);
    const [updatingComic, setUpdatingComic] = useState(false);
    const [exporting, setExporting] = useState<ExportFormat | null>(null);

    const scrollRef = useRef<HTMLDivElement>(null);
    const touchStartRef = useRef<{ x: number; y: number } | null>(null);
    const pinchRef = useRef<{ dist: number; startZoom: number } | null>(null);
    const justPinchedRef = useRef(false);
    const saveTimerRef = useRef<number | null>(null);
    const lastTapRef = useRef(0);
    const extraBlobUrlsRef = useRef<string[]>([]);
    const pendingScrollRestoreRef = useRef<number | null>(book.progress?.pageIndex ?? null);
    const latestBookRef = useRef(book);
    latestBookRef.current = book;

    const currentChapter = book.chapters[chapterIndex];
    const currentImages = useMemo(() => currentChapter?.images || [], [currentChapter]);
    const pageCount = currentImages.length;

    const totalAllPages = useMemo(
      () => Math.max(1, book.chapters.reduce((sum, ch) => sum + (ch.images?.length || 0), 0)),
      [book.chapters]
    );
    const pagesBeforeChapter = useMemo(() => {
      let acc = 0;
      for (let i = 0; i < chapterIndex; i++) {
        acc += book.chapters[i]?.images?.length || 0;
      }
      return acc;
    }, [book.chapters, chapterIndex]);

    useImperativeHandle(ref, () => ({
      handleBack() {
        if (drawer) {
          setDrawer(null);
          return true;
        }
        onClose();
        return true;
      },
    }));

    // 懒加载当前话图片并在切话或卸载时释放 ObjectURL
    useEffect(() => {
      let cancelled = false;
      const urlsToRevoke: string[] = [];
      setLoading(true);
      setPageUrls([]);
      setFailedPages(new Set());

      const keys = currentImages.map((img) => img.key).filter(Boolean);
      getComicImagesByKeys(keys)
        .then((blobMap) => {
          if (cancelled) return;
          const urls = currentImages.map((img) => {
            const blob = blobMap.get(img.key);
            if (!blob) return '';
            const u = URL.createObjectURL(blob);
            urlsToRevoke.push(u);
            return u;
          });
          setPageUrls(urls);
          setPageIndex((prev) => Math.max(0, Math.min(Math.max(0, urls.length - 1), pendingScrollRestoreRef.current ?? prev)));
        })
        .catch((err) => {
          if (!cancelled) {
            onNotify(`读取漫画图片失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });

      return () => {
        cancelled = true;
        for (const u of urlsToRevoke) {
          URL.revokeObjectURL(u);
        }
        for (const u of extraBlobUrlsRef.current) {
          URL.revokeObjectURL(u);
        }
        extraBlobUrlsRef.current = [];
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chapterIndex, currentImages]);

    // Android 顶部/底部系统栏颜色随漫画背景切换
    useEffect(() => {
      syncAndroidSystemBars(theme.bg, bgId !== 'paper');
      return () => {
        restoreDefaultAndroidSystemBars();
      };
    }, [theme.bg, bgId]);

    const handleRetryComicPage = async (idx: number) => {
      const refItem = currentImages[idx];
      if (!refItem || reloadingPage === idx) return;
      setReloadingPage(idx);
      try {
        // 1. 先尝试从本地 IndexedDB 重新加载
        const map = await getComicImagesByKeys([refItem.key]);
        let blob = map.get(refItem.key);
        // 2. 若本地缺失且有 sourceUrl，重新联网抓取并持久化
        if (!blob && refItem.sourceUrl) {
          const fetched = await fetchBinaryAsBlob(
            refItem.sourceUrl,
            currentChapter?.sourceUrl || book.sourceUrl,
            2
          );
          if (fetched) {
            blob = fetched.blob;
            await putComicImagesBulk([
              {
                key: refItem.key,
                bookId: book.id,
                blob: fetched.blob,
                mime: fetched.mime,
                name: refItem.name || `p${idx + 1}.jpg`,
              },
            ]);
          }
        }
        if (blob) {
          const u = URL.createObjectURL(blob);
          extraBlobUrlsRef.current.push(u);
          setPageUrls((prev) => prev.map((v, i) => (i === idx ? u : v)));
          setFailedPages((prev) => {
            const next = new Set(prev);
            next.delete(idx);
            return next;
          });
          onNotify(`第 ${idx + 1} 页已重新加载`, 'success');
        } else {
          onNotify(`第 ${idx + 1} 页重载失败，可能图片源已失效`, 'error');
        }
      } catch (err) {
        onNotify(`重载失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setReloadingPage(null);
      }
    };

    const handleUpdateComicChapters = async () => {
      if (updatingComic || !book.sourceUrl) return;
      setUpdatingComic(true);
      try {
        const res = await checkAndUpdateBook(latestBookRef.current, {
          onProgress: (m) => onNotify(m, 'info'),
        });
        await onSaveBook(res.book);
        onNotify(
          res.addedCount > 0 ? `追更成功：新增 ${res.addedCount} 话` : '漫画已是最新话',
          res.addedCount > 0 ? 'success' : 'info'
        );
      } catch (err) {
        onNotify(`追更失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setUpdatingComic(false);
      }
    };

    const handleRetryCurrentComicChapter = async () => {
      if (updatingComic || !book.sourceUrl) return;
      setUpdatingComic(true);
      try {
        const res = await retryFailedChapters(latestBookRef.current, { indices: [chapterIndex] });
        if (res.fixedCount > 0) {
          await onSaveBook(res.book);
          onNotify('本话重新抓图成功', 'success');
        } else {
          onNotify('未抓取到有效漫画图片，请尝试更换漫画源', 'error');
        }
      } catch (err) {
        onNotify(`重抓失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setUpdatingComic(false);
      }
    };

    // 条漫模式初始恢复滚动位置或切话回顶
    useEffect(() => {
      if (loading || mode !== 'webtoon') return;
      const targetPage = pendingScrollRestoreRef.current;
      pendingScrollRestoreRef.current = null;
      const container = scrollRef.current;
      if (!container) return;
      if (targetPage !== null && targetPage > 0) {
        const el = container.querySelector<HTMLElement>(`[data-comic-page="${targetPage}"]`);
        if (el) {
          requestAnimationFrame(() => el.scrollIntoView({ behavior: 'auto', block: 'start' }));
          return;
        }
      }
      container.scrollTop = 0;
    }, [loading, mode, chapterIndex]);

    const scheduleSaveProgress = useCallback(
      (chIdx: number, pgIdx: number) => {
        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = window.setTimeout(() => {
          const curBook = latestBookRef.current;
          let before = 0;
          for (let i = 0; i < chIdx; i++) {
            before += curBook.chapters[i]?.images?.length || 0;
          }
          const chLen = Math.max(1, curBook.chapters[chIdx]?.images?.length || 1);
          const frac = Math.max(0, Math.min(1, (before + pgIdx + 1) / totalAllPages));
          const updated: BookRecord = {
            ...curBook,
            lastReadAt: Date.now(),
            updatedAt: Date.now(),
            progress: {
              chapterIndex: chIdx,
              pageIndex: pgIdx,
              scrollRatio: pgIdx / chLen,
              fraction: frac,
              updatedAt: Date.now(),
            },
          };
          void onSaveBook(updated);
        }, 450);
      },
      [onSaveBook, totalAllPages]
    );

    useEffect(() => {
      return () => {
        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      };
    }, []);

    useEffect(() => {
      if (!loading && pageCount > 0) {
        scheduleSaveProgress(chapterIndex, pageIndex);
      }
    }, [chapterIndex, pageIndex, loading, pageCount, scheduleSaveProgress]);

    const jumpToChapter = (nextIdx: number, startPage = 0) => {
      const clamped = Math.max(0, Math.min(totalChapters - 1, nextIdx));
      pendingScrollRestoreRef.current = startPage;
      setChapterIndex(clamped);
      setPageIndex(startPage);
      setDrawer(null);
    };

    const goNextPage = useCallback(() => {
      if (pageIndex < pageCount - 1) {
        setPageIndex(pageIndex + 1);
      } else if (chapterIndex < totalChapters - 1) {
        jumpToChapter(chapterIndex + 1, 0);
      } else {
        onNotify('已经是最后一页了', 'info');
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageIndex, pageCount, chapterIndex, totalChapters]);

    const goPrevPage = useCallback(() => {
      if (pageIndex > 0) {
        setPageIndex(pageIndex - 1);
      } else if (chapterIndex > 0) {
        const prevLen = Math.max(1, book.chapters[chapterIndex - 1]?.images?.length || 1);
        jumpToChapter(chapterIndex - 1, prevLen - 1);
      } else {
        onNotify('已经是第一页了', 'info');
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageIndex, chapterIndex, book.chapters]);

    // 键盘翻页支持
    useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        if (drawer) {
          if (e.key === 'Escape') setDrawer(null);
          return;
        }
        if (mode === 'webtoon') return;
        if (e.key === 'ArrowRight' || e.key === ' ') {
          e.preventDefault();
          if (mode === 'single-rtl') goPrevPage();
          else goNextPage();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (mode === 'single-rtl') goNextPage();
          else goPrevPage();
        }
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, [drawer, mode, goNextPage, goPrevPage]);

    const handleWebtoonScroll = () => {
      const container = scrollRef.current;
      if (!container || pageCount <= 1) return;
      const viewMid = container.scrollTop + container.clientHeight * 0.35;
      const els = container.querySelectorAll<HTMLElement>('[data-comic-page]');
      let bestIdx = pageIndex;
      for (const el of Array.from(els)) {
        if (el.offsetTop <= viewMid) {
          bestIdx = Number(el.dataset.comicPage) || 0;
        } else {
          break;
        }
      }
      if (bestIdx !== pageIndex) {
        setPageIndex(bestIdx);
      }
    };

    const handleWebtoonClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const now = Date.now();
      if (now - lastTapRef.current < 260) {
        lastTapRef.current = 0;
        setZoomPct((z) => (z > 110 ? 100 : 150));
        return;
      }
      lastTapRef.current = now;
      if ((e.target as HTMLElement).closest('button')) return;
      setChromeVisible((v) => !v);
    };

    const handleSingleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const ratioX = (e.clientX - rect.left) / Math.max(1, rect.width);
      if (ratioX < 0.32) {
        if (mode === 'single-rtl') goNextPage();
        else goPrevPage();
      } else if (ratioX > 0.68) {
        if (mode === 'single-rtl') goPrevPage();
        else goNextPage();
      } else {
        setChromeVisible((v) => !v);
      }
    };

    const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchRef.current = { dist: Math.hypot(dx, dy) || 1, startZoom: zoomPct };
        touchStartRef.current = null;
        return;
      }
      const t = e.touches[0];
      if (!t) return;
      touchStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length === 2 && pinchRef.current) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy) || 1;
        const ratio = dist / pinchRef.current.dist;
        const nextZoom = Math.round(Math.max(75, Math.min(250, pinchRef.current.startZoom * ratio)));
        justPinchedRef.current = true;
        setZoomPct(nextZoom);
      }
    };

    const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
      if (pinchRef.current && e.touches.length < 2) {
        pinchRef.current = null;
        window.setTimeout(() => {
          justPinchedRef.current = false;
        }, 220);
        return;
      }
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start || mode === 'webtoon' || justPinchedRef.current) return;
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) >= 30 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        if (dx < 0) {
          if (mode === 'single-rtl') goPrevPage();
          else goNextPage();
        } else {
          if (mode === 'single-rtl') goNextPage();
          else goPrevPage();
        }
      }
    };

    const handleSliderChange = (nextPage: number) => {
      setPageIndex(nextPage);
      if (mode === 'webtoon') {
        const el = scrollRef.current?.querySelector<HTMLElement>(`[data-comic-page="${nextPage}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    const cycleMode = () => {
      const order: ComicReaderMode[] = ['webtoon', 'single-ltr', 'single-rtl'];
      const next = order[(order.indexOf(mode) + 1) % order.length];
      onUpdateSettings({ ...settings, comicMode: next });
      const label = MODE_OPTIONS.find((m) => m.id === next)?.label || next;
      onNotify(`已切换为：${label}`, 'info');
    };

    const handleExport = async (fmt: ExportFormat) => {
      setExporting(fmt);
      try {
        const res = await saveExportedBook(book, fmt);
        if (!res.cancelled) {
          onNotify(res.message, res.success ? 'success' : 'error');
        }
      } catch (err) {
        onNotify(`导出失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setExporting(null);
      }
    };

    const globalPct = Math.round(((pagesBeforeChapter + pageIndex + 1) / totalAllPages) * 100);
    const activeUrl = pageUrls[pageIndex] || '';

    return (
      <div
        className="fixed inset-0 z-40 flex flex-col overflow-hidden select-none"
        style={{ backgroundColor: theme.bg, color: theme.text }}
      >
        {/* 顶栏 */}
        {chromeVisible && (
          <header
            className="safe-top absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 border-b px-3 py-2.5 backdrop-blur-md"
            style={{ backgroundColor: theme.surface, borderColor: theme.border }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 transition hover:bg-white/10"
                title="返回书架"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">{book.title}</div>
                <div className="truncate text-[11px]" style={{ color: theme.muted }}>
                  {currentChapter?.title || `第 ${chapterIndex + 1} 话`} · {pageCount > 0 ? `${pageIndex + 1} / ${pageCount} 页` : '暂无图片'}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={cycleMode}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition hover:bg-white/10"
                style={{ borderColor: theme.border }}
                title="切换条漫/翻页模式"
              >
                {mode === 'webtoon' ? <Rows3 className="h-3.5 w-3.5" /> : <Columns2 className="h-3.5 w-3.5" />}
                <span>{MODE_OPTIONS.find((m) => m.id === mode)?.short}</span>
              </button>
              <button
                type="button"
                onClick={() => setDrawer(drawer === 'export' ? null : 'export')}
                className="rounded-lg p-1.5 transition hover:bg-white/10"
                title="导出漫画"
              >
                <Download className="h-4 w-4" />
              </button>
            </div>
          </header>
        )}

        {/* 漫画画布区 */}
        {loading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-sm" style={{ color: theme.muted }}>
            <Loader2 className="h-6 w-6 animate-spin text-seal" />
            <span>正在加载漫画页面...</span>
          </div>
        ) : pageCount === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm" style={{ color: theme.muted }}>
            <span>本话暂无可显示的图片</span>
            <div className="flex items-center gap-2.5">
              {book.sourceUrl && (
                <button
                  type="button"
                  disabled={updatingComic}
                  onClick={handleRetryCurrentComicChapter}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-medium"
                  style={{ borderColor: theme.border, color: theme.text }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${updatingComic ? 'animate-spin' : ''}`} />
                  <span>{updatingComic ? '重抓中...' : '重抓本话'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-seal px-4 py-2 text-xs font-medium text-white"
              >
                返回书架
              </button>
            </div>
          </div>
        ) : mode === 'webtoon' ? (
          <div
            ref={scrollRef}
            onScroll={handleWebtoonScroll}
            onClick={(e) => {
              if (justPinchedRef.current) return;
              handleWebtoonClick(e);
            }}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            className={`flex-1 pt-14 pb-24 scrollbar-thin ${
              zoomPct > 100 ? 'overflow-auto' : 'overflow-y-auto overflow-x-hidden'
            }`}
          >
            <div className="mx-auto flex flex-col items-center" style={{ width: `${Math.min(250, Math.max(75, zoomPct))}%`, maxWidth: zoomPct <= 100 ? '920px' : 'none' }}>
              {chapterIndex > 0 && (
                <button
                  type="button"
                  onClick={() => jumpToChapter(chapterIndex - 1, 0)}
                  className="my-3 rounded-full border px-4 py-1.5 text-xs transition hover:bg-white/10"
                  style={{ borderColor: theme.border, color: theme.muted }}
                >
                  ← 上一话：{book.chapters[chapterIndex - 1]?.title}
                </button>
              )}
              {pageUrls.map((src, idx) =>
                src && !failedPages.has(idx) ? (
                  <img
                    key={`${chapterIndex}-${idx}`}
                    data-comic-page={idx}
                    src={src}
                    alt={`${currentChapter?.title || ''} 第 ${idx + 1} 页`}
                    className="block w-full h-auto"
                    draggable={false}
                    onError={() =>
                      setFailedPages((prev) => {
                        const next = new Set(prev);
                        next.add(idx);
                        return next;
                      })
                    }
                  />
                ) : (
                  <div
                    key={`${chapterIndex}-${idx}`}
                    data-comic-page={idx}
                    className="my-2 flex h-44 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-xs"
                    style={{ borderColor: theme.border, color: theme.muted }}
                  >
                    <span>第 {idx + 1} 页图片加载失败或缺失</span>
                    <button
                      type="button"
                      disabled={reloadingPage === idx}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRetryComicPage(idx);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-seal px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${reloadingPage === idx ? 'animate-spin' : ''}`} />
                      <span>{reloadingPage === idx ? '正在重载...' : '点击重载此页'}</span>
                    </button>
                  </div>
                )
              )}
              <div className="my-6 flex flex-wrap items-center justify-center gap-3 px-4">
                {chapterIndex > 0 && (
                  <button
                    type="button"
                    onClick={() => jumpToChapter(chapterIndex - 1, 0)}
                    className="rounded-xl border px-4 py-2 text-xs font-medium"
                    style={{ borderColor: theme.border }}
                  >
                    上一话
                  </button>
                )}
                {chapterIndex < totalChapters - 1 ? (
                  <button
                    type="button"
                    onClick={() => jumpToChapter(chapterIndex + 1, 0)}
                    className="rounded-xl bg-seal px-5 py-2 text-xs font-medium text-white shadow-sm"
                  >
                    下一话：{book.chapters[chapterIndex + 1]?.title}
                  </button>
                ) : (
                  <span className="text-xs" style={{ color: theme.muted }}>已读完最后一话</span>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div
            onClick={(e) => {
              if (justPinchedRef.current) return;
              const now = Date.now();
              if (now - lastTapRef.current < 260) {
                lastTapRef.current = 0;
                setZoomPct((z) => (z > 110 ? 100 : 165));
                return;
              }
              lastTapRef.current = now;
              handleSingleClick(e);
            }}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            style={{ touchAction: zoomPct > 105 ? 'pan-x pan-y' : 'none' }}
            className="flex flex-1 items-center justify-center overflow-auto px-0 py-0"
          >
            {activeUrl && !failedPages.has(pageIndex) ? (
              <img
                src={activeUrl}
                alt={`${currentChapter?.title || ''} 第 ${pageIndex + 1} 页`}
                style={zoomPct !== 100 ? { width: `${zoomPct}%`, maxWidth: 'none' } : undefined}
                className={
                  zoomPct !== 100
                    ? 'h-auto object-contain'
                    : fit === 'contain'
                      ? 'max-h-screen max-w-full object-contain'
                      : 'w-full max-w-[960px] h-auto object-contain'
                }
                draggable={false}
                onError={() =>
                  setFailedPages((prev) => {
                    const next = new Set(prev);
                    next.add(pageIndex);
                    return next;
                  })
                }
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-xs" style={{ color: theme.muted }}>
                <span>第 {pageIndex + 1} 页图片加载失败或缺失</span>
                <button
                  type="button"
                  disabled={reloadingPage === pageIndex}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRetryComicPage(pageIndex);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-seal px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${reloadingPage === pageIndex ? 'animate-spin' : ''}`} />
                  <span>{reloadingPage === pageIndex ? '正在重载...' : '点击重载此页'}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* 底栏 */}
        {chromeVisible && (
          <footer
            className="safe-bottom absolute inset-x-0 bottom-0 z-30 border-t px-4 py-2.5 backdrop-blur-md"
            style={{ backgroundColor: theme.surface, borderColor: theme.border }}
          >
            <div className="mx-auto max-w-3xl">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={chapterIndex <= 0}
                  onClick={() => jumpToChapter(chapterIndex - 1, 0)}
                  className="rounded-lg p-1 disabled:opacity-30"
                  title="上一话"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, pageCount - 1)}
                  value={Math.min(pageIndex, Math.max(0, pageCount - 1))}
                  onChange={(e) => handleSliderChange(Number(e.target.value))}
                  className="h-1.5 flex-1 cursor-pointer accent-[#c24531]"
                />
                <span className="w-20 shrink-0 text-right font-mono text-[11px]" style={{ color: theme.muted }}>
                  {pageCount > 0 ? `${pageIndex + 1}/${pageCount}` : '0/0'} · {globalPct}%
                </span>
                <button
                  type="button"
                  disabled={chapterIndex >= totalChapters - 1}
                  onClick={() => jumpToChapter(chapterIndex + 1, 0)}
                  className="rounded-lg p-1 disabled:opacity-30"
                  title="下一话"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-2 flex items-center justify-around text-xs">
                <button
                  type="button"
                  onClick={() => setDrawer(drawer === 'toc' ? null : 'toc')}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1 transition hover:bg-white/10"
                >
                  <List className="h-4 w-4" />
                  <span>目录 ({totalChapters})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDrawer(drawer === 'settings' ? null : 'settings')}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1 transition hover:bg-white/10"
                >
                  <Settings2 className="h-4 w-4" />
                  <span>设置</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDrawer(drawer === 'export' ? null : 'export')}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1 transition hover:bg-white/10"
                >
                  <Download className="h-4 w-4" />
                  <span>导出</span>
                </button>
              </div>
            </div>
          </footer>
        )}

        {/* 底部抽屉：目录 / 设置 / 导出 */}
        {drawer && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/45 backdrop-blur-[1px]"
            onClick={() => setDrawer(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="safe-bottom animate-slide-up flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border shadow-float"
              style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
            >
              <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: theme.border }}>
                <div className="flex items-center gap-2">
                  <h3 className="font-serif text-base font-bold">
                    {drawer === 'toc' ? `漫画目录（共 ${totalChapters} 话）` : drawer === 'settings' ? '漫画阅读设置' : '导出漫画'}
                  </h3>
                  {drawer === 'toc' && book.sourceUrl && (
                    <button
                      type="button"
                      disabled={updatingComic}
                      onClick={handleUpdateComicChapters}
                      className="inline-flex items-center gap-1 rounded-lg bg-seal/90 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${updatingComic ? 'animate-spin' : ''}`} />
                      <span>{updatingComic ? '追更中' : '检查更新'}</span>
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="关闭抽屉"
                  onClick={() => setDrawer(null)}
                  className="rounded-lg p-1 hover:bg-white/10"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-5 text-xs scrollbar-thin">
                {drawer === 'toc' && (
                  <div className="space-y-1.5">
                    {book.chapters.map((ch, idx) => {
                      const active = idx === chapterIndex;
                      return (
                        <button
                          key={`${ch.index}-${idx}`}
                          type="button"
                          onClick={() => jumpToChapter(idx, 0)}
                          className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition ${
                            active ? 'bg-seal text-white font-semibold' : 'hover:bg-white/10'
                          }`}
                        >
                          <span className="truncate">{ch.title}</span>
                          <span className="ml-2 shrink-0 font-mono text-[11px] opacity-80">
                            {ch.images?.length || 0} 页
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {drawer === 'settings' && (
                  <div className="space-y-5">
                    <div>
                      <div className="mb-2 text-[11px] font-medium" style={{ color: theme.muted }}>阅读模式</div>
                      <div className="grid grid-cols-3 gap-2">
                        {MODE_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => onUpdateSettings({ ...settings, comicMode: opt.id })}
                            className={`rounded-xl border px-2 py-2.5 text-center font-medium transition ${
                              mode === opt.id ? 'border-seal bg-seal text-white' : 'hover:bg-white/10'
                            }`}
                            style={mode === opt.id ? undefined : { borderColor: theme.border }}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <div className="mb-2 text-[11px] font-medium" style={{ color: theme.muted }}>背景底色</div>
                      <div className="grid grid-cols-3 gap-2">
                        {(Object.keys(BG_MAP) as ComicBgId[]).map((id) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => onUpdateSettings({ ...settings, comicBg: id })}
                            className={`flex items-center justify-center gap-2 rounded-xl border px-2 py-2.5 font-medium transition ${
                              bgId === id ? 'border-seal ring-1 ring-seal' : ''
                            }`}
                            style={{ borderColor: bgId === id ? undefined : theme.border }}
                          >
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-white/25"
                              style={{ backgroundColor: BG_MAP[id].bg }}
                            />
                            <span>{BG_MAP[id].label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {mode === 'webtoon' ? (
                      <div>
                        <div className="mb-2 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                          <span>条漫缩放比例</span>
                          <span className="font-mono">{zoomPct}%</span>
                        </div>
                        <input
                          type="range"
                          min={75}
                          max={200}
                          step={5}
                          value={zoomPct}
                          onChange={(e) => setZoomPct(Number(e.target.value))}
                          className="w-full cursor-pointer accent-[#c24531]"
                        />
                      </div>
                    ) : (
                      <div>
                        <div className="mb-2 text-[11px] font-medium" style={{ color: theme.muted }}>单页适配方式</div>
                        <div className="grid grid-cols-2 gap-2">
                          {(
                            [
                              { id: 'width', label: '适应宽度' },
                              { id: 'contain', label: '完整屏幕显示' },
                            ] as Array<{ id: ComicFitMode; label: string }>
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => onUpdateSettings({ ...settings, comicFit: opt.id })}
                              className={`rounded-xl border px-3 py-2 font-medium transition ${
                                fit === opt.id ? 'border-seal bg-seal text-white' : 'hover:bg-white/10'
                              }`}
                              style={fit === opt.id ? undefined : { borderColor: theme.border }}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {drawer === 'export' && (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {(
                      [
                        { fmt: 'cbz', title: 'CBZ 漫画包（推荐）', desc: '无损原图，通用漫画阅读器' },
                        { fmt: 'epub', title: '图文 EPUB 3', desc: '带目录封面的标准电子书' },
                        { fmt: 'html', title: '离线 HTML 画廊', desc: '单文件条漫，浏览器即开' },
                      ] as Array<{ fmt: ExportFormat; title: string; desc: string }>
                    ).map((item) => (
                      <button
                        key={item.fmt}
                        type="button"
                        disabled={exporting !== null}
                        onClick={() => handleExport(item.fmt)}
                        className="flex flex-col items-start rounded-xl border p-3.5 text-left transition hover:border-seal disabled:opacity-50"
                        style={{ borderColor: theme.border }}
                      >
                        <span className="text-sm font-bold">{item.title}</span>
                        <span className="mt-1 text-[11px]" style={{ color: theme.muted }}>
                          {exporting === item.fmt ? '正在打包...' : item.desc}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);
