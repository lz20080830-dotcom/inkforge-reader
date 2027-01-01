import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { resolveThemePalette } from '../lib/themes';
import { resolveReaderFontFamily } from '../lib/fonts';
import type { Annotation, AnnotationColor, ChapterContent, ReaderSettings } from '../types';
import type { SearchResultItem } from './FoliateReader';

const ANNOTATION_BG: Record<AnnotationColor, string> = {
  amber: 'rgba(217, 155, 38, 0.22)',
  jade: 'rgba(45, 138, 104, 0.18)',
  rose: 'rgba(194, 69, 49, 0.16)',
  sky: 'rgba(59, 130, 196, 0.16)',
};

const ANNOTATION_BORDER: Record<AnnotationColor, string> = {
  amber: '#c48a1e',
  jade: '#2d8a68',
  rose: '#c24531',
  sky: '#3b82c4',
};

export interface NativeReaderHandle {
  goToChapter: (index: number, scrollRatio?: number) => void;
  goToFraction: (fraction: number) => void;
  prevPage: () => void;
  nextPage: () => void;
  prevChapter: () => void;
  nextChapter: () => void;
  scrollBy: (deltaY: number) => void;
  search: (query: string) => SearchResultItem[];
}

interface NativeReaderProps {
  chapters: ChapterContent[];
  chapterIndex: number;
  initialScrollRatio?: number;
  highlightQuery?: string;
  annotations?: Annotation[];
  annotationMode?: boolean;
  speakingParagraphIndex?: number | null;
  onParagraphSelect?: (paragraphIndex: number, quote: string, existing?: Annotation) => void;
  settings: ReaderSettings;
  onChapterChange: (index: number, scrollRatio: number, fraction: number) => void;
  onToggleChrome: () => void;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlighted(text: string, query?: string, accent?: string) {
  if (!query || !query.trim()) return text;
  const re = new RegExp(`(${escapeRegExp(query.trim())})`, 'gi');
  const parts = text.split(re);
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={idx}
        style={{
          backgroundColor: `${accent || '#c24531'}33`,
          color: 'inherit',
          borderRadius: 2,
          padding: '0 2px',
        }}
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

export const NativeReader = forwardRef<NativeReaderHandle, NativeReaderProps>(function NativeReader(
  {
    chapters,
    chapterIndex,
    initialScrollRatio = 0,
    highlightQuery,
    annotations,
    annotationMode = false,
    speakingParagraphIndex = null,
    onParagraphSelect,
    settings,
    onChapterChange,
    onToggleChrome,
  },
  ref
) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const paraRefs = useRef<Map<number, HTMLParagraphElement>>(new Map());

  // 仅在挂载/切章/外部跳转时恢复一次滚动位置，严禁被 onScroll 回传值反写导致抖动死循环
  const pendingRestoreRatioRef = useRef<number | null>(initialScrollRatio > 0 ? initialScrollRatio : 0);
  const pendingJumpToLastPageRef = useRef(false);
  const scrollRafRef = useRef<number | null>(null);
  const suppressScrollUntilRef = useRef(0);
  const suppressClickUntilRef = useRef(0);
  const lastChapterRef = useRef<number>(chapterIndex);

  const [viewportSize, setViewportSize] = useState({ width: 390, height: 700 });
  const [pageIndex, setPageIndex] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [turnAnim, setTurnAnim] = useState<{ dir: 'next' | 'prev'; progress: number } | null>(null);

  const dragOffsetRef = useRef(0);
  const animRafRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; time: number; locked: 'none' | 'h' | 'v' }>({
    x: 0,
    y: 0,
    time: 0,
    locked: 'none',
  });

  const safeIndex = Math.max(0, Math.min(Math.max(0, chapters.length - 1), chapterIndex));
  const safeIndexRef = useRef(safeIndex);
  safeIndexRef.current = safeIndex;
  const chapter = chapters[safeIndex];
  const theme = resolveThemePalette(settings);
  const font = resolveReaderFontFamily(settings);
  const fontWeightCss =
    settings.fontWeight === 'bold' ? 700 : settings.fontWeight === 'medium' ? 500 : 400;
  const letterSpacingCss = `${settings.letterSpacing ?? 0}em`;
  const titleAlign = settings.titleAlign || 'left';
  const showFooter = settings.showFooter !== false;
  const tapTurnMode = settings.tapTurnMode || 'standard';
  const totalChapters = Math.max(1, chapters.length);
  const isPaginated = settings.flow === 'paginated';
  const pageTurnMode = settings.pageTurnMode || 'slide';
  const isHighSensitivity = settings.swipeSensitivity !== 'normal';

  const cancelTurnAnim = useCallback(() => {
    if (animRafRef.current !== null) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
    setTurnAnim(null);
  }, []);

  const cancelPendingScroll = useCallback((suppressMs = 180) => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    suppressScrollUntilRef.current = Date.now() + suppressMs;
  }, []);

  const calcFraction = useCallback(
    (idx: number, ratio: number) => {
      return Math.max(0, Math.min(1, (idx + Math.max(0, Math.min(1, ratio))) / totalChapters));
    },
    [totalChapters]
  );

  // 监听章节切换：重置待恢复状态（仅切章时触发，不依赖 initialScrollRatio）
  useEffect(() => {
    if (lastChapterRef.current !== safeIndex) {
      lastChapterRef.current = safeIndex;
      cancelPendingScroll();
      if (pendingRestoreRatioRef.current === null) {
        pendingRestoreRatioRef.current = 0;
      }
      if (!pendingJumpToLastPageRef.current) {
        setPageIndex(0);
      }
    }
  }, [safeIndex, cancelPendingScroll]);

  // 监听分页容器尺寸变化：window.resize 即时同步消除重排延迟，ResizeObserver 经 rAF 节流防 loop 警告
  useEffect(() => {
    if (!isPaginated) return;
    const el = viewportRef.current;
    if (!el) return;
    let rafId: number | null = null;
    const syncSizeNow = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const w = Math.floor(rect.width);
        const h = Math.floor(rect.height);
        setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    const scheduleSize = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        syncSizeNow();
      });
    };
    syncSizeNow();
    const ro = new ResizeObserver(scheduleSize);
    ro.observe(el);
    window.addEventListener('resize', syncSizeNow);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', syncSizeNow);
    };
  }, [isPaginated]);

  // 几何计算：适配横屏矮视口并保证 stride = pageWidth + pageGap === viewportWidth，翻页严丝合缝不露字
  const isShortLandscape = viewportSize.height < 520 && viewportSize.width > viewportSize.height;
  const isMobile = viewportSize.width < 768 && !isShortLandscape;
  const userPadX = Math.max(12, Math.min(48, settings.pagePaddingX ?? 20));
  const padX = isShortLandscape
    ? Math.max(userPadX, Math.floor((viewportSize.width - Math.min(settings.maxWidth, viewportSize.width - userPadX * 2)) / 2))
    : isMobile
      ? userPadX
      : Math.max(userPadX, Math.floor((viewportSize.width - settings.maxWidth) / 2));
  const padTop = isShortLandscape ? 22 : isMobile ? 42 : 52;
  const padBottom = isShortLandscape ? 26 : isMobile ? 42 : 52;
  const pageWidth = Math.max(200, viewportSize.width - padX * 2);
  const pageGap = padX * 2;
  const pageHeight = Math.max(200, viewportSize.height - padTop - padBottom);
  const stride = pageWidth + pageGap;

  // 重新计算分页总页数（章节/字号/行距/缩进/尺寸变化时触发）
  useEffect(() => {
    if (!isPaginated) return;
    const el = columnsRef.current;
    if (!el) return;
    const measure = () => {
      const sw = el.scrollWidth;
      // N 页总跨度为 (N - 1) * stride + pageWidth = N * stride - pageGap
      const pages = Math.max(1, Math.ceil((sw + pageGap - 4) / stride));
      setTotalPages(pages);

      if (pendingJumpToLastPageRef.current) {
        pendingJumpToLastPageRef.current = false;
        pendingRestoreRatioRef.current = null;
        setPageIndex(pages - 1);
        return;
      }

      if (pendingRestoreRatioRef.current !== null) {
        const r = Math.max(0, Math.min(1, pendingRestoreRatioRef.current));
        pendingRestoreRatioRef.current = null;
        const target = Math.min(pages - 1, Math.round(r * Math.max(0, pages - 1)));
        setPageIndex(target);
        return;
      }

      setPageIndex((prev) => Math.max(0, Math.min(pages - 1, prev)));
    };
    let raf2: number | null = null;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(measure);
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
    };
  }, [
    isPaginated,
    safeIndex,
    stride,
    pageHeight,
    settings.fontSize,
    settings.lineHeight,
    settings.font,
    settings.paragraphSpacing,
    settings.indent,
    settings.maxWidth,
    settings.fontWeight,
    settings.letterSpacing,
    settings.pagePaddingX,
    settings.titleAlign,
    settings.customFontId,
    highlightQuery,
  ]);

  // 竖向滚动模式：仅在待恢复标记非空时一次性恢复 scrollTop，彻底消除抖动
  useEffect(() => {
    if (isPaginated) return;
    if (pendingRestoreRatioRef.current === null) return;
    const targetRatio = pendingRestoreRatioRef.current;
    pendingRestoreRatioRef.current = null;
    const el = scrollerRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = targetRatio > 0 ? maxScroll * targetRatio : 0;
    });
  }, [isPaginated, safeIndex]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      if (animRafRef.current !== null) cancelAnimationFrame(animRafRef.current);
    };
  }, []);

  const reportPaginatedProgress = useCallback(
    (idx: number, pIdx: number, pTotal: number) => {
      const ratio = pTotal <= 1 ? 0 : pIdx / (pTotal - 1);
      onChapterChange(idx, ratio, calcFraction(idx, (pIdx + 1) / Math.max(1, pTotal)));
    },
    [calcFraction, onChapterChange]
  );

  const commitPrevPage = useCallback(() => {
    if (pageIndex > 0) {
      const next = pageIndex - 1;
      setPageIndex(next);
      reportPaginatedProgress(safeIndex, next, totalPages);
    } else if (safeIndex > 0) {
      cancelPendingScroll();
      pendingJumpToLastPageRef.current = true;
      onChapterChange(safeIndex - 1, 1, calcFraction(safeIndex - 1, 1));
    }
  }, [pageIndex, safeIndex, totalPages, calcFraction, cancelPendingScroll, onChapterChange, reportPaginatedProgress]);

  const commitNextPage = useCallback(() => {
    if (pageIndex < totalPages - 1) {
      const next = pageIndex + 1;
      setPageIndex(next);
      reportPaginatedProgress(safeIndex, next, totalPages);
    } else if (safeIndex < chapters.length - 1) {
      cancelPendingScroll();
      pendingRestoreRatioRef.current = 0;
      onChapterChange(safeIndex + 1, 0, calcFraction(safeIndex + 1, 0));
    }
  }, [pageIndex, safeIndex, totalPages, chapters.length, calcFraction, cancelPendingScroll, onChapterChange, reportPaginatedProgress]);

  const animateTurn = useCallback(
    (dir: 'next' | 'prev', fromProgress: number, complete: boolean) => {
      cancelTurnAnim();
      const target = complete ? 1 : 0;
      const dist = Math.abs(target - fromProgress);
      if (dist < 0.01) {
        if (complete) {
          if (dir === 'next') commitNextPage();
          else commitPrevPage();
        }
        return;
      }
      const duration = pageTurnMode === 'simulation' ? 300 : 230;
      const startTime = performance.now();
      const step = (now: number) => {
        const rawT = Math.min(1, (now - startTime) / Math.max(90, duration * dist));
        const eased = 1 - Math.pow(1 - rawT, 3);
        const p = fromProgress + (target - fromProgress) * eased;
        setTurnAnim({ dir, progress: Math.max(0, Math.min(1, p)) });
        if (rawT < 1) {
          animRafRef.current = requestAnimationFrame(step);
        } else {
          animRafRef.current = null;
          setTurnAnim(null);
          if (complete) {
            if (dir === 'next') commitNextPage();
            else commitPrevPage();
          }
        }
      };
      setTurnAnim({ dir, progress: fromProgress });
      animRafRef.current = requestAnimationFrame(step);
    },
    [cancelTurnAnim, commitNextPage, commitPrevPage, pageTurnMode]
  );

  const goPrevPage = useCallback(() => {
    if (!isPaginated) {
      if (safeIndex > 0) {
        cancelPendingScroll();
        pendingRestoreRatioRef.current = 0;
        onChapterChange(safeIndex - 1, 0, calcFraction(safeIndex - 1, 0));
      }
      return;
    }
    if (pageIndex === 0 && safeIndex === 0) return;
    if ((pageTurnMode === 'simulation' || pageTurnMode === 'cover') && pageIndex > 0) {
      animateTurn('prev', 0, true);
      return;
    }
    commitPrevPage();
  }, [isPaginated, pageIndex, safeIndex, pageTurnMode, animateTurn, commitPrevPage, calcFraction, cancelPendingScroll, onChapterChange]);

  const goNextPage = useCallback(() => {
    if (!isPaginated) {
      if (safeIndex < chapters.length - 1) {
        cancelPendingScroll();
        pendingRestoreRatioRef.current = 0;
        onChapterChange(safeIndex + 1, 0, calcFraction(safeIndex + 1, 0));
      }
      return;
    }
    if (pageIndex >= totalPages - 1 && safeIndex >= chapters.length - 1) return;
    if ((pageTurnMode === 'simulation' || pageTurnMode === 'cover') && pageIndex < totalPages - 1) {
      animateTurn('next', 0, true);
      return;
    }
    commitNextPage();
  }, [isPaginated, pageIndex, safeIndex, totalPages, chapters.length, pageTurnMode, animateTurn, commitNextPage, calcFraction, cancelPendingScroll, onChapterChange]);

  useImperativeHandle(ref, () => ({
    goToChapter(index, scrollRatio = 0) {
      const clamped = Math.max(0, Math.min(Math.max(0, chapters.length - 1), index));
      cancelPendingScroll();
      setIsDragging(false);
      setDragOffset(0);
      pendingJumpToLastPageRef.current = false;
      pendingRestoreRatioRef.current = scrollRatio;
      if (clamped === safeIndexRef.current) {
        if (isPaginated) {
          const target = Math.min(totalPages - 1, Math.round(scrollRatio * Math.max(0, totalPages - 1)));
          pendingRestoreRatioRef.current = null;
          setPageIndex(target);
        } else if (scrollerRef.current) {
          pendingRestoreRatioRef.current = null;
          const maxScroll = Math.max(0, scrollerRef.current.scrollHeight - scrollerRef.current.clientHeight);
          scrollerRef.current.scrollTop = maxScroll * scrollRatio;
        }
      } else if (isPaginated) {
        setPageIndex(0);
      }
      onChapterChange(clamped, scrollRatio, calcFraction(clamped, scrollRatio));
    },
    goToFraction(fraction) {
      const f = Math.max(0, Math.min(0.9999, fraction));
      const idx = Math.min(Math.max(0, chapters.length - 1), Math.floor(f * totalChapters));
      const ratio = f * totalChapters - idx;
      cancelPendingScroll();
      setIsDragging(false);
      setDragOffset(0);
      pendingJumpToLastPageRef.current = false;
      pendingRestoreRatioRef.current = ratio;
      if (idx === safeIndexRef.current && isPaginated) {
        const target = Math.min(totalPages - 1, Math.round(ratio * Math.max(0, totalPages - 1)));
        pendingRestoreRatioRef.current = null;
        setPageIndex(target);
      } else if (idx === safeIndexRef.current && scrollerRef.current) {
        pendingRestoreRatioRef.current = null;
        const maxScroll = Math.max(0, scrollerRef.current.scrollHeight - scrollerRef.current.clientHeight);
        scrollerRef.current.scrollTop = maxScroll * ratio;
      } else if (isPaginated) {
        setPageIndex(0);
      }
      onChapterChange(idx, ratio, f);
    },
    prevPage: goPrevPage,
    nextPage: goNextPage,
    prevChapter() {
      if (safeIndexRef.current > 0) {
        const target = safeIndexRef.current - 1;
        cancelPendingScroll();
        pendingJumpToLastPageRef.current = false;
        pendingRestoreRatioRef.current = 0;
        if (isPaginated) setPageIndex(0);
        onChapterChange(target, 0, calcFraction(target, 0));
      }
    },
    nextChapter() {
      if (safeIndexRef.current < chapters.length - 1) {
        const target = safeIndexRef.current + 1;
        cancelPendingScroll();
        pendingJumpToLastPageRef.current = false;
        pendingRestoreRatioRef.current = 0;
        if (isPaginated) setPageIndex(0);
        onChapterChange(target, 0, calcFraction(target, 0));
      }
    },
    scrollBy(deltaY: number) {
      if (!isPaginated && scrollerRef.current) {
        scrollerRef.current.scrollTop += deltaY;
      }
    },
    search(query: string) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const out: SearchResultItem[] = [];
      let count = 0;
      for (let arrayIdx = 0; arrayIdx < chapters.length; arrayIdx++) {
        const ch = chapters[arrayIdx];
        for (const p of ch.paragraphs) {
          const pos = p.toLowerCase().indexOf(q);
          if (pos === -1) continue;
          const start = Math.max(0, pos - 18);
          const end = Math.min(p.length, pos + q.length + 28);
          out.push({
            id: `ns-${count++}`,
            label: ch.title,
            excerpt: `${start > 0 ? '…' : ''}${p.slice(start, end)}${end < p.length ? '…' : ''}`,
            target: String(arrayIdx),
          });
          if (out.length >= 120) return out;
        }
      }
      return out;
    },
  }));

  // 竖向滚动 rAF 节流上报进度，完全不干预原生惯性滚动（屏蔽切章瞬间的旧滚动回调）
  const handleScroll = () => {
    if (Date.now() < suppressScrollUntilRef.current) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (Date.now() < suppressScrollUntilRef.current) return;
      const el = scrollerRef.current;
      if (!el) return;
      const currentIdx = safeIndexRef.current;
      const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
      const ratio = el.scrollHeight <= el.clientHeight ? 0 : Math.min(1, el.scrollTop / maxScroll);
      onChapterChange(currentIdx, ratio, calcFraction(currentIdx, ratio));
    });
  };

  // 横向翻页触摸手势（实时 ref 位移防快速轻滑丢失，横竖屏统一固定像素阈值）
  const handleTouchStart = (e: React.TouchEvent) => {
    if (!isPaginated || e.touches.length !== 1) return;
    cancelTurnAnim();
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY, time: Date.now(), locked: 'none' };
    dragOffsetRef.current = 0;
    setIsDragging(true);
    setDragOffset(0);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isPaginated || !isDragging || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    if (touchStartRef.current.locked === 'none') {
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        touchStartRef.current.locked = Math.abs(dx) >= Math.abs(dy) * 0.55 ? 'h' : 'v';
      }
    }
    if (touchStartRef.current.locked === 'h') {
      const atStart = pageIndex === 0 && safeIndex === 0 && dx > 0;
      const atEnd = pageIndex >= totalPages - 1 && safeIndex >= chapters.length - 1 && dx < 0;
      const nextOff = atStart || atEnd ? dx * 0.25 : dx;
      dragOffsetRef.current = nextOff;
      setDragOffset(nextOff);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!isPaginated) return;
    const t = e.changedTouches[0];
    const rawDx = t ? t.clientX - touchStartRef.current.x : dragOffsetRef.current;
    const rawDy = t ? t.clientY - touchStartRef.current.y : 0;
    const elapsed = Math.max(1, Date.now() - touchStartRef.current.time);
    const wasLockedH =
      touchStartRef.current.locked === 'h' ||
      (touchStartRef.current.locked === 'none' && Math.abs(rawDx) >= 10 && Math.abs(rawDx) >= Math.abs(rawDy) * 0.9);
    const offset = dragOffsetRef.current !== 0 ? dragOffsetRef.current : rawDx;

    dragOffsetRef.current = 0;
    setIsDragging(false);
    setDragOffset(0);

    if (wasLockedH && Math.abs(offset) > 6) {
      suppressClickUntilRef.current = Date.now() + 340;
      // 固定像素阈值：横竖屏同样轻滑即翻，绝不随横屏变宽拉长滑动距离
      const threshold = isHighSensitivity ? 18 : 32;
      const isQuickFlick = isHighSensitivity
        ? Math.abs(offset) >= 10 && elapsed < 320
        : Math.abs(offset) >= 18 && elapsed < 260;
      const shouldTurnNext = offset < -threshold || (offset < 0 && isQuickFlick);
      const shouldTurnPrev = offset > threshold || (offset > 0 && isQuickFlick);
      const dragRatio = Math.min(0.95, Math.abs(offset) / Math.max(1, viewportSize.width));

      if (pageTurnMode === 'simulation' || pageTurnMode === 'cover') {
        if (shouldTurnNext) {
          if (pageIndex < totalPages - 1) animateTurn('next', dragRatio, true);
          else if (safeIndex < chapters.length - 1) commitNextPage();
        } else if (shouldTurnPrev) {
          if (pageIndex > 0) animateTurn('prev', dragRatio, true);
          else if (safeIndex > 0) commitPrevPage();
        } else if (offset < 0 && pageIndex < totalPages - 1) {
          animateTurn('next', dragRatio, false);
        } else if (offset > 0 && pageIndex > 0) {
          animateTurn('prev', dragRatio, false);
        }
        return;
      }

      if (shouldTurnNext) commitNextPage();
      else if (shouldTurnPrev) commitPrevPage();
    }
  };

  const handlePaginatedClick = (e: React.MouseEvent) => {
    if (Date.now() < suppressClickUntilRef.current) return;
    if (annotationMode) {
      const pEl = (e.target as HTMLElement | null)?.closest('p[data-para-idx]');
      if (pEl && chapter) {
        const idx = Number(pEl.getAttribute('data-para-idx'));
        if (Number.isInteger(idx) && idx >= 0 && idx < chapter.paragraphs.length) {
          onParagraphSelect?.(idx, chapter.paragraphs[idx], chapterAnnotationMap.get(idx));
        }
      }
      return;
    }
    const sel = window.getSelection()?.toString();
    if (sel && sel.trim().length > 0) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    if (tapTurnMode === 'full-next') {
      if (relX > 0.36 && relX < 0.64) {
        onToggleChrome();
      } else {
        goNextPage();
      }
      return;
    }
    if (relX < 0.28) {
      goPrevPage();
    } else if (relX > 0.72) {
      goNextPage();
    } else {
      onToggleChrome();
    }
  };

  const chapterWordText = useMemo(
    () => (chapter ? `${chapter.wordCount.toLocaleString()} 字` : ''),
    [chapter]
  );

  const chapterAnnotationMap = useMemo(() => {
    const map = new Map<number, Annotation>();
    if (!annotations) return map;
    for (const a of annotations) {
      if (a.chapterIndex === safeIndex) {
        map.set(a.paragraphIndex, a);
      }
    }
    return map;
  }, [annotations, safeIndex]);

  // TTS 朗读时在滚动模式下自动平滑跟随当前段落
  useEffect(() => {
    if (isPaginated || speakingParagraphIndex === null || speakingParagraphIndex === undefined) return;
    const node = paraRefs.current.get(speakingParagraphIndex);
    if (node) {
      node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [isPaginated, speakingParagraphIndex, safeIndex]);

  if (!chapter) {
    return (
      <div
        className="flex h-full items-center justify-center text-sm"
        style={{ backgroundColor: theme.bg, color: theme.muted }}
      >
        暂无可阅读的章节内容
      </div>
    );
  }

  // 模式一：横向左右分页（支持 仿真卷页 / 覆盖 / 平移 / 无动画 4 种模式）
  if (isPaginated) {
    const chapterBodyNodes = (
      <>
        <h1
          className="border-b font-bold leading-snug"
          style={{
            fontSize: '1.4em',
            marginTop: '0.2em',
            marginBottom: '0.8em',
            paddingBottom: '0.45em',
            borderColor: theme.border,
            textAlign: titleAlign,
            breakAfter: 'avoid',
            pageBreakAfter: 'avoid',
          }}
        >
          {chapter.title}
        </h1>

        {chapter.paragraphs.map((p, i) => {
          const ann = chapterAnnotationMap.get(i);
          const isSpeaking = speakingParagraphIndex === i;
          return (
            <p
              key={i}
              data-para-idx={i}
              onClick={
                annotationMode
                  ? (e) => {
                      e.stopPropagation();
                      onParagraphSelect?.(i, p, ann);
                    }
                  : undefined
              }
              onDoubleClick={
                onParagraphSelect
                  ? (e) => {
                      e.stopPropagation();
                      onParagraphSelect(i, p, ann);
                    }
                  : undefined
              }
              className={`text-justify break-words rounded-md transition-colors ${
                annotationMode ? 'cursor-pointer hover:ring-1 hover:ring-[#c24531]/40' : ''
              }`}
              style={{
                marginTop: `${settings.paragraphSpacing}em`,
                marginBottom: `${settings.paragraphSpacing}em`,
                textIndent: settings.indent ? '2em' : 0,
                backgroundColor: isSpeaking
                  ? `${theme.accent}1a`
                  : ann
                    ? ANNOTATION_BG[ann.color]
                    : undefined,
                boxShadow: isSpeaking
                  ? `inset 3px 0 0 ${theme.accent}`
                  : ann
                    ? `inset 2px 0 0 ${ANNOTATION_BORDER[ann.color]}`
                    : undefined,
                paddingLeft: isSpeaking || ann ? '0.35em' : undefined,
                paddingRight: isSpeaking || ann ? '0.25em' : undefined,
              }}
            >
              {renderHighlighted(p, highlightQuery, theme.accent)}
              {ann && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onParagraphSelect?.(i, p, ann);
                  }}
                  title={ann.note || '查看批注'}
                  className="ml-1 inline-flex items-center rounded px-1 py-0.5 align-middle font-sans text-[10px] font-medium"
                  style={{
                    backgroundColor: `${ANNOTATION_BORDER[ann.color]}24`,
                    color: ANNOTATION_BORDER[ann.color],
                    textIndent: 0,
                  }}
                >
                  {ann.note ? '注' : '标'}
                </button>
              )}
            </p>
          );
        })}

        <div
          className="mt-8 pt-4 text-center font-sans text-xs opacity-50"
          style={{ color: theme.muted, breakInside: 'avoid' }}
        >
          — {chapter.title} 完 · 轻滑继续下一章 —
        </div>
      </>
    );

    const renderPageLayer = (
      pIdx: number,
      opts?: { attachMeasureRef?: boolean; transformX?: number; transitionCss?: string }
    ) => (
      <div
        className="h-full w-full overflow-hidden"
        style={{
          backgroundColor: theme.bg,
          paddingLeft: `${padX}px`,
          paddingRight: `${padX}px`,
          paddingTop: `${padTop}px`,
          paddingBottom: `${padBottom}px`,
        }}
      >
        <div
          ref={opts?.attachMeasureRef ? columnsRef : undefined}
          style={{
            height: `${pageHeight}px`,
            width: `${pageWidth}px`,
            columnWidth: `${pageWidth}px`,
            columnGap: `${pageGap}px`,
            columnFill: 'auto',
            fontFamily: font,
            fontSize: `${settings.fontSize}px`,
            fontWeight: fontWeightCss,
            letterSpacing: letterSpacingCss,
            lineHeight: settings.lineHeight,
            transform: `translate3d(${opts?.transformX ?? -pIdx * stride}px, 0, 0)`,
            transition: opts?.transitionCss ?? 'none',
            willChange: 'transform',
            boxSizing: 'border-box',
            overflowWrap: 'break-word',
          }}
        >
          {chapterBodyNodes}
        </div>
      </div>
    );

    // 计算当前是否处于仿真 / 覆盖翻页过渡中
    const vw = Math.max(1, viewportSize.width);
    const liveDragDir: 'next' | 'prev' | null =
      (pageTurnMode === 'simulation' || pageTurnMode === 'cover') && isDragging && Math.abs(dragOffset) > 1
        ? dragOffset < 0
          ? 'next'
          : 'prev'
        : null;
    const activeTransition: { dir: 'next' | 'prev'; progress: number } | null = turnAnim
      ? turnAnim
      : liveDragDir &&
          ((liveDragDir === 'next' && pageIndex < totalPages - 1) ||
            (liveDragDir === 'prev' && pageIndex > 0))
        ? { dir: liveDragDir, progress: Math.min(0.98, Math.abs(dragOffset) / vw) }
        : null;

    const isSimCurl = pageTurnMode === 'simulation' && activeTransition !== null;
    const isCoverMove = pageTurnMode === 'cover' && activeTransition !== null;
    const simProgress = activeTransition?.progress ?? 0;
    const foldX = activeTransition?.dir === 'next' ? vw * (1 - simProgress) : vw * simProgress;
    const curlWidth = Math.max(18, Math.sin(simProgress * Math.PI) * Math.min(68, vw * 0.16));

    return (
      <div
        ref={viewportRef}
        onClick={handlePaginatedClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        className="relative h-full w-full select-none overflow-hidden"
        style={{
          backgroundColor: theme.bg,
          color: theme.text,
          touchAction: 'none',
        }}
      >
        {/* 静态/主测量层：始终保留 columnsRef 精确测算总页数 */}
        <div key={`pg-${safeIndex}`} className="absolute inset-0">
          {renderPageLayer(pageIndex, {
            attachMeasureRef: true,
            transformX:
              pageTurnMode === 'slide'
                ? -pageIndex * stride + dragOffset
                : pageTurnMode === 'none'
                  ? -pageIndex * stride
                  : -pageIndex * stride,
            transitionCss:
              pageTurnMode === 'slide' && !isDragging
                ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
                : 'none',
          })}
        </div>

        {/* 仿真卷页翻页双层与拟真纸背折脊阴影 */}
        {isSimCurl && activeTransition && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {/* 底层：目标翻出页（翻下一页在底；翻上一页则当前页在底） */}
            {activeTransition.dir === 'next' && (
              <div className="absolute inset-0">
                {renderPageLayer(Math.min(totalPages - 1, pageIndex + 1))}
                <div
                  className="absolute inset-0"
                  style={{
                    backgroundColor: '#000',
                    opacity: Math.max(0, (1 - simProgress) * 0.18),
                  }}
                />
              </div>
            )}

            {/* 顶层：正在被揭开/掀起的页面（按 foldX 动态裁剪，字体保持原生矢量锐度） */}
            <div
              className="absolute inset-0"
              style={{
                clipPath: `inset(0 ${Math.max(0, vw - foldX)}px 0 0)`,
              }}
            >
              {activeTransition.dir === 'next'
                ? renderPageLayer(pageIndex)
                : renderPageLayer(Math.max(0, pageIndex - 1))}
            </div>

            {/* 纸背卷曲折痕带 + 内外双侧投影 */}
            <div
              className="absolute inset-y-0"
              style={{
                left: `${Math.max(-curlWidth, foldX - curlWidth)}px`,
                width: `${curlWidth}px`,
                background:
                  theme.isDark
                    ? 'linear-gradient(90deg, rgba(10,12,16,0.18) 0%, rgba(58,64,78,0.88) 45%, rgba(78,86,104,0.96) 72%, rgba(28,32,40,0.95) 100%)'
                    : `linear-gradient(90deg, rgba(0,0,0,0.14) 0%, ${theme.surface} 42%, #ffffffd8 74%, rgba(0,0,0,0.16) 100%)`,
                boxShadow:
                  '8px 0 22px rgba(0,0,0,0.22), -6px 0 14px rgba(0,0,0,0.12)',
              }}
            />
            <div
              className="absolute inset-y-0 w-px"
              style={{
                left: `${foldX}px`,
                backgroundColor: theme.isDark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.18)',
              }}
            />
          </div>
        )}

        {/* 覆盖翻页双层 + 柔和页边落影 */}
        {isCoverMove && activeTransition && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {activeTransition.dir === 'next' ? (
              <>
                <div className="absolute inset-0">
                  {renderPageLayer(Math.min(totalPages - 1, pageIndex + 1))}
                </div>
                <div
                  className="absolute inset-0"
                  style={{
                    transform: `translate3d(${-simProgress * vw}px, 0, 0)`,
                    boxShadow: '12px 0 28px rgba(0,0,0,0.22)',
                  }}
                >
                  {renderPageLayer(pageIndex)}
                </div>
              </>
            ) : (
              <div
                className="absolute inset-0"
                style={{
                  transform: `translate3d(${-(1 - simProgress) * vw}px, 0, 0)`,
                  boxShadow: '12px 0 28px rgba(0,0,0,0.22)',
                }}
              >
                {renderPageLayer(Math.max(0, pageIndex - 1))}
              </div>
            )}
          </div>
        )}

        {/* 分页右下微弱页码指示 */}
        {showFooter && (
          <div
            className="pointer-events-none absolute bottom-1.5 left-5 right-5 flex items-center justify-between font-mono text-[10px] opacity-40"
            style={{ color: theme.muted }}
          >
            <span>{safeIndex + 1}/{chapters.length}</span>
            <span>第 {pageIndex + 1}/{totalPages} 页</span>
          </div>
        )}
      </div>
    );
  }

  // 模式二：无抖动原生惯性上下滚动模式
  return (
    <div
      ref={scrollerRef}
      onScroll={handleScroll}
      onClick={() => {
        const sel = window.getSelection()?.toString();
        if (sel && sel.trim().length > 0) return;
        onToggleChrome();
      }}
      className="h-full w-full overflow-y-auto scrollbar-thin"
      style={{
        backgroundColor: theme.bg,
        color: theme.text,
        WebkitOverflowScrolling: 'touch',
        overscrollBehaviorY: 'contain',
      }}
    >
      <article
        className="mx-auto py-14 md:py-20"
        style={{
          maxWidth: `${settings.maxWidth}px`,
          paddingLeft: `${userPadX}px`,
          paddingRight: `${userPadX}px`,
          fontFamily: font,
          fontSize: `${settings.fontSize}px`,
          fontWeight: fontWeightCss,
          letterSpacing: letterSpacingCss,
          lineHeight: settings.lineHeight,
        }}
      >
        <h1
          className="mb-7 border-b pb-4 text-[1.45em] font-bold leading-snug"
          style={{ borderColor: theme.border, textAlign: titleAlign }}
        >
          {chapter.title}
        </h1>

        <div className="space-y-0">
          {chapter.paragraphs.map((p, i) => {
            const ann = chapterAnnotationMap.get(i);
            const isSpeaking = speakingParagraphIndex === i;
            return (
              <p
                key={i}
                data-para-idx={i}
                ref={(el) => {
                  if (el) paraRefs.current.set(i, el);
                  else paraRefs.current.delete(i);
                }}
                onClick={
                  annotationMode
                    ? (e) => {
                        e.stopPropagation();
                        onParagraphSelect?.(i, p, ann);
                      }
                    : undefined
                }
                onDoubleClick={
                  onParagraphSelect
                    ? (e) => {
                        e.stopPropagation();
                        onParagraphSelect(i, p, ann);
                      }
                    : undefined
                }
                className={`text-justify break-words rounded-lg transition-colors ${
                  annotationMode ? 'cursor-pointer hover:ring-1 hover:ring-[#c24531]/40' : ''
                }`}
                style={{
                  marginTop: `${settings.paragraphSpacing}em`,
                  marginBottom: `${settings.paragraphSpacing}em`,
                  textIndent: settings.indent ? '2em' : 0,
                  backgroundColor: isSpeaking
                    ? `${theme.accent}1a`
                    : ann
                      ? ANNOTATION_BG[ann.color]
                      : undefined,
                  boxShadow: isSpeaking
                    ? `inset 3px 0 0 ${theme.accent}`
                    : ann
                      ? `inset 2px 0 0 ${ANNOTATION_BORDER[ann.color]}`
                      : undefined,
                  paddingLeft: isSpeaking || ann ? '0.45em' : undefined,
                  paddingRight: isSpeaking || ann ? '0.35em' : undefined,
                }}
              >
                {renderHighlighted(p, highlightQuery, theme.accent)}
                {ann && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onParagraphSelect?.(i, p, ann);
                    }}
                    title={ann.note || '查看批注'}
                    className="ml-1.5 inline-flex items-center rounded px-1.5 py-0.5 align-middle font-sans text-[10px] font-medium"
                    style={{
                      backgroundColor: `${ANNOTATION_BORDER[ann.color]}24`,
                      color: ANNOTATION_BORDER[ann.color],
                      textIndent: 0,
                    }}
                  >
                    {ann.note ? '注' : '标'}
                  </button>
                )}
              </p>
            );
          })}
        </div>

        <div
          className="mt-14 flex items-center justify-between gap-4 border-t pt-6 text-sm"
          style={{ borderColor: theme.border, color: theme.muted }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={safeIndex === 0}
            onClick={() => {
              pendingRestoreRatioRef.current = 0;
              onChapterChange(safeIndex - 1, 0, calcFraction(safeIndex - 1, 0));
            }}
            className="rounded-xl border px-4 py-2 transition disabled:opacity-40"
            style={{ borderColor: theme.border, color: theme.text }}
          >
            上一章
          </button>
          <span className="text-xs">
            {safeIndex + 1} / {chapters.length} · {chapterWordText}
          </span>
          <button
            type="button"
            disabled={safeIndex >= chapters.length - 1}
            onClick={() => {
              pendingRestoreRatioRef.current = 0;
              onChapterChange(safeIndex + 1, 0, calcFraction(safeIndex + 1, 0));
            }}
            className="rounded-xl border px-4 py-2 transition disabled:opacity-40"
            style={{ borderColor: theme.border, color: theme.text }}
          >
            下一章
          </button>
        </div>
      </article>
    </div>
  );
});
