import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type {
  FoliateRelocateDetail,
  FoliateSearchYield,
  FoliateTocItem,
  FoliateViewElement,
} from 'foliate-js/view.js';
import { resolveThemePalette } from '../lib/themes';
import { getFoliateCustomFontCss, resolveReaderFontFamily } from '../lib/fonts';
import type { ReaderSettings } from '../types';

export interface SearchResultItem {
  id: string;
  label: string;
  excerpt: string;
  target: string; // cfi 或 chapterIndex
}

export interface FoliateReaderHandle {
  goTo: (target: string | number) => Promise<void>;
  goToFraction: (fraction: number) => Promise<void>;
  prev: () => Promise<void>;
  next: () => Promise<void>;
  search: (query: string) => Promise<SearchResultItem[]>;
  clearSearch: () => void;
}

interface FoliateReaderProps {
  epubBlob: Blob;
  bookTitle: string;
  sourceFileName?: string;
  initialCfi?: string;
  initialChapterIndex?: number;
  initialFraction?: number;
  settings: ReaderSettings;
  onTocLoaded: (toc: FoliateTocItem[]) => void;
  onRelocate: (info: { fraction: number; cfi?: string; chapterTitle?: string; index?: number }) => void;
  onToggleChrome: () => void;
  onFallbackToNative: (reason: string) => void;
}

function buildFoliateCss(settings: ReaderSettings): string {
  const theme = resolveThemePalette(settings);
  const font = resolveReaderFontFamily(settings);
  const customFontFace = getFoliateCustomFontCss(settings);
  const fontWeight =
    settings.fontWeight === 'bold' ? 700 : settings.fontWeight === 'medium' ? 500 : 400;
  const letterSpacing = `${settings.letterSpacing ?? 0}em`;
  const titleAlign = settings.titleAlign || 'left';
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    ${customFontFace}
    html, body {
      background: ${theme.bg} !important;
      color: ${theme.text} !important;
      font-family: ${font} !important;
      font-size: ${settings.fontSize}px !important;
      font-weight: ${fontWeight} !important;
      letter-spacing: ${letterSpacing} !important;
      line-height: ${settings.lineHeight} !important;
      padding-left: 0 !important;
      padding-right: 0 !important;
      text-rendering: optimizeLegibility;
      -webkit-font-smoothing: antialiased;
    }
    p, li, dd, blockquote {
      font-family: ${font} !important;
      font-size: 1em !important;
      font-weight: ${fontWeight} !important;
      letter-spacing: ${letterSpacing} !important;
      line-height: ${settings.lineHeight} !important;
      margin-top: ${settings.paragraphSpacing}em !important;
      margin-bottom: ${settings.paragraphSpacing}em !important;
      text-indent: ${settings.indent ? '2em' : '0'} !important;
      text-align: justify !important;
      word-break: break-word !important;
      color: ${theme.text} !important;
    }
    h1, h2, h3, h4 {
      color: ${theme.text} !important;
      font-family: ${font} !important;
      text-indent: 0 !important;
      text-align: ${titleAlign} !important;
      line-height: 1.4 !important;
    }
    h1.chapter-title {
      border-bottom-color: ${theme.border} !important;
      margin-top: 0.6em !important;
      margin-bottom: 0.8em !important;
    }
    a:link, a:visited {
      color: ${theme.accent} !important;
    }
    img {
      max-width: 100% !important;
      height: auto !important;
    }
  `;
}

function applyRendererAttributes(view: FoliateViewElement, settings: ReaderSettings) {
  if (!view.renderer || !view.renderer.isConnected) return;
  const isShortLandscape = window.innerHeight < 520 && window.innerWidth > window.innerHeight;
  const isMobile = window.innerWidth < 768 || isShortLandscape;
  view.renderer.setAttribute('flow', settings.flow);
  view.renderer.setAttribute(
    'max-inline-size',
    isMobile ? `${Math.max(settings.maxWidth, window.innerWidth)}px` : `${settings.maxWidth}px`
  );
  view.renderer.setAttribute('max-block-size', '2000px');
  view.renderer.setAttribute(
    'max-column-count',
    settings.flow === 'paginated' && !isShortLandscape && window.innerWidth >= 1120 ? '2' : '1'
  );
  // paginator.js 内部期望带单位的 CSS 长度/百分比值（如 18px、4%）
  const userMargin = Math.max(12, Math.min(48, settings.pagePaddingX ?? 20));
  view.renderer.setAttribute('margin', isShortLandscape ? `${Math.min(userMargin, 20)}px` : isMobile ? `${userMargin}px` : `${Math.max(userMargin, 40)}px`);
  view.renderer.setAttribute('gap', isShortLandscape ? '3%' : isMobile ? '4%' : '6%');
  view.renderer.setStyles?.(buildFoliateCss(settings));
}

export const FoliateReader = forwardRef<FoliateReaderHandle, FoliateReaderProps>(function FoliateReader(
  {
    epubBlob,
    bookTitle,
    sourceFileName,
    initialCfi,
    initialChapterIndex,
    initialFraction,
    settings,
    onTocLoaded,
    onRelocate,
    onToggleChrome,
    onFallbackToNative,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewElement | null>(null);
  const settingsRef = useRef(settings);
  const callbacksRef = useRef({ onTocLoaded, onRelocate, onToggleChrome, onFallbackToNative });
  const swipeRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const suppressClickUntilRef = useRef(0);
  const [loading, setLoading] = useState(true);

  settingsRef.current = settings;
  callbacksRef.current = { onTocLoaded, onRelocate, onToggleChrome, onFallbackToNative };

  useImperativeHandle(ref, () => ({
    async goTo(target) {
      if (!viewRef.current) return;
      if (typeof target === 'string' && target.startsWith('epubcfi(')) {
        await viewRef.current.select(target);
      } else {
        await viewRef.current.goTo(target);
      }
    },
    async goToFraction(fraction) {
      await viewRef.current?.goToFraction(Math.max(0, Math.min(1, fraction)));
    },
    async prev() {
      await viewRef.current?.goLeft();
    },
    async next() {
      await viewRef.current?.goRight();
    },
    async search(query: string) {
      const view = viewRef.current;
      const trimmed = query.trim();
      if (!view || !trimmed) return [];
      const collected: SearchResultItem[] = [];
      let counter = 0;
      for await (const item of view.search({ query: trimmed }) as AsyncGenerator<FoliateSearchYield | 'done'>) {
        if (item === 'done') break;
        if (item.subitems && item.subitems.length > 0) {
          for (const sub of item.subitems) {
            collected.push({
              id: `fs-${counter++}`,
              label: item.label || '正文',
              excerpt: `${sub.excerpt.pre}${sub.excerpt.match}${sub.excerpt.post}`,
              target: sub.cfi,
            });
            if (collected.length >= 120) return collected;
          }
        }
      }
      return collected;
    },
    clearSearch() {
      viewRef.current?.clearSearch();
    },
  }));

  useEffect(() => {
    let disposed = false;
    let currentView: FoliateViewElement | null = null;

    const mount = async () => {
      setLoading(true);
      try {
        await import('foliate-js/view.js');
        if (disposed || !containerRef.current) return;

        containerRef.current.innerHTML = '';
        const view = document.createElement('foliate-view') as FoliateViewElement;
        currentView = view;
        viewRef.current = view;
        containerRef.current.appendChild(view);

        const hasKnownExt = Boolean(sourceFileName && /\.(epub|mobi|azw3|kf8|fb2)$/i.test(sourceFileName));
        const safeName = hasKnownExt
          ? sourceFileName!.replace(/[\\/:*?"<>|]/g, '_')
          : `${bookTitle.replace(/[\\/:*?"<>|]/g, '_') || 'book'}.epub`;
        const fileMime =
          epubBlob.type ||
          (safeName.toLowerCase().endsWith('.fb2')
            ? 'application/x-fictionbook+xml'
            : safeName.toLowerCase().endsWith('.epub')
              ? 'application/epub+zip'
              : 'application/x-mobipocket-ebook');
        const file = new File([epubBlob], safeName, { type: fileMime });
        await view.open(file);
        if (disposed) {
          view.close();
          return;
        }

        applyRendererAttributes(view, settingsRef.current);

        let suppressingInitialRelocate = Boolean(
          !initialCfi &&
            ((typeof initialChapterIndex === 'number' && initialChapterIndex > 0) ||
              (typeof initialFraction === 'number' && initialFraction > 0.005))
        );

        view.addEventListener('relocate', (ev) => {
          if (suppressingInitialRelocate) return;
          const detail = (ev as CustomEvent<FoliateRelocateDetail>).detail;
          callbacksRef.current.onRelocate({
            fraction: typeof detail.fraction === 'number' ? detail.fraction : 0,
            cfi: detail.cfi,
            chapterTitle: detail.tocItem?.label,
            index: detail.index,
          });
        });

        view.addEventListener('load', (ev) => {
          const detail = (ev as CustomEvent<{ doc: Document }>).detail;
          const doc = detail?.doc;
          if (!doc) return;
          doc.addEventListener('keydown', (ke: KeyboardEvent) => {
            if (ke.key === 'ArrowLeft' || ke.key === 'PageUp') {
              ke.preventDefault();
              view.goLeft();
            } else if (ke.key === 'ArrowRight' || ke.key === 'PageDown' || ke.key === ' ') {
              ke.preventDefault();
              view.goRight();
            }
          });
          // 在 iframe 文档内注入高灵敏度固定像素阈值横滑手势，彻底解决横屏需滑半屏才能翻页的问题
          doc.addEventListener(
            'touchstart',
            (te: TouchEvent) => {
              if (settingsRef.current.flow !== 'paginated' || te.touches.length !== 1) return;
              const t = te.touches[0];
              swipeRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
            },
            { passive: true }
          );
          doc.addEventListener(
            'touchend',
            (te: TouchEvent) => {
              const start = swipeRef.current;
              swipeRef.current = null;
              if (!start || settingsRef.current.flow !== 'paginated') return;
              const t = te.changedTouches[0];
              if (!t) return;
              const dx = t.clientX - start.x;
              const dy = t.clientY - start.y;
              const elapsed = Math.max(1, Date.now() - start.time);
              const highSens = settingsRef.current.swipeSensitivity !== 'normal';
              const threshold = highSens ? 20 : 34;
              const isQuickFlick = highSens && Math.abs(dx) >= 12 && elapsed < 320;
              if (Math.abs(dx) > Math.abs(dy) * 1.1 && (Math.abs(dx) >= threshold || isQuickFlick)) {
                suppressClickUntilRef.current = Date.now() + 320;
                if (dx < 0) view.goRight();
                else view.goLeft();
              }
            },
            { passive: true }
          );
          doc.addEventListener('click', (ce: MouseEvent) => {
            if (Date.now() < suppressClickUntilRef.current) return;
            // 若用户选中文本则不触发翻页/工具栏切换
            const sel = doc.getSelection()?.toString();
            if (sel && sel.trim().length > 0) return;
            const win = doc.defaultView;
            if (!win || settingsRef.current.flow !== 'paginated') {
              callbacksRef.current.onToggleChrome();
              return;
            }
            const x = ce.clientX;
            const w = win.innerWidth || window.innerWidth;
            if (settingsRef.current.tapTurnMode === 'full-next') {
              if (x > w * 0.36 && x < w * 0.64) callbacksRef.current.onToggleChrome();
              else view.goRight();
              return;
            }
            if (x < w * 0.25) {
              view.goLeft();
            } else if (x > w * 0.75) {
              view.goRight();
            } else {
              callbacksRef.current.onToggleChrome();
            }
          });
        });

        const toc = view.book?.toc || [];
        callbacksRef.current.onTocLoaded(toc);

        if (initialCfi) {
          await view.init({
            lastLocation: initialCfi,
            showTextStart: false,
          });
        } else if (suppressingInitialRelocate) {
          await view.init({ showTextStart: false });
          let restored = false;
          if (typeof initialChapterIndex === 'number' && initialChapterIndex > 0) {
            const tocHref = toc[initialChapterIndex]?.href;
            if (tocHref) {
              try {
                await view.goTo(tocHref);
                restored = true;
              } catch {
                // 回退到按比例跳转
              }
            }
            if (!restored) {
              try {
                await view.goTo(initialChapterIndex + 1);
                restored = true;
              } catch {
                // 回退到按比例跳转
              }
            }
          }
          if (!restored && typeof initialFraction === 'number' && initialFraction > 0) {
            try {
              await view.goToFraction(Math.max(0, Math.min(0.999, initialFraction)));
            } catch {
              // 忽略
            }
          }
          suppressingInitialRelocate = false;
        } else {
          await view.init({
            showTextStart: true,
          });
        }

        if (!disposed) {
          setLoading(false);
        }
      } catch (err) {
        if (!disposed) {
          const msg = err instanceof Error ? err.message : String(err);
          callbacksRef.current.onFallbackToNative(`Foliate 引擎打开失败，已自动切换原生阅读器（${msg}）`);
        }
      }
    };

    mount();

    return () => {
      disposed = true;
      if (currentView) {
        try {
          currentView.close();
          currentView.remove();
        } catch {
          // 忽略销毁时异常
        }
      }
      viewRef.current = null;
    };
    // 仅在切换书籍/EPUB 时重建实例
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epubBlob, bookTitle]);

  // 动态响应主题、字体、字号、行距、版心、翻页模式变化
  useEffect(() => {
    if (viewRef.current) {
      applyRendererAttributes(viewRef.current, settings);
    }
  }, [settings]);

  // 动态响应窗口尺寸变化（桌面端与窄屏缩放时重算栏数与边距）
  useEffect(() => {
    let timer: number | null = null;
    let rafId: number | null = null;
    const onResize = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (viewRef.current) {
            applyRendererAttributes(viewRef.current, settingsRef.current);
          }
        });
      }, 60);
    };
    window.addEventListener('resize', onResize);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const theme = resolveThemePalette(settings);

  const handleOuterTouchStart = (e: React.TouchEvent) => {
    if (settings.flow !== 'paginated' || e.touches.length !== 1) return;
    const t = e.touches[0];
    swipeRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
  };

  const handleOuterTouchEnd = (e: React.TouchEvent) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start || settings.flow !== 'paginated') return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const elapsed = Math.max(1, Date.now() - start.time);
    const highSens = settings.swipeSensitivity !== 'normal';
    const threshold = highSens ? 20 : 34;
    const isQuickFlick = highSens && Math.abs(dx) >= 12 && elapsed < 320;
    if (Math.abs(dx) > Math.abs(dy) * 1.1 && (Math.abs(dx) >= threshold || isQuickFlick)) {
      suppressClickUntilRef.current = Date.now() + 320;
      if (dx < 0) viewRef.current?.goRight();
      else viewRef.current?.goLeft();
    }
  };

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundColor: theme.bg }}
      onTouchStart={handleOuterTouchStart}
      onTouchEnd={handleOuterTouchEnd}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* 翻页模式下两侧边缘透明点击热区，确保手机与鼠标均可便捷翻页 */}
      {!loading && settings.flow === 'paginated' && (
        <>
          <button
            type="button"
            aria-label={settings.tapTurnMode === 'full-next' ? '下一页' : '上一页'}
            onClick={() => (settings.tapTurnMode === 'full-next' ? viewRef.current?.goRight() : viewRef.current?.goLeft())}
            className="absolute inset-y-12 left-0 z-10 w-[12%] cursor-w-resize bg-transparent focus:outline-none"
          />
          <button
            type="button"
            aria-label="下一页"
            onClick={() => viewRef.current?.goRight()}
            className="absolute inset-y-12 right-0 z-10 w-[12%] cursor-e-resize bg-transparent focus:outline-none"
          />
        </>
      )}

      {loading && (
        <div
          className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3"
          style={{ backgroundColor: theme.bg, color: theme.muted }}
        >
          <Loader2 className="h-7 w-7 animate-spin" style={{ color: theme.accent }} />
          <span className="text-sm">正在排版加载 EPUB（foliate-js 引擎）...</span>
        </div>
      )}
    </div>
  );
});
