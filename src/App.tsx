import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  CheckCircle2,
  Compass,
  Info,
  Loader2,
  Search,
  SlidersHorizontal,
  Smartphone,
} from 'lucide-react';
import { BookshelfView, type BookshelfViewHandle } from './components/BookshelfView';
import { SearchView, type PendingSearchRequest, type SearchViewHandle } from './components/SearchView';
import { ScraperView, type PendingScrapeRequest } from './components/ScraperView';
import { RulesView, type RulesViewHandle } from './components/RulesView';
import { ReaderView, type ReaderViewHandle } from './components/ReaderView';
import { ComicReaderView } from './components/ComicReaderView';
import { DesktopWidgetModal } from './components/DesktopWidgetModal';
import {
  consumePendingAndroidWidgetAction,
  parseWidgetActionJson,
  syncAndroidWidgetState,
  type WidgetActionKind,
} from './lib/androidBridge';
import {
  deleteBook,
  getBook,
  hydrateBook,
  listBooks,
  loadReaderSettings,
  saveBook,
  saveReaderSettings,
  toLightweightBookMeta,
} from './lib/storage';
import { initRulesStore } from './lib/rules';
import { initCustomFonts } from './lib/fonts';
import {
  getQueueSummary,
  initDownloadQueue,
  registerQueueBookHandler,
  subscribeQueue,
} from './lib/downloadQueue';
import { getSearchState, subscribeSearch } from './lib/searchStore';
import { isTauriEnvironment } from './lib/fetcher';
import type { BookRecord, ReaderSettings, SearchBookSourceHit } from './types';

declare global {
  interface Window {
    __inkforgeHandleBack?: () => 'handled' | 'exit';
  }
}

type TabId = 'shelf' | 'search' | 'scraper' | 'rules';

interface ToastState {
  message: string;
  tone: 'info' | 'success' | 'error';
}

export default function App() {
  const [tab, setTab] = useState<TabId>('shelf');
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [activeBook, setActiveBook] = useState<BookRecord | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [toast, setToast] = useState<ToastState | null>(null);
  const [queueSummary, setQueueSummary] = useState(() => getQueueSummary());
  const [searchSnapshot, setSearchSnapshot] = useState(() => getSearchState());
  const [pendingScrape, setPendingScrape] = useState<PendingScrapeRequest | null>(null);
  const [pendingSearch, setPendingSearch] = useState<PendingSearchRequest | null>(null);
  const [rulesSubTab, setRulesSubTab] = useState<'sources' | 'purify'>('sources');
  const [widgetModalOpen, setWidgetModalOpen] = useState(false);
  const [openImportNonce, setOpenImportNonce] = useState(0);

  const shelfRef = useRef<BookshelfViewHandle>(null);
  const readerRef = useRef<ReaderViewHandle>(null);
  const searchRef = useRef<SearchViewHandle>(null);
  const rulesRef = useRef<RulesViewHandle>(null);
  const booksRef = useRef<BookRecord[]>(books);
  booksRef.current = books;
  const lastBackPressRef = useRef(0);
  const stateRef = useRef({ tab, hasActiveBook: Boolean(activeBook), widgetModalOpen });
  stateRef.current = { tab, hasActiveBook: Boolean(activeBook), widgetModalOpen };

  const notify = (message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ message, tone });
  };

  useEffect(() => {
    initRulesStore();
    void initCustomFonts();
    initDownloadQueue();
    registerQueueBookHandler(async (book) => {
      await handleSaveBook(book);
      setToast({
        message:
          book.kind === 'comic'
            ? `队列完成：《${book.title}》（${book.chapters.length} 话 · ${book.totalImages || 0} 页图片）已加入书架`
            : `队列完成：《${book.title}》（${book.chapters.length} 章 · ${book.totalWords.toLocaleString()} 字）已加入书架`,
        tone: 'success',
      });
    });
    const unsubQueue = subscribeQueue(() => {
      setQueueSummary(getQueueSummary());
    });
    const unsubSearch = subscribeSearch((snap) => {
      setSearchSnapshot(snap);
    });
    return () => {
      unsubQueue();
      unsubSearch();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 注册 Android 分层系统返回键处理器（逐级回退，书架双击才退桌面）
  useEffect(() => {
    window.__inkforgeHandleBack = () => {
      if (stateRef.current.widgetModalOpen) {
        setWidgetModalOpen(false);
        return 'handled';
      }
      if (stateRef.current.hasActiveBook && readerRef.current) {
        if (readerRef.current.handleBack()) return 'handled';
      }
      if (stateRef.current.tab === 'search' && searchRef.current) {
        if (searchRef.current.handleBack()) return 'handled';
      }
      if (stateRef.current.tab === 'rules' && rulesRef.current) {
        if (rulesRef.current.handleBack()) return 'handled';
      }
      if (stateRef.current.tab !== 'shelf') {
        setTab('shelf');
        return 'handled';
      }
      if (stateRef.current.tab === 'shelf' && shelfRef.current) {
        if (shelfRef.current.handleBack()) return 'handled';
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        lastBackPressRef.current = 0;
        return 'exit';
      }
      lastBackPressRef.current = now;
      setToast({ message: '再按一次返回桌面', tone: 'info' });
      return 'handled';
    };
    return () => {
      delete window.__inkforgeHandleBack;
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const refreshShelf = async () => {
    try {
      const list = await listBooks();
      setBooks(list);
      return list;
    } catch (err) {
      notify(`读取书架失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return [] as BookRecord[];
    }
  };

  const executeWidgetAction = (
    action: WidgetActionKind,
    bookId?: string,
    bookPool?: BookRecord[]
  ) => {
    setWidgetModalOpen(false);
    const pool = bookPool ?? booksRef.current;
    if (action === 'continue') {
      const sorted = [...pool].sort(
        (a, b) => (b.lastReadAt || b.updatedAt) - (a.lastReadAt || a.updatedAt)
      );
      const target = (bookId ? sorted.find((b) => b.id === bookId) : undefined) || sorted[0];
      if (target) {
        void handleOpenBook(target);
      } else {
        setActiveBook(null);
        setTab('shelf');
        notify('书架暂无藏书，可先搜书或导入本地书籍', 'info');
      }
      return;
    }
    setActiveBook(null);
    if (action === 'shelf') {
      setTab('shelf');
    } else if (action === 'search') {
      setTab('search');
    } else if (action === 'scraper') {
      setTab('scraper');
    } else if (action === 'import') {
      setTab('shelf');
      setOpenImportNonce(Date.now());
    }
  };

  useEffect(() => {
    void (async () => {
      const loaded = await refreshShelf();
      const pending = consumePendingAndroidWidgetAction();
      if (pending) {
        executeWidgetAction(pending.action, pending.bookId, loaded);
      }
    })();
    window.__inkforgeHandleWidgetAction = (payloadJson: string) => {
      const parsed = parseWidgetActionJson(payloadJson);
      if (parsed) {
        executeWidgetAction(parsed.action, parsed.bookId);
      }
    };
    return () => {
      delete window.__inkforgeHandleWidgetAction;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 自动将最近阅读书籍、封面与进度实时同步至 Android 桌面小组件
  useEffect(() => {
    const timer = window.setTimeout(() => {
      syncAndroidWidgetState(books, activeBook);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [books, activeBook]);

  const handleSaveBook = async (book: BookRecord) => {
    await saveBook(book);
    const meta = toLightweightBookMeta(book);
    setBooks((prev) => {
      const rest = prev.filter((b) => b.id !== meta.id);
      return [meta, ...rest].sort(
        (a, b) => (b.lastReadAt || b.updatedAt) - (a.lastReadAt || a.updatedAt)
      );
    });
    if (book.payloadHydrated !== false) {
      setActiveBook((prev) => (prev && prev.id === book.id ? book : prev));
    }
  };

  const handleSaveBooksBulk = async (updatedBooks: BookRecord[]) => {
    if (updatedBooks.length === 0) return;
    await Promise.all(updatedBooks.map((b) => saveBook(b)));
    const metaMap = new Map(updatedBooks.map((b) => [b.id, toLightweightBookMeta(b)]));
    setBooks((prev) =>
      prev
        .map((b) => metaMap.get(b.id) ?? b)
        .sort((a, b) => (b.lastReadAt || b.updatedAt) - (a.lastReadAt || a.updatedAt))
    );
    setActiveBook((prev) => {
      if (!prev) return prev;
      const incoming = updatedBooks.find((u) => u.id === prev.id);
      if (!incoming) return prev;
      return incoming.payloadHydrated === false
        ? { ...prev, ...incoming, chapters: prev.chapters, epubBlob: prev.epubBlob, payloadHydrated: true }
        : incoming;
    });
  };

  const handleOpenBook = async (book: BookRecord) => {
    try {
      const full = await hydrateBook(book);
      if (full.newChapterBadge && full.newChapterBadge > 0) {
        const cleared: BookRecord = { ...full, newChapterBadge: 0 };
        setActiveBook(cleared);
        void handleSaveBook(cleared);
      } else {
        setActiveBook(full);
      }
    } catch (err) {
      notify(`加载书籍失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleRefreshAllAfterRestore = async () => {
    await refreshShelf();
    setSettings(loadReaderSettings());
  };

  const handleDeleteBook = async (id: string) => {
    await deleteBook(id);
    setBooks((prev) => prev.filter((b) => b.id !== id));
    if (activeBook?.id === id) setActiveBook(null);
  };

  const handleDeleteBooksBulk = async (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    await Promise.all(ids.map((id) => deleteBook(id)));
    setBooks((prev) => prev.filter((b) => !idSet.has(b.id)));
    if (activeBook && idSet.has(activeBook.id)) setActiveBook(null);
  };

  const handleBookReady = async (book: BookRecord, openImmediately: boolean) => {
    await handleSaveBook(book);
    if (openImmediately) {
      await handleOpenBook(book);
    }
  };

  const handleUpdateSettings = (next: ReaderSettings) => {
    setSettings(next);
    saveReaderSettings(next);
  };

  const handlePickSearchSource = (hit: SearchBookSourceHit) => {
    setPendingScrape({
      url: hit.bookUrl,
      ruleId: hit.ruleId,
      contentMode: hit.kind === 'comic' ? 'comic' : 'novel',
      nonce: Date.now(),
    });
    setTab('scraper');
  };

  const isSearchActive = searchSnapshot.status === 'running' || searchSnapshot.status === 'paused';
  const navItems: Array<{ id: TabId; label: string; icon: typeof BookMarked; badge?: number; pulse?: boolean }> = [
    { id: 'shelf', label: '书架', icon: BookMarked, badge: books.length > 0 ? books.length : undefined },
    { id: 'search', label: '搜书', icon: Search, badge: isSearchActive ? searchSnapshot.books.length || undefined : undefined, pulse: searchSnapshot.status === 'running' },
    { id: 'scraper', label: '抓书工坊', icon: Compass, badge: queueSummary.active > 0 ? queueSummary.active : undefined, pulse: queueSummary.running > 0 },
    { id: 'rules', label: '规则管理', icon: SlidersHorizontal },
  ];

  const isTauri = isTauriEnvironment();

  return (
    <div className="flex h-full flex-col overflow-hidden text-ink-900 md:flex-row">
      {/* 桌面端温润宣纸浅色侧边栏 */}
      <aside className="hidden w-[224px] shrink-0 flex-col border-r border-paper-line/80 bg-[#f5efe4]/92 text-ink-900 backdrop-blur-sm md:flex">
        <div className="flex items-center gap-3 px-5 pb-4 pt-6">
          <img
            src="/app-icon.png"
            alt="墨铸阅读"
            className="h-9 w-9 shrink-0 rounded-xl shadow-soft ring-1 ring-paper-deep/45"
          />
          <div className="min-w-0">
            <div className="font-serif text-[17px] font-bold leading-tight tracking-wider text-brand">
              墨铸阅读
            </div>
            <div className="mt-0.5 text-[11px] font-medium tracking-wide text-ink-400">
              InkForge
            </div>
          </div>
        </div>

        <nav aria-label="主导航" className="flex-1 space-y-1 px-3 py-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(item.id)}
                className={`group relative flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm transition ${
                  active
                    ? 'bg-paper-card font-semibold text-brand shadow-card ring-1 ring-paper-line/80'
                    : 'font-medium text-ink-600 hover:bg-paper-card/55 hover:text-brand'
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-seal" />
                )}
                <Icon
                  aria-hidden="true"
                  className={`h-[17px] w-[17px] transition ${active ? 'text-seal' : 'text-ink-400 group-hover:text-brand'}`}
                />
                <span className="flex-1 text-left">{item.label}</span>
                {item.badge !== undefined && (
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-medium ${
                      active ? 'bg-seal-soft text-seal' : 'bg-paper-soft text-ink-500'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between border-t border-paper-line/70 pt-3 text-[11px] text-ink-400">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${isTauri ? 'bg-jade' : 'bg-amber-500'}`}
                title={isTauri ? 'Tauri 原生模式' : 'Web 本地代理模式'}
              />
              <span>v1.2.3</span>
            </span>
            <span className="text-[10px] text-ink-400/80">
              {isTauri ? '桌面引擎' : '代理模式'}
            </span>
          </div>
        </div>
      </aside>

      {/* 移动端纤细毛玻璃顶部栏 */}
      <header className="safe-top sticky top-0 z-20 flex items-center justify-between border-b border-paper-line/65 bg-[#faf7f1]/90 px-4 py-2 backdrop-blur-xl md:hidden">
        <div className="flex items-center gap-2">
          <img
            src="/app-icon.png"
            alt="墨铸阅读"
            className="h-6 w-6 rounded-md shadow-sm ring-1 ring-paper-deep/40"
          />
          <span className="font-serif text-[15px] font-bold tracking-wide text-brand">
            墨铸阅读
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setWidgetModalOpen(true)}
            className="inline-flex items-center gap-1 rounded-full border border-paper-line bg-paper-card/90 px-2.5 py-1 text-[11px] font-medium text-brand shadow-sm transition hover:border-seal/40 hover:text-seal active:scale-95"
          >
            <Smartphone className="h-3 w-3 text-seal" aria-hidden="true" />
            <span>小组件</span>
          </button>
          <span className="font-mono text-[10px] text-ink-400">v1.2.3</span>
        </div>
      </header>

      {/* 主工作区 */}
      <main className="flex-1 overflow-y-auto pb-24 scrollbar-thin md:pb-6">
        <div key={tab} className="animate-fade-in">
          {tab === 'shelf' && (
            <BookshelfView
              ref={shelfRef}
              books={books}
              openImportNonce={openImportNonce}
              onOpenBook={(book) => void handleOpenBook(book)}
              onImportBook={handleSaveBook}
              onUpdateBooksBulk={handleSaveBooksBulk}
              onDeleteBook={handleDeleteBook}
              onDeleteBooksBulk={handleDeleteBooksBulk}
              onRefreshAll={handleRefreshAllAfterRestore}
              onGoScraper={() => setTab('scraper')}
              onOpenWidgetModal={() => setWidgetModalOpen(true)}
              onNotify={notify}
            />
          )}
          {tab === 'search' && (
            <SearchView
              ref={searchRef}
              pendingSearch={pendingSearch}
              onPickSource={handlePickSearchSource}
              onNotify={notify}
            />
          )}
          {tab === 'scraper' && (
            <ScraperView
              pendingScrape={pendingScrape}
              onBookReady={handleBookReady}
              onOpenBookById={async (bookId) => {
                const full = await getBook(bookId);
                if (full) {
                  setActiveBook(full);
                  return;
                }
                notify('该书已从书架删除，可点击「再次入队」重新抓取', 'info');
              }}
              onNotify={notify}
            />
          )}
          {tab === 'rules' && (
            <RulesView
              ref={rulesRef}
              initialSubTab={rulesSubTab}
              purifyEnabled={settings.purifyEnabled !== false}
              onTogglePurifyEnabled={(enabled) =>
                handleUpdateSettings({ ...settings, purifyEnabled: enabled })
              }
              onNotify={notify}
            />
          )}
        </div>
      </main>

      {/* 移动端底部毛玻璃导航栏 */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 flex items-stretch justify-around border-t border-paper-line bg-[#fffefa]/95 px-2 pb-1 pt-0.5 shadow-[0_-4px_18px_-4px_rgba(34,48,71,0.08)] backdrop-blur-xl md:hidden">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-2 text-[11px] transition ${
                active ? 'font-semibold text-brand' : 'font-medium text-ink-400 active:bg-paper-soft/60'
              }`}
            >
              {active && (
                <span className="absolute top-0 h-[2.5px] w-7 rounded-full bg-seal" />
              )}
              <Icon className={`h-[19px] w-[19px] ${active ? 'text-seal' : ''}`} />
              <span>{item.label}</span>
              {(item.id === 'scraper' || item.id === 'search') && (item.badge !== undefined || item.pulse) && (
                <span className="absolute right-1/4 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-seal px-1 font-mono text-[9px] font-bold text-white">
                  {item.badge !== undefined ? item.badge : '•'}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* 后台搜书/下载浮窗状态条（在非对应页面且无打开书籍时展示，点击直接跳转） */}
      {!activeBook &&
        ((isSearchActive && tab !== 'search') || (queueSummary.active > 0 && tab !== 'scraper')) && (
          <div className="fixed bottom-[70px] right-3 z-30 flex flex-col items-end gap-1.5 md:bottom-4 md:right-5">
            {isSearchActive && tab !== 'search' && (
              <button
                type="button"
                onClick={() => setTab('search')}
                className="flex items-center gap-2 rounded-full border border-seal/30 bg-[#fffefa]/95 px-3.5 py-1.5 text-[11px] font-medium text-brand shadow-float backdrop-blur-md transition hover:border-seal"
              >
                {searchSnapshot.status === 'running' && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-seal" />
                )}
                <span>
                  {searchSnapshot.status === 'paused' ? '搜书已暂停' : '后台搜书中'}{' '}
                  <strong className="font-mono text-seal">
                    {searchSnapshot.done}/{searchSnapshot.total}
                  </strong>
                  {searchSnapshot.books.length > 0 ? ` · ${searchSnapshot.books.length}本` : ''}
                </span>
              </button>
            )}
            {queueSummary.active > 0 && tab !== 'scraper' && (
              <button
                type="button"
                onClick={() => setTab('scraper')}
                className="flex items-center gap-2 rounded-full border border-brand/30 bg-[#fffefa]/95 px-3.5 py-1.5 text-[11px] font-medium text-brand shadow-float backdrop-blur-md transition hover:border-brand"
              >
                {queueSummary.running > 0 && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-seal" />
                )}
                <span>
                  后台下载{' '}
                  <strong className="font-mono text-seal">
                    {queueSummary.running}/{queueSummary.active}
                  </strong>{' '}
                  本
                  {queueSummary.avgPct > 0 ? ` · ${queueSummary.avgPct}%` : ''}
                </span>
              </button>
            )}
          </div>
        )}

      {/* 阅读器全屏覆盖层（漫画自动进入专用 ComicReaderView） */}
      {activeBook && activeBook.kind === 'comic' && (
        <ComicReaderView
          ref={readerRef}
          book={activeBook}
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onSaveBook={handleSaveBook}
          onClose={() => setActiveBook(null)}
          onNotify={notify}
        />
      )}
      {activeBook && activeBook.kind !== 'comic' && (
        <ReaderView
          ref={readerRef}
          book={activeBook}
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onSaveBook={handleSaveBook}
          onClose={() => setActiveBook(null)}
          onOpenPurifyRules={() => {
            setActiveBook(null);
            setRulesSubTab('purify');
            setTab('rules');
          }}
          onSwitchSource={(title) => {
            setActiveBook(null);
            setPendingSearch({ query: title, nonce: Date.now() });
            setTab('search');
          }}
          onNotify={notify}
        />
      )}

      {/* 手机桌面小组件可视化预览与一键添加弹窗 */}
      {widgetModalOpen && (
        <DesktopWidgetModal
          books={books}
          activeBook={activeBook}
          onTriggerAction={(action, bookId) => executeWidgetAction(action, bookId)}
          onClose={() => setWidgetModalOpen(false)}
          onNotify={notify}
        />
      )}

      {/* 全局 Toast 胶囊提示 */}
      {toast && (
        <div className="pointer-events-none fixed inset-x-3 top-14 z-[60] flex justify-center">
          <div
            className={`animate-fade-in flex max-w-lg items-center gap-2 rounded-2xl border px-4 py-2 text-xs font-medium shadow-float backdrop-blur-md md:rounded-full md:text-sm ${
              toast.tone === 'error'
                ? 'border-seal/30 bg-[#fff5f3]/95 text-seal'
                : toast.tone === 'success'
                  ? 'border-jade/30 bg-[#f2f9f6]/95 text-jade'
                  : 'border-paper-deep/80 bg-[#fffefa]/95 text-brand'
            }`}
          >
            {toast.tone === 'error' ? (
              <AlertCircle className="h-4 w-4 shrink-0" />
            ) : toast.tone === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <Info className="h-4 w-4 shrink-0" />
            )}
            <span className="line-clamp-2">{toast.message}</span>
          </div>
        </div>
      )}
    </div>
  );
}
