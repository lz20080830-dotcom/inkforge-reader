import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  Check,
  CheckSquare,
  Download,
  FilePlus2,
  Folder,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  List,
  MoreHorizontal,
  Pencil,
  Pin,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  UploadCloud,
  Wrench,
  X,
} from 'lucide-react';
import type { BookRecord, BookshelfFolder, ExportFormat } from '../types';
import { BookCover } from './BookCover';
import { LocalImportModal } from './LocalImportModal';
import { BackupModal } from './BackupModal';
import { ConfirmDialog } from './ConfirmDialog';
import { importLocalFilesFromFile, isSupportedBookFileName } from '../lib/importer';
import { saveExportedBook } from '../lib/clientExporter';
import { createSampleBook } from '../lib/sampleBook';
import { checkAndUpdateBook, retryFailedChapters } from '../lib/scraper';
import { getBookChapterCount, hydrateBook } from '../lib/storage';
import {
  buildShelfDisplayItems,
  createFolderEntry,
  dissolveFolder,
  loadCollapseFolders,
  loadShelfFolders,
  mergeFoldersWithBooks,
  normalizeFolderName,
  renameFolderName,
  saveCollapseFolders,
  saveShelfFolders,
  toggleFolderPin,
  type FolderCardSummary,
  type ShelfFilterId,
  type ShelfSortBy,
} from '../lib/folders';

export interface BookshelfViewHandle {
  handleBack: () => boolean;
}

interface BookshelfViewProps {
  books: BookRecord[];
  openImportNonce?: number;
  onOpenBook: (book: BookRecord) => void;
  onImportBook: (book: BookRecord) => Promise<void>;
  onUpdateBooksBulk: (books: BookRecord[]) => Promise<void>;
  onDeleteBook: (id: string) => Promise<void>;
  onDeleteBooksBulk: (ids: string[]) => Promise<void>;
  onRefreshAll?: () => Promise<void>;
  onGoScraper: () => void;
  onOpenWidgetModal?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const ORIGIN_LABEL: Record<BookRecord['origin'], string> = {
  scraped: '网页抓取',
  'scraped-comic': '在线漫画',
  'imported-epub': 'EPUB',
  'imported-mobi': 'MOBI/AZW3',
  'imported-fb2': 'FB2',
  'imported-txt': 'TXT',
  'imported-md': 'MD',
  'imported-html': 'HTML',
  'imported-cbz': 'CBZ 漫画',
};

const FOLDER_PRESETS = ['正在追更', '已完结', '精选收藏', '技术文档'];

function formatBookStats(book: BookRecord): string {
  const chCount = getBookChapterCount(book);
  if (book.kind === 'comic') {
    const pages =
      book.totalImages ?? book.chapters.reduce((sum, ch) => sum + (ch.images?.length || 0), 0);
    return `${chCount} 话 · ${pages} 页`;
  }
  return `${chCount} 章 · ${book.totalWords.toLocaleString()} 字`;
}

function getExportOptions(book: BookRecord): Array<{ fmt: ExportFormat; label: string }> {
  if (book.kind === 'comic') {
    return [
      { fmt: 'cbz', label: '导出 CBZ' },
      { fmt: 'epub', label: '导出图文 EPUB' },
      { fmt: 'html', label: '导出离线 HTML' },
    ];
  }
  return (['epub', 'txt', 'md', 'html'] as ExportFormat[]).map((fmt) => ({
    fmt,
    label: `导出 ${fmt.toUpperCase()}`,
  }));
}

function FolderThumbTile({ book, compact }: { book: BookRecord; compact: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [book.coverDataUrl]);

  if (book.coverDataUrl && !failed) {
    return (
      <div className="overflow-hidden rounded-[3px] bg-brand shadow-sm ring-1 ring-black/5">
        <img
          src={book.coverDataUrl}
          alt={book.title}
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </div>
    );
  }
  return (
    <div className="flex items-center justify-center overflow-hidden rounded-[3px] bg-gradient-to-br from-[#283954] to-[#141e2e] px-0.5 text-center font-serif text-[#f6f1e6] shadow-sm">
      <span
        className={
          compact
            ? 'text-[7px] font-bold leading-none'
            : 'line-clamp-2 text-[9px] font-bold leading-tight'
        }
      >
        {compact ? book.title.trim().slice(0, 1) || '墨' : book.title.slice(0, 6)}
      </span>
    </div>
  );
}

/** 2×2 文件夹封面缩略拼图 */
function FolderThumbMosaic({ books, compact = false }: { books: BookRecord[]; compact?: boolean }) {
  if (books.length === 0) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center rounded-lg border border-dashed border-paper-deep/70 bg-paper-soft/55 text-ink-400">
        <Folder className={compact ? 'h-5 w-5 opacity-75' : 'h-9 w-9 opacity-65'} />
        {!compact && <span className="mt-1.5 text-[11px] font-medium">空文件夹</span>}
      </div>
    );
  }
  const slots = [0, 1, 2, 3];
  return (
    <div className={`grid h-full w-full grid-cols-2 grid-rows-2 ${compact ? 'gap-0.5 p-0.5' : 'gap-1.5 p-1.5'}`}>
      {slots.map((idx) => {
        const b = books[idx];
        if (!b) {
          return (
            <div
              key={idx}
              className="rounded-[3px] border border-paper-line/70 bg-paper-soft/55"
            />
          );
        }
        return <FolderThumbTile key={b.id} book={b} compact={compact} />;
      })}
    </div>
  );
}

export const BookshelfView = forwardRef<BookshelfViewHandle, BookshelfViewProps>(
  function BookshelfView(
    {
      books,
      openImportNonce,
      onOpenBook,
      onImportBook,
      onUpdateBooksBulk,
      onDeleteBook,
      onDeleteBooksBulk,
      onRefreshAll,
      onGoScraper,
      onOpenWidgetModal,
      onNotify,
    },
    ref
  ) {
    const [query, setQuery] = useState('');
    const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
    const [activeFilter, setActiveFilter] = useState<ShelfFilterId>('all');
    const [sortBy, setSortBy] = useState<ShelfSortBy>('recent');
    const [storedFolders, setStoredFolders] = useState<BookshelfFolder[]>(() => loadShelfFolders());
    const [collapseFolders, setCollapseFolders] = useState<boolean>(() => loadCollapseFolders());
    const [openFolderName, setOpenFolderName] = useState<string | null>(null);

    // 批量整理状态
    const [batchMode, setBatchMode] = useState(false);
    const [selectedBookIds, setSelectedBookIds] = useState<Set<string>>(() => new Set());

    // 弹窗状态
    const [importModalOpen, setImportModalOpen] = useState(false);
    const [backupModalOpen, setBackupModalOpen] = useState(false);
    const [updatingAll, setUpdatingAll] = useState(false);
    const [busyBookId, setBusyBookId] = useState<string | null>(null);
    const [folderModalState, setFolderModalState] = useState<{
      mode: 'create' | 'rename';
      oldName?: string;
    } | null>(null);
    const [folderNameDraft, setFolderNameDraft] = useState('');
    const [folderPickBookIds, setFolderPickBookIds] = useState<Set<string>>(() => new Set());

    const [moveTargetBooks, setMoveTargetBooks] = useState<BookRecord[] | null>(null);
    const [newMoveFolderDraft, setNewMoveFolderDraft] = useState('');

    const [addBooksToFolderOpen, setAddBooksToFolderOpen] = useState(false);
    const [addPickBookIds, setAddPickBookIds] = useState<Set<string>>(() => new Set());

    const [importing, setImporting] = useState(false);
    const [loadingSample, setLoadingSample] = useState(false);
    const [cardMenu, setCardMenu] = useState<
      | { kind: 'book'; book: BookRecord; rect: { left: number; right: number; top: number; bottom: number } }
      | { kind: 'folder'; summary: FolderCardSummary; rect: { left: number; right: number; top: number; bottom: number } }
      | null
    >(null);
    const [confirmDialog, setConfirmDialog] = useState<{
      title: string;
      message: string;
      confirmLabel?: string;
      onConfirm: () => void;
    } | null>(null);
    const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const dragCounterRef = useRef(0);

    // 合并历史书籍中的 group 字段，确保已有分组自动升级为文件夹
    const allFolders = useMemo(
      () => mergeFoldersWithBooks(storedFolders, books),
      [storedFolders, books]
    );

    const persistFolders = (next: BookshelfFolder[]) => {
      setStoredFolders(next);
      saveShelfFolders(next);
    };

    const handleToggleCollapseFolders = () => {
      const next = !collapseFolders;
      setCollapseFolders(next);
      saveCollapseFolders(next);
      onNotify(next ? '已切换为文件夹折叠视图' : '已切换为全部书籍平铺视图', 'info');
    };

    // 响应桌面小组件「导入」深链直达打开本地导入弹窗
    useEffect(() => {
      if (openImportNonce && openImportNonce > 0) {
        setImportModalOpen(true);
      }
    }, [openImportNonce]);

    // 如果当前打开的文件夹已不存在，自动返回根书架
    useEffect(() => {
      if (openFolderName && !allFolders.some((f) => f.name === openFolderName)) {
        setOpenFolderName(null);
      }
    }, [allFolders, openFolderName]);

    // 书籍删除后清理已失效的勾选 ID
    useEffect(() => {
      setSelectedBookIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set(books.map((b) => b.id));
        const next = new Set<string>();
        prev.forEach((id) => {
          if (valid.has(id)) next.add(id);
        });
        return next.size === prev.size ? prev : next;
      });
    }, [books]);

    useEffect(() => {
      const closeMenu = () => {
        setCardMenu(null);
        setHeaderMenuOpen(false);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') closeMenu();
      };
      window.addEventListener('click', closeMenu);
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('click', closeMenu);
        window.removeEventListener('keydown', onKey);
      };
    }, []);

    // 向 App 暴露逐级返回处理器
    useImperativeHandle(
      ref,
      () => ({
        handleBack: () => {
          if (confirmDialog) {
            setConfirmDialog(null);
            return true;
          }
          if (headerMenuOpen) {
            setHeaderMenuOpen(false);
            return true;
          }
          if (cardMenu) {
            setCardMenu(null);
            return true;
          }
          if (importModalOpen) {
            setImportModalOpen(false);
            return true;
          }
          if (backupModalOpen) {
            setBackupModalOpen(false);
            return true;
          }
          if (folderModalState) {
            setFolderModalState(null);
            return true;
          }
          if (moveTargetBooks) {
            setMoveTargetBooks(null);
            return true;
          }
          if (addBooksToFolderOpen) {
            setAddBooksToFolderOpen(false);
            return true;
          }
          if (batchMode) {
            setBatchMode(false);
            setSelectedBookIds(new Set());
            return true;
          }
          if (openFolderName) {
            setOpenFolderName(null);
            setSelectedBookIds(new Set());
            return true;
          }
          return false;
        },
      }),
      [
        confirmDialog,
        headerMenuOpen,
        cardMenu,
        importModalOpen,
        backupModalOpen,
        folderModalState,
        moveTargetBooks,
        addBooksToFolderOpen,
        batchMode,
        openFolderName,
      ]
    );

    const display = useMemo(
      () =>
        buildShelfDisplayItems(books, allFolders, {
          openFolderName,
          activeFilter,
          query,
          sortBy,
          collapseFolders,
        }),
      [books, allFolders, openFolderName, activeFilter, query, sortBy, collapseFolders]
    );

    const totalWords = books.reduce((sum, b) => sum + (b.kind === 'comic' ? 0 : b.totalWords || 0), 0);
    const totalAnnotations = books.reduce((sum, b) => sum + (b.annotations?.length || 0), 0);

    const featuredBook =
      !openFolderName && query.trim() === '' && activeFilter === 'all' && books.length > 0
        ? [...books].sort(
            (a, b) => (b.lastReadAt || b.updatedAt || 0) - (a.lastReadAt || a.updatedAt || 0)
          )[0]
        : null;
    const featuredPct = Math.round((featuredBook?.progress?.fraction ?? 0) * 100);
    const featuredChapter =
      featuredBook?.chapters[featuredBook.progress?.chapterIndex ?? 0]?.title ||
      (featuredBook?.progress?.chapterIndex !== undefined && featuredBook.progress.chapterIndex > 0
        ? `第 ${featuredBook.progress.chapterIndex + 1} ${featuredBook.kind === 'comic' ? '话' : '章'}`
        : featuredBook?.latestChapterTitle
          ? `最新：${featuredBook.latestChapterTitle}`
          : '从封面开始阅读');
    const onlineBookCount = useMemo(() => books.filter((b) => Boolean(b.sourceUrl)).length, [books]);

    const openFolderBookCount = openFolderName
      ? books.filter((b) => normalizeFolderName(b.group || '') === openFolderName).length
      : 0;

    const booksOutsideCurrentFolder = useMemo(() => {
      if (!openFolderName) return [];
      return books.filter((b) => normalizeFolderName(b.group || '') !== openFolderName);
    }, [books, openFolderName]);

    const selectedBooks = useMemo(
      () => books.filter((b) => selectedBookIds.has(b.id)),
      [books, selectedBookIds]
    );

    const visibleBookIds = useMemo(
      () => display.visibleBooks.map((b) => b.id),
      [display.visibleBooks]
    );
    const allVisibleSelected =
      visibleBookIds.length > 0 && visibleBookIds.every((id) => selectedBookIds.has(id));

    const toggleBookSelected = (id: string) => {
      setSelectedBookIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };

    const handleToggleSelectAllVisible = () => {
      setSelectedBookIds((prev) => {
        if (allVisibleSelected) {
          const next = new Set(prev);
          visibleBookIds.forEach((id) => next.delete(id));
          return next;
        }
        const next = new Set(prev);
        visibleBookIds.forEach((id) => next.add(id));
        return next;
      });
    };

    const exitBatchMode = () => {
      setBatchMode(false);
      setSelectedBookIds(new Set());
    };

    const openCreateFolderModal = () => {
      setCardMenu(null);
      setFolderNameDraft('');
      setFolderPickBookIds(new Set());
      setFolderModalState({ mode: 'create' });
    };

    const openRenameFolderModal = (folderName: string) => {
      setCardMenu(null);
      setFolderNameDraft(folderName);
      setFolderPickBookIds(new Set());
      setFolderModalState({ mode: 'rename', oldName: folderName });
    };

    const handleSubmitFolderModal = async () => {
      if (!folderModalState) return;
      const cleaned = normalizeFolderName(folderNameDraft);
      if (!cleaned) {
        onNotify('请输入文件夹名称', 'error');
        return;
      }

      if (folderModalState.mode === 'create') {
        const { folders: nextFolders, folder, existed } = createFolderEntry(allFolders, cleaned);
        persistFolders(nextFolders);
        if (folderPickBookIds.size > 0) {
          const now = Date.now();
          const changed = books
            .filter((b) => folderPickBookIds.has(b.id))
            .map((b) => ({ ...b, group: folder.name, updatedAt: now }));
          if (changed.length > 0) {
            await onUpdateBooksBulk(changed);
          }
          onNotify(
            `${existed ? '已更新' : '已新建'}文件夹「${folder.name}」并移入 ${changed.length} 本书`,
            'success'
          );
        } else {
          onNotify(
            existed ? `文件夹「${folder.name}」已存在` : `已新建文件夹「${folder.name}」`,
            existed ? 'info' : 'success'
          );
        }
        setFolderModalState(null);
        return;
      }

      const oldName = folderModalState.oldName || '';
      if (!oldName || oldName === cleaned) {
        setFolderModalState(null);
        return;
      }
      const { folders: nextFolders, changedBooks, targetName } = renameFolderName(
        allFolders,
        books,
        oldName,
        cleaned
      );
      persistFolders(nextFolders);
      if (changedBooks.length > 0) {
        await onUpdateBooksBulk(changedBooks);
      }
      if (openFolderName === oldName) {
        setOpenFolderName(targetName);
      }
      onNotify(`文件夹已重命名为「${targetName}」`, 'success');
      setFolderModalState(null);
    };

    const handleToggleFolderPinned = (folderName: string) => {
      setCardMenu(null);
      const target = allFolders.find((f) => f.name === folderName);
      const next = toggleFolderPin(allFolders, folderName);
      persistFolders(next);
      onNotify(
        target?.pinned ? `已取消置顶文件夹「${folderName}」` : `已置顶文件夹「${folderName}」`,
        'info'
      );
    };

    const handleDissolveFolder = (folderName: string) => {
      setCardMenu(null);
      const count = books.filter((b) => normalizeFolderName(b.group || '') === folderName).length;
      const tip =
        count > 0
          ? `确定解散文件夹「${folderName}」吗？文件夹内的 ${count} 本书籍不会删除，将全部放回主书架。`
          : `确定删除空文件夹「${folderName}」吗？`;
      setConfirmDialog({
        title: count > 0 ? '解散文件夹' : '删除文件夹',
        message: tip,
        confirmLabel: count > 0 ? '确认解散' : '确认删除',
        onConfirm: () => {
          setConfirmDialog(null);
          void (async () => {
            const { folders: nextFolders, changedBooks } = dissolveFolder(allFolders, books, folderName);
            persistFolders(nextFolders);
            if (changedBooks.length > 0) {
              await onUpdateBooksBulk(changedBooks);
            }
            if (openFolderName === folderName) {
              setOpenFolderName(null);
            }
            onNotify(
              count > 0
                ? `已解散「${folderName}」，${count} 本书籍已放回主书架`
                : `已移除空文件夹「${folderName}」`,
              'info'
            );
          })();
        },
      });
    };

    const handleMoveBooksToFolder = async (targetFolderName: string | undefined) => {
      if (!moveTargetBooks || moveTargetBooks.length === 0) return;
      const cleaned = targetFolderName ? normalizeFolderName(targetFolderName) : '';
      const now = Date.now();

      if (cleaned) {
        const { folders: nextFolders } = createFolderEntry(allFolders, cleaned);
        persistFolders(nextFolders);
      }

      const changed = moveTargetBooks.map((b) => ({
        ...b,
        group: cleaned || undefined,
        updatedAt: now,
      }));
      await onUpdateBooksBulk(changed);

      if (cleaned) {
        onNotify(
          changed.length === 1
            ? `已将《${changed[0].title}》移入「${cleaned}」`
            : `已将 ${changed.length} 本书籍移入「${cleaned}」`,
          'success'
        );
      } else {
        onNotify(
          changed.length === 1
            ? `已将《${changed[0].title}》移出文件夹`
            : `已将 ${changed.length} 本书籍移出文件夹，放回主书架`,
          'info'
        );
      }

      setMoveTargetBooks(null);
      setNewMoveFolderDraft('');
      if (batchMode) {
        setSelectedBookIds(new Set());
      }
    };

    const handleConfirmAddBooksToFolder = async () => {
      if (!openFolderName || addPickBookIds.size === 0) {
        setAddBooksToFolderOpen(false);
        return;
      }
      const now = Date.now();
      const changed = books
        .filter((b) => addPickBookIds.has(b.id))
        .map((b) => ({ ...b, group: openFolderName, updatedAt: now }));
      if (changed.length > 0) {
        await onUpdateBooksBulk(changed);
        onNotify(`已将 ${changed.length} 本书籍移入「${openFolderName}」`, 'success');
      }
      setAddBooksToFolderOpen(false);
      setAddPickBookIds(new Set());
    };

    const handleBatchRemoveFromFolder = async () => {
      if (selectedBooks.length === 0) return;
      const now = Date.now();
      const changed = selectedBooks.map((b) => ({ ...b, group: undefined, updatedAt: now }));
      await onUpdateBooksBulk(changed);
      setSelectedBookIds(new Set());
      onNotify(`已将 ${changed.length} 本书籍移出文件夹，放回主书架`, 'info');
    };

    const handleBatchDelete = () => {
      if (selectedBooks.length === 0) return;
      const ids = selectedBooks.map((b) => b.id);
      setConfirmDialog({
        title: '批量移除书籍',
        message: `确定从书架永久移除已选中的 ${ids.length} 本书籍吗？此操作无法撤销。`,
        confirmLabel: `移除 (${ids.length})`,
        onConfirm: () => {
          setConfirmDialog(null);
          void (async () => {
            await onDeleteBooksBulk(ids);
            setSelectedBookIds(new Set());
            onNotify(`已批量移除 ${ids.length} 本书籍`, 'info');
          })();
        },
      });
    };

    const handleTogglePin = async (book: BookRecord) => {
      setCardMenu(null);
      const nextPinned = !book.pinned;
      await onImportBook({ ...book, pinned: nextPinned });
      onNotify(nextPinned ? `已置顶《${book.title}》` : `已取消置顶《${book.title}》`, 'info');
    };

    const handleImportWithCurrentFolder = async (book: BookRecord) => {
      const enriched = openFolderName ? { ...book, group: openFolderName } : book;
      await onImportBook(enriched);
    };

    const processFiles = async (files: File[]) => {
      const supported = files.filter((f) => isSupportedBookFileName(f.name));
      if (supported.length === 0) {
        onNotify('仅支持拖入 TXT / EPUB / MOBI / AZW3 / FB2 / MD / HTML / CBZ / ZIP 文件', 'error');
        return;
      }
      setImporting(true);
      let count = 0;
      try {
        let lastRecord: BookRecord | undefined;
        for (const file of supported) {
          const records = await importLocalFilesFromFile(file);
          for (const rec of records) {
            await handleImportWithCurrentFolder(rec);
            lastRecord = rec;
            count++;
          }
        }
        const folderSuffix = openFolderName ? `「${openFolderName}」` : '书架';
        if (count === 1 && lastRecord) {
          const detail = lastRecord.importSummary || `${lastRecord.chapters.length} 章`;
          onNotify(`已导入《${lastRecord.title}》至${folderSuffix}（${detail}）`, 'success');
        } else {
          onNotify(`已批量导入 ${count} 本书籍到${folderSuffix}`, 'success');
        }
      } catch (err) {
        onNotify(`导入失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setImporting(false);
      }
    };

    const handleLoadSample = async () => {
      setLoadingSample(true);
      try {
        const sample = await createSampleBook();
        await handleImportWithCurrentFolder(sample);
        onNotify(`已加载体验样书《${sample.title}》`, 'success');
        onOpenBook(openFolderName ? { ...sample, group: openFolderName } : sample);
      } catch (err) {
        onNotify(`加载样书失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setLoadingSample(false);
      }
    };

    const handleExport = async (book: BookRecord, format: ExportFormat) => {
      setCardMenu(null);
      try {
        const full = await hydrateBook(book);
        const res = await saveExportedBook(full, format);
        if (!res.cancelled) {
          onNotify(res.message, res.success ? 'success' : 'error');
        }
      } catch (err) {
        onNotify(`导出失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    };

    const handleCheckSingleBookUpdate = async (book: BookRecord) => {
      setCardMenu(null);
      if (!book.sourceUrl || busyBookId) return;
      setBusyBookId(book.id);
      try {
        const full = await hydrateBook(book);
        const res = await checkAndUpdateBook(full);
        await onImportBook(res.book);
        onNotify(
          res.addedCount > 0
            ? `《${book.title}》追更成功：新增 ${res.addedCount} ${book.kind === 'comic' ? '话' : '章'}`
            : `《${book.title}》已是最新章节`,
          res.addedCount > 0 ? 'success' : 'info'
        );
      } catch (err) {
        onNotify(`《${book.title}》追更失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setBusyBookId(null);
      }
    };

    const handleRetrySingleBookFailed = async (book: BookRecord) => {
      setCardMenu(null);
      if (!book.sourceUrl || busyBookId) return;
      setBusyBookId(book.id);
      try {
        const full = await hydrateBook(book);
        const res = await retryFailedChapters(full);
        if (res.fixedCount > 0) {
          await onImportBook(res.book);
          onNotify(
            `《${book.title}》已补抓 ${res.fixedCount} 章${res.remainingFailed > 0 ? `，剩余 ${res.remainingFailed} 章失败` : ''}`,
            'success'
          );
        } else {
          onNotify(`《${book.title}》暂未补抓到正文，建议稍后重试或换源`, 'info');
        }
      } catch (err) {
        onNotify(`补抓失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setBusyBookId(null);
      }
    };

    const handleCheckAllUpdates = async () => {
      if (updatingAll) return;
      const targets = books.filter((b) => Boolean(b.sourceUrl));
      if (targets.length === 0) {
        onNotify('书架暂无在线抓取的连载书籍', 'info');
        return;
      }
      setUpdatingAll(true);
      let updatedBooksCount = 0;
      let totalAdded = 0;
      try {
        for (const meta of targets) {
          try {
            const full = await hydrateBook(meta);
            const res = await checkAndUpdateBook(full);
            await onImportBook(res.book);
            if (res.addedCount > 0) {
              updatedBooksCount++;
              totalAdded += res.addedCount;
            }
          } catch {
            // 单本检测失败跳过，继续检测下一本
          }
        }
        onNotify(
          updatedBooksCount > 0
            ? `追更完成：${updatedBooksCount} 本书共新增 ${totalAdded} 章`
            : `已检查 ${targets.length} 本在线书籍，暂无新章`,
          updatedBooksCount > 0 ? 'success' : 'info'
        );
      } finally {
        setUpdatingAll(false);
      }
    };

    const handleDelete = (book: BookRecord) => {
      setCardMenu(null);
      setConfirmDialog({
        title: '移除书籍',
        message: `确定从书架移除《${book.title}》吗？移除后本地阅读记录将一并清除。`,
        confirmLabel: '确认移除',
        onConfirm: () => {
          setConfirmDialog(null);
          void (async () => {
            await onDeleteBook(book.id);
            onNotify(`已移除《${book.title}》`, 'info');
          })();
        },
      });
    };

    const handleDragEnter = (e: React.DragEvent) => {
      e.preventDefault();
      dragCounterRef.current += 1;
      if (e.dataTransfer.types.includes('Files')) {
        setIsDragging(true);
      }
    };

    const handleDragOver = (e: React.DragEvent) => {
      e.preventDefault();
    };

    const handleDragLeave = (e: React.DragEvent) => {
      e.preventDefault();
      dragCounterRef.current -= 1;
      if (dragCounterRef.current <= 0) {
        dragCounterRef.current = 0;
        setIsDragging(false);
      }
    };

    const handleDrop = async (e: React.DragEvent) => {
      e.preventDefault();
      dragCounterRef.current = 0;
      setIsDragging(false);
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length === 0) return;
      await processFiles(files);
    };

    const handleEnterFolder = (folderName: string) => {
      setCardMenu(null);
      setOpenFolderName(folderName);
      setSelectedBookIds(new Set());
    };

    const renderFolderGridCard = (summary: FolderCardSummary) => {
      const { folder, previewBooks, count } = summary;
      const menuId = `folder:${folder.name}`;
      const isMenuOpen = cardMenu?.kind === 'folder' && cardMenu.summary.folder.name === folder.name;
      return (
        <div
          key={menuId}
          className="group relative flex flex-col"
        >
          {/* 文件夹右上角操作菜单触发器 */}
          <div
            className="absolute right-1.5 top-3.5 z-20"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              title="文件夹操作"
              aria-label={`文件夹「${folder.name}」更多操作`}
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              onClick={(e) => {
                setHeaderMenuOpen(false);
                if (isMenuOpen) {
                  setCardMenu(null);
                } else {
                  const r = e.currentTarget.getBoundingClientRect();
                  setCardMenu({
                    kind: 'folder',
                    summary,
                    rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
                  });
                }
              }}
              className={`flex h-7 w-7 items-center justify-center rounded-full border border-paper-deep/60 bg-[#fffefa]/95 text-ink-600 shadow-sm transition hover:bg-brand hover:text-paper ${
                isMenuOpen ? 'opacity-100' : 'opacity-90 md:opacity-0 md:group-hover:opacity-100'
              }`}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleEnterFolder(folder.name)}
            className="flex flex-1 flex-col text-left focus:outline-none"
          >
            {/* 文件夹折页耳标 + 2×2 封面拼图主体 */}
            <div className="relative flex aspect-[5/7] w-full flex-col transition-transform duration-300 group-hover:-translate-y-0.5">
              <div className="ml-2 h-[10px] w-12 rounded-t-lg border border-b-0 border-paper-deep/75 bg-gradient-to-b from-[#ede4d3] to-[#f7f2e8]" />
              <div className="relative flex-1 overflow-hidden rounded-xl rounded-tl-sm border border-paper-deep/80 bg-gradient-to-br from-[#faf6ee] via-[#f5efe2] to-[#ebe2d2] p-1.5 shadow-book">
                {folder.pinned && (
                  <span className="absolute left-2 top-2 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full bg-seal text-white shadow-sm">
                    <Pin className="h-2.5 w-2.5" />
                  </span>
                )}
                <FolderThumbMosaic books={previewBooks} />
              </div>
            </div>

            <div className="mt-2.5 flex items-center gap-1 font-serif text-[13px] font-bold leading-snug text-brand sm:text-[14px]">
              <Folder className="h-3.5 w-3.5 shrink-0 text-seal/80" />
              <span className="truncate">{folder.name}</span>
            </div>
            <div className="mt-0.5 truncate text-[11px] text-ink-400">
              {count} 本藏书
            </div>
          </button>
        </div>
      );
    };

    const renderBookGridCard = (book: BookRecord) => {
      const pct = Math.round((book.progress?.fraction ?? 0) * 100);
      const isMenuOpen = cardMenu?.kind === 'book' && cardMenu.book.id === book.id;
      const isSelected = selectedBookIds.has(book.id);

      return (
        <div
          key={book.id}
          className="group relative flex flex-col"
        >
          {/* 批量选择模式勾选角标 */}
          {batchMode && (
            <button
              type="button"
              aria-label={isSelected ? `取消选中《${book.title}》` : `选中《${book.title}》`}
              onClick={(e) => {
                e.stopPropagation();
                toggleBookSelected(book.id);
              }}
              className={`absolute left-2 top-2 z-30 flex h-6 w-6 items-center justify-center rounded-full border-2 shadow-sm transition ${
                isSelected
                  ? 'border-seal bg-seal text-white'
                  : 'border-white/90 bg-black/35 text-transparent backdrop-blur-sm'
              }`}
            >
              <Check className="h-3.5 w-3.5" strokeWidth={3} />
            </button>
          )}

          {/* 右上角圆润悬浮更多按钮 */}
          {!batchMode && (
            <div
              className="absolute right-1.5 top-1.5 z-20"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                title="更多操作"
                aria-label={`《${book.title}》更多操作`}
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                onClick={(e) => {
                  setHeaderMenuOpen(false);
                  if (isMenuOpen) {
                    setCardMenu(null);
                  } else {
                    const r = e.currentTarget.getBoundingClientRect();
                    setCardMenu({
                      kind: 'book',
                      book,
                      rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
                    });
                  }
                }}
                className={`flex h-7 w-7 items-center justify-center rounded-full border border-white/30 bg-[#1c2330]/65 text-white backdrop-blur-md transition hover:bg-[#1c2330]/90 ${
                  isMenuOpen ? 'opacity-100' : 'opacity-90 md:opacity-0 md:group-hover:opacity-100'
                }`}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* 点击整卡：阅读或批量勾选 */}
          <button
            type="button"
            onClick={() => (batchMode ? toggleBookSelected(book.id) : onOpenBook(book))}
            className={`flex flex-1 flex-col rounded-xl text-left transition focus:outline-none ${
              batchMode && isSelected ? 'ring-2 ring-seal ring-offset-2 ring-offset-[#faf7f1]' : ''
            }`}
          >
            <div className="relative w-full">
              <BookCover book={book} hideBrandMark className="aspect-[5/7] w-full" />
              {book.newChapterBadge && book.newChapterBadge > 0 ? (
                <span className="absolute left-1.5 top-1.5 rounded-full bg-seal px-1.5 py-0.5 font-mono text-[10px] font-bold text-white shadow-sm">
                  +{book.newChapterBadge}新
                </span>
              ) : book.kind === 'comic' ? (
                <span className="absolute left-1.5 top-1.5 rounded bg-brand/80 px-1.5 py-0.5 text-[9px] font-medium text-paper backdrop-blur-sm">
                  漫画
                </span>
              ) : null}
              {(book.failedChapterCount ?? 0) > 0 && (
                <span className="absolute bottom-1.5 right-1.5 rounded bg-amber-600/95 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white shadow-sm">
                  待补{book.failedChapterCount}
                </span>
              )}
            </div>

            <div className="mt-2.5 flex items-center gap-1 font-serif text-[13px] font-bold leading-snug text-ink-900 sm:text-[14px]">
              {book.pinned && <Pin className="h-3 w-3 shrink-0 text-seal" />}
              <span className="truncate">{book.title}</span>
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-1.5 text-[11px] text-ink-400">
              <span className="truncate">
                {book.author || '佚名'}
                {display.mode === 'flat' && book.group ? ` · ${book.group}` : ''}
              </span>
              <span className={`shrink-0 font-mono text-[10px] ${pct > 0 ? 'font-medium text-seal' : ''}`}>
                {pct > 0 ? `${pct}%` : '未读'}
              </span>
            </div>

            {pct > 0 && (
              <div className="mt-1.5 h-[2px] w-full overflow-hidden rounded-full bg-paper-deep/40">
                <div
                  className="h-full rounded-full bg-seal transition-all duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </button>
        </div>
      );
    };

    const hasAnyVisibleContent =
      display.folderCards.length > 0 || display.visibleBooks.length > 0;

    return (
      <div
        className={`relative mx-auto max-w-6xl px-4 pt-5 md:px-9 md:py-8 ${
          batchMode ? 'pb-36 md:pb-24' : 'pb-12'
        }`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* 全区拖拽导入毛玻璃落区（Portal 挂载到 body） */}
        {isDragging &&
          createPortal(
            <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[#faf7f1]/85 p-6 backdrop-blur-md">
              <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-seal/60 bg-paper-card/95 px-12 py-12 text-center shadow-float">
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-seal-soft text-seal">
                  <UploadCloud className="h-8 w-8" />
                </div>
                <div className="font-serif text-xl font-bold text-brand">
                  {openFolderName ? `松开导入至「${openFolderName}」` : '松开即可导入书架'}
                </div>
                <p className="text-sm text-ink-500">
                  支持 TXT、EPUB、MOBI、AZW3、FB2、MD、HTML 及 CBZ/ZIP
                </p>
              </div>
            </div>,
            document.body
          )}

        {/* 顶部极简标题与精炼操作栏 */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate font-serif text-xl font-bold tracking-wide text-brand md:text-[26px]">
              {openFolderName ? openFolderName : '我的书架'}
            </h1>
            <p className="mt-0.5 text-xs text-ink-400">
              {openFolderName ? (
                <>共 {openFolderBookCount} 本藏书</>
              ) : (
                <>
                  {books.length} 部藏书
                  {allFolders.length > 0 ? ` · ${allFolders.length} 个文件夹` : ''}
                  {totalWords > 0
                    ? ` · ${
                        totalWords >= 10000
                          ? `${(totalWords / 10000).toFixed(1)} 万字`
                          : `${totalWords.toLocaleString()} 字`
                      }`
                    : ''}
                  {totalAnnotations > 0 ? ` · ${totalAnnotations} 批注` : ''}
                </>
              )}
            </p>
          </div>

          <div
            role="toolbar"
            aria-label="书架操作"
            className="flex shrink-0 items-center gap-2"
          >
            <div className="hidden shrink-0 rounded-xl border border-paper-line bg-paper-card/90 p-0.5 shadow-card sm:inline-flex">
              <button
                type="button"
                aria-label="网格视图"
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
                title="网格视图"
                className={`rounded-lg p-1.5 transition ${
                  viewMode === 'grid'
                    ? 'bg-brand text-paper shadow-sm'
                    : 'text-ink-400 hover:text-brand'
                }`}
              >
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="列表视图"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                title="列表视图"
                className={`rounded-lg p-1.5 transition ${
                  viewMode === 'list'
                    ? 'bg-brand text-paper shadow-sm'
                    : 'text-ink-400 hover:text-brand'
                }`}
              >
                <List className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {batchMode ? (
              <button
                type="button"
                onClick={exitBatchMode}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-seal px-3.5 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-seal-hover sm:text-sm"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>完成整理</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={importing}
                onClick={() => setImportModalOpen(true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-xs font-medium text-paper shadow-sm transition hover:bg-brand-hover disabled:opacity-60 sm:text-sm"
              >
                <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                <span>{importing ? '导入中...' : '导入'}</span>
              </button>
            )}

            {/* 更多书架管理操作收纳菜单 */}
            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                aria-label="更多书架操作"
                aria-haspopup="menu"
                aria-expanded={headerMenuOpen}
                title="更多书架操作"
                onClick={() => {
                  setCardMenu(null);
                  setHeaderMenuOpen((v) => !v);
                }}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border bg-paper-card/95 text-brand shadow-card transition hover:border-brand/40 hover:bg-paper-soft ${
                  headerMenuOpen ? 'border-brand/50 bg-paper-soft' : 'border-paper-line'
                }`}
              >
                {updatingAll ? (
                  <RefreshCw className="h-4 w-4 animate-spin text-seal" aria-hidden="true" />
                ) : (
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              {headerMenuOpen && (
                <div
                  role="menu"
                  aria-label="书架管理菜单"
                  className="animate-fade-in absolute right-0 top-11 z-50 w-44 overflow-hidden rounded-2xl border border-paper-line bg-[#fffefa] py-1.5 shadow-float"
                >
                  {!openFolderName && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        openCreateFolderModal();
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium text-ink-800 transition hover:bg-paper-soft hover:text-brand"
                    >
                      <FolderPlus className="h-4 w-4 text-ink-500" aria-hidden="true" />
                      <span>新建文件夹</span>
                    </button>
                  )}
                  {books.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        if (batchMode) {
                          exitBatchMode();
                        } else {
                          setBatchMode(true);
                          setSelectedBookIds(new Set());
                        }
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium text-ink-800 transition hover:bg-paper-soft hover:text-brand"
                    >
                      <CheckSquare className="h-4 w-4 text-ink-500" aria-hidden="true" />
                      <span>{batchMode ? '退出批量整理' : '批量整理书籍'}</span>
                    </button>
                  )}
                  {onlineBookCount > 0 && !openFolderName && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={updatingAll}
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        void handleCheckAllUpdates();
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium text-ink-800 transition hover:bg-paper-soft hover:text-brand disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-4 w-4 text-seal ${updatingAll ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{updatingAll ? '正在检查追更...' : '一键追更'}</span>
                    </button>
                  )}
                  {onOpenWidgetModal && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        onOpenWidgetModal();
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium text-ink-800 transition hover:bg-paper-soft hover:text-brand"
                    >
                      <Smartphone className="h-4 w-4 text-seal" aria-hidden="true" />
                      <span>桌面小组件</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      setBackupModalOpen(true);
                    }}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium text-ink-800 transition hover:bg-paper-soft hover:text-brand"
                  >
                    <ShieldCheck className="h-4 w-4 text-ink-500" aria-hidden="true" />
                    <span>备份同步</span>
                  </button>
                  <div className="my-1 h-px bg-paper-line/80 sm:hidden" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      setViewMode(viewMode === 'grid' ? 'list' : 'grid');
                    }}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium text-ink-800 transition hover:bg-paper-soft hover:text-brand sm:hidden"
                  >
                    {viewMode === 'grid' ? (
                      <List className="h-4 w-4 text-ink-500" aria-hidden="true" />
                    ) : (
                      <LayoutGrid className="h-4 w-4 text-ink-500" aria-hidden="true" />
                    )}
                    <span>{viewMode === 'grid' ? '切换列表视图' : '切换网格视图'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 文件夹内面包屑与管理操作栏 */}
        {openFolderName && (
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-paper-line bg-paper-card/90 px-3.5 py-2.5 shadow-card">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setOpenFolderName(null);
                  setSelectedBookIds(new Set());
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-paper-line bg-paper-soft/70 px-2.5 py-1 text-xs font-medium text-brand transition hover:border-brand/40 hover:bg-paper-soft"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回书架</span>
              </button>
              <span className="truncate font-serif text-sm font-bold text-brand">
                {openFolderName}
              </span>
              <span className="shrink-0 rounded-full bg-seal-soft px-2 py-0.5 font-mono text-[11px] font-semibold text-seal">
                {openFolderBookCount} 本
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setAddPickBookIds(new Set());
                  setAddBooksToFolderOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-card px-2.5 py-1 text-xs font-medium text-brand transition hover:border-brand/40 hover:bg-paper-soft"
              >
                <FolderPlus className="h-3.5 w-3.5 text-seal" />
                <span>添书</span>
              </button>
              <button
                type="button"
                onClick={() => openRenameFolderModal(openFolderName)}
                className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-card px-2.5 py-1 text-xs font-medium text-ink-700 transition hover:border-brand/40 hover:text-brand"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>重命名</span>
              </button>
              <button
                type="button"
                onClick={() => handleDissolveFolder(openFolderName)}
                className="inline-flex items-center gap-1 rounded-lg border border-seal/25 bg-seal-soft/60 px-2.5 py-1 text-xs font-medium text-seal transition hover:bg-seal-soft"
              >
                <FolderMinus className="h-3.5 w-3.5" />
                <span>解散</span>
              </button>
            </div>
          </div>
        )}

        {/* 统一搜索、筛选与排序单行控制条 */}
        {(books.length > 0 || allFolders.length > 0) && (
          <div className="mt-4 flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
            <div className="relative md:w-64">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索书名、作者或文件夹..."
                className="w-full rounded-xl border border-paper-line/90 bg-paper-card/90 py-2 pl-9 pr-8 text-xs text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-brand/50 focus:bg-paper-card focus:ring-2 focus:ring-brand/10 sm:text-sm"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-400 hover:bg-paper-soft hover:text-brand"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="no-scrollbar flex items-center justify-between gap-2 overflow-x-auto pb-0.5 md:justify-end">
              {!openFolderName ? (
                <div className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-paper-line/80 bg-paper-soft/55 p-0.5">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'pinned', label: '置顶' },
                      { id: 'novel', label: '小说' },
                      { id: 'comic', label: '漫画' },
                    ] as Array<{ id: ShelfFilterId; label: string }>
                  ).map((chip) => {
                    const active = activeFilter === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => setActiveFilter(chip.id)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                          active
                            ? 'bg-paper-card text-brand shadow-sm ring-1 ring-paper-line/80'
                            : 'text-ink-500 hover:text-brand'
                        }`}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="truncate text-xs text-ink-500">
                  {batchMode ? `已选 ${selectedBookIds.size} 本` : '点击书卡阅读'}
                </div>
              )}

              <div className="flex shrink-0 items-center gap-1.5">
                {!openFolderName && allFolders.length > 0 && activeFilter === 'all' && !query.trim() && (
                  <button
                    type="button"
                    onClick={handleToggleCollapseFolders}
                    title={collapseFolders ? '切换为平铺显示全部书籍' : '切换为文件夹折叠显示'}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                      collapseFolders
                        ? 'border-brand/30 bg-paper-card text-brand'
                        : 'border-paper-line bg-paper-soft/75 text-ink-600 hover:text-brand'
                    }`}
                  >
                    <Folder className="h-3.5 w-3.5 text-seal/85" aria-hidden="true" />
                    <span className="hidden sm:inline">{collapseFolders ? '折叠夹' : '平铺'}</span>
                  </button>
                )}
                <label className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-card/90 px-2 py-1.5 text-xs text-ink-600">
                  <ArrowUpDown className="h-3 w-3 text-ink-400" aria-hidden="true" />
                  <select
                    aria-label="书籍排序方式"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as ShelfSortBy)}
                    className="bg-transparent text-xs outline-none"
                  >
                    <option value="recent">最近阅读</option>
                    <option value="added">最近添加</option>
                    <option value="progress">阅读进度</option>
                    <option value="title">按书名</option>
                  </select>
                </label>
              </div>
            </div>
          </div>
        )}

        {/* 紧凑单行「继续阅读」聚焦条（把首屏主体空间留给书架封面） */}
        {featuredBook && !batchMode && (
          <section className="mt-4 rounded-2xl border border-paper-line/90 bg-gradient-to-r from-[#fffefa] via-[#fcf8f0] to-[#f6efe2] px-3.5 py-3 shadow-card transition hover:border-brand/30 sm:px-4 sm:py-3.5">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={() => onOpenBook(featuredBook)}
                className="group w-11 shrink-0 focus:outline-none sm:w-12"
              >
                <BookCover book={featuredBook} hideBrandMark compact className="aspect-[5/7] w-full" />
              </button>

              <button
                type="button"
                onClick={() => onOpenBook(featuredBook)}
                className="min-w-0 flex-1 text-left focus:outline-none"
              >
                <div className="flex items-center gap-2">
                  <span className="shrink-0 rounded bg-seal-soft px-1.5 py-0.5 text-[10px] font-semibold text-seal">
                    最近阅读
                  </span>
                  <h2 className="truncate font-serif text-sm font-bold text-brand sm:text-base">
                    {featuredBook.title}
                  </h2>
                </div>
                <div className="mt-1 truncate text-xs text-ink-500">
                  {featuredChapter}
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="h-1 flex-1 max-w-[180px] overflow-hidden rounded-full bg-paper-deep/50">
                    <div
                      className="h-full rounded-full bg-seal transition-all duration-300"
                      style={{ width: `${Math.max(featuredPct, featuredPct > 0 ? 3 : 0)}%` }}
                    />
                  </div>
                  <span className="font-mono text-[11px] font-medium text-ink-500">
                    {featuredPct}%
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onOpenBook(featuredBook)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-xs font-medium text-paper shadow-sm transition hover:bg-brand-hover sm:px-4 sm:text-sm"
              >
                <BookOpen className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
                <span>{featuredPct > 0 ? '继续' : '阅读'}</span>
              </button>
            </div>
          </section>
        )}

        {/* 书架主体 */}
        {!hasAnyVisibleContent ? (
          <div className="mt-8 flex flex-col items-center justify-center rounded-3xl border border-dashed border-paper-deep/90 bg-paper-card/70 px-6 py-14 text-center shadow-card md:py-16">
            <img
              src="/app-icon.png"
              alt="墨铸阅读"
              className="h-20 w-20 rounded-2xl shadow-soft ring-1 ring-paper-deep/50"
            />
            <h2 className="mt-5 font-serif text-xl font-bold text-brand">
              {openFolderName
                ? `「${openFolderName}」还是空的`
                : books.length === 0
                  ? '一卷书香，由此开始'
                  : '未找到匹配的书籍'}
            </h2>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-500">
              {openFolderName
                ? '你可以点击「添书入夹」把书架里已有的书移进来，或直接导入本地书自动归入该文件夹。'
                : books.length === 0
                  ? '你可以前往「抓书工坊」输入小说目录网址自动抓取打包，拖拽或导入本地电子书，或者先一键加载内置样书体验 foliate-js 排版。'
                  : '换个书名或作者关键词试试吧。'}
            </p>
            {openFolderName ? (
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setAddPickBookIds(new Set());
                    setAddBooksToFolderOpen(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-paper shadow-sm transition hover:bg-brand-hover"
                >
                  <FolderPlus className="h-4 w-4" />
                  <span>添书入夹</span>
                </button>
                <button
                  type="button"
                  onClick={() => setImportModalOpen(true)}
                  className="inline-flex items-center gap-2 rounded-xl border border-paper-deep bg-paper-card px-5 py-2.5 text-sm font-medium text-ink-800 transition hover:bg-paper-soft"
                >
                  <FilePlus2 className="h-4 w-4" />
                  <span>导入本地书到此夹</span>
                </button>
              </div>
            ) : (
              books.length === 0 && (
                <div className="mt-7 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    disabled={loadingSample}
                    onClick={handleLoadSample}
                    className="inline-flex items-center gap-2 rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-paper shadow-sm transition hover:bg-brand-hover disabled:opacity-60"
                  >
                    <BookOpen className="h-4 w-4" />
                    <span>{loadingSample ? '加载中...' : '一键加载体验样书'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onGoScraper}
                    className="inline-flex items-center gap-2 rounded-xl bg-seal px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-seal-hover"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>前往抓书工坊</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportModalOpen(true)}
                    className="inline-flex items-center gap-2 rounded-xl border border-paper-deep bg-paper-card px-5 py-2.5 text-sm font-medium text-ink-800 transition hover:bg-paper-soft"
                  >
                    <FilePlus2 className="h-4 w-4" />
                    <span>导入本地书</span>
                  </button>
                </div>
              )
            )}
          </div>
        ) : viewMode === 'grid' ? (
          <div className="mt-5">
            {(featuredBook || openFolderName || display.folderCards.length > 0) && (
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[11px] font-semibold tracking-wider text-ink-400">
                  {openFolderName
                    ? `夹内藏书 · ${display.visibleBooks.length}`
                    : display.mode === 'root' && display.folderCards.length > 0
                      ? `文件夹 ${display.folderCards.length} · 书籍 ${display.visibleBooks.length}`
                      : `全部藏书 · ${display.visibleBooks.length}`}
                </h3>
              </div>
            )}
            <div className="grid grid-cols-3 gap-x-3.5 gap-y-5 sm:grid-cols-4 md:gap-x-5 lg:grid-cols-5 xl:grid-cols-6">
              {display.folderCards.map((card) => renderFolderGridCard(card))}
              {display.visibleBooks.map((book) => renderBookGridCard(book))}
            </div>
          </div>
        ) : (
          <div className="mt-6 divide-y divide-paper-line/80 rounded-2xl border border-paper-line bg-paper-card/90 shadow-card">
            {display.folderCards.map(({ folder, previewBooks, count }) => (
              <div
                key={`folder-list:${folder.name}`}
                className="group flex items-center gap-3 px-4 py-3 transition hover:bg-paper-soft/50"
              >
                <button
                  type="button"
                  onClick={() => handleEnterFolder(folder.name)}
                  className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                >
                  <div className="h-14 w-12 shrink-0 overflow-hidden rounded-lg border border-paper-deep/75 bg-paper-soft/70 shadow-sm">
                    <FolderThumbMosaic books={previewBooks} compact />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-serif text-base font-bold text-brand">
                      {folder.pinned && <Pin className="h-3 w-3 shrink-0 text-seal" />}
                      <Folder className="h-3.5 w-3.5 shrink-0 text-seal/85" />
                      <span className="truncate">{folder.name}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-ink-500">
                      文件夹 · {count} 本藏书
                    </div>
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openRenameFolderModal(folder.name)}
                    title="重命名文件夹"
                    className="rounded-lg p-2 text-ink-400 transition hover:bg-paper-soft hover:text-brand"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDissolveFolder(folder.name)}
                    title={count > 0 ? '解散文件夹' : '删除文件夹'}
                    className="rounded-lg p-2 text-ink-400 transition hover:bg-seal-soft hover:text-seal"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}

            {display.visibleBooks.map((book) => {
              const pct = Math.round((book.progress?.fraction ?? 0) * 100);
              const isSelected = selectedBookIds.has(book.id);
              return (
                <div
                  key={book.id}
                  className={`group flex items-center gap-3 px-4 py-3.5 transition hover:bg-paper-soft/45 ${
                    batchMode && isSelected ? 'bg-seal-soft/35' : ''
                  }`}
                >
                  {batchMode && (
                    <button
                      type="button"
                      onClick={() => toggleBookSelected(book.id)}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition ${
                        isSelected
                          ? 'border-seal bg-seal text-white'
                          : 'border-paper-deep bg-paper-card text-transparent'
                      }`}
                    >
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => (batchMode ? toggleBookSelected(book.id) : onOpenBook(book))}
                    className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                  >
                    <BookCover book={book} compact className="h-[68px] w-12 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 truncate font-serif text-base font-bold text-ink-900">
                        {book.pinned && <Pin className="h-3 w-3 shrink-0 text-seal" />}
                        <span className="truncate">{book.title}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-ink-500">
                        {book.author || '佚名'} · {ORIGIN_LABEL[book.origin]} · {formatBookStats(book)}
                        {display.mode === 'flat' && book.group ? ` · ${book.group}` : ''}
                      </div>
                      <div className="mt-2 flex items-center gap-2.5">
                        <div className="h-1 w-28 overflow-hidden rounded-full bg-paper-deep/45">
                          <div className="h-full rounded-full bg-seal" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="font-mono text-[11px] text-ink-500">已读 {pct}%</span>
                      </div>
                    </div>
                  </button>

                  {!batchMode && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setNewMoveFolderDraft('');
                          setMoveTargetBooks([book]);
                        }}
                        title="移至文件夹"
                        className="rounded-lg p-2 text-ink-400 transition hover:bg-paper-soft hover:text-brand"
                      >
                        <FolderInput className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExport(book, book.kind === 'comic' ? 'cbz' : 'epub')}
                        className="hidden items-center gap-1 rounded-lg border border-paper-line bg-paper-card px-2.5 py-1.5 text-xs font-medium text-brand transition hover:border-brand/40 sm:inline-flex"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{book.kind === 'comic' ? 'CBZ' : 'EPUB'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(book)}
                        title="移除"
                        className="rounded-lg p-2 text-ink-400 transition hover:bg-seal-soft hover:text-seal"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 底部悬浮批量操作栏（Portal 挂载到 body，避开移动端底部导航栏） */}
        {batchMode &&
          createPortal(
            <div className="fixed inset-x-3 bottom-[72px] z-40 mx-auto max-w-xl rounded-2xl border border-paper-line bg-[#fffefa]/95 px-3 py-2.5 shadow-float backdrop-blur-xl md:bottom-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleToggleSelectAllVisible}
                    className="rounded-lg border border-paper-line bg-paper-soft/75 px-2.5 py-1 text-xs font-medium text-brand transition hover:border-brand/40"
                  >
                    {allVisibleSelected ? '取消全选' : '全选本页'}
                  </button>
                  <span className="text-xs font-medium text-ink-600">
                    已选 <strong className="font-mono text-seal">{selectedBookIds.size}</strong> 本
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={selectedBooks.length === 0}
                    onClick={() => {
                      setNewMoveFolderDraft('');
                      setMoveTargetBooks(selectedBooks);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1.5 text-xs font-medium text-paper transition hover:bg-brand-hover disabled:opacity-40"
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                    <span>移至文件夹</span>
                  </button>
                  {openFolderName && (
                    <button
                      type="button"
                      disabled={selectedBooks.length === 0}
                      onClick={handleBatchRemoveFromFolder}
                      className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-card px-2.5 py-1.5 text-xs font-medium text-ink-700 transition hover:bg-paper-soft disabled:opacity-40"
                    >
                      <FolderMinus className="h-3.5 w-3.5" />
                      <span>移出</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={selectedBooks.length === 0}
                    onClick={handleBatchDelete}
                    className="inline-flex items-center gap-1 rounded-lg border border-seal/30 bg-seal-soft/70 px-2.5 py-1.5 text-xs font-medium text-seal transition hover:bg-seal-soft disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>删除</span>
                  </button>
                  <button
                    type="button"
                    onClick={exitBatchMode}
                    className="rounded-lg border border-paper-line px-2.5 py-1.5 text-xs font-medium text-ink-600 transition hover:bg-paper-soft"
                  >
                    完成
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )}

        {/* 新建 / 重命名文件夹弹窗（Portal 挂载） */}
        {folderModalState &&
          createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center bg-black/35 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
              onClick={() => setFolderModalState(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={folderModalState.mode === 'create' ? '新建书架文件夹' : '重命名文件夹'}
                className="animate-slide-up safe-bottom w-full max-w-md rounded-t-3xl border border-paper-line bg-[#fffefa] p-5 shadow-float sm:rounded-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-serif text-base font-bold text-brand">
                    {folderModalState.mode === 'create' ? '新建书架文件夹' : '重命名文件夹'}
                  </h3>
                  <button
                    type="button"
                    aria-label="关闭弹窗"
                    onClick={() => setFolderModalState(null)}
                    className="rounded-lg p-1 text-ink-400 hover:bg-paper-soft"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <input
                  type="text"
                  autoFocus
                  maxLength={24}
                  value={folderNameDraft}
                  onChange={(e) => setFolderNameDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleSubmitFolderModal()}
                  placeholder="输入文件夹名称（如：武侠收藏）"
                  className="w-full rounded-xl border border-paper-line bg-paper-card px-3 py-2 text-sm outline-none focus:border-brand"
                />

                {folderModalState.mode === 'create' && (
                  <>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {FOLDER_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setFolderNameDraft(preset)}
                          className="rounded-full border border-paper-line bg-paper-soft/60 px-2.5 py-0.5 text-[11px] text-ink-700 hover:border-brand/40"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>

                    {books.length > 0 && (
                      <div className="mt-4">
                        <div className="mb-2 flex items-center justify-between text-xs text-ink-500">
                          <span>顺便勾选要放入的书籍（可选）</span>
                          <span className="font-mono text-seal">
                            已选 {folderPickBookIds.size} 本
                          </span>
                        </div>
                        <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-paper-line bg-paper-card/60 p-2 scrollbar-thin">
                          {books.map((b) => {
                            const checked = folderPickBookIds.has(b.id);
                            return (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => {
                                  setFolderPickBookIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(b.id)) next.delete(b.id);
                                    else next.add(b.id);
                                    return next;
                                  });
                                }}
                                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                                  checked
                                    ? 'bg-seal-soft/70 text-brand'
                                    : 'text-ink-700 hover:bg-paper-soft'
                                }`}
                              >
                                <span
                                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                    checked
                                      ? 'border-seal bg-seal text-white'
                                      : 'border-paper-deep bg-white text-transparent'
                                  }`}
                                >
                                  <Check className="h-3 w-3" strokeWidth={3} />
                                </span>
                                <span className="min-w-0 flex-1 truncate font-medium">
                                  {b.title}
                                </span>
                                {b.group && (
                                  <span className="shrink-0 text-[10px] text-ink-400">
                                    原：{b.group}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setFolderModalState(null)}
                    className="rounded-xl border border-paper-line px-3.5 py-2 text-xs text-ink-600"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSubmitFolderModal()}
                    className="rounded-xl bg-brand px-4 py-2 text-xs font-medium text-paper"
                  >
                    {folderModalState.mode === 'create' ? '确认创建' : '保存名称'}
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )}

        {/* 移至文件夹弹窗（支持单本 / 批量，Portal 挂载） */}
        {moveTargetBooks &&
          createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center bg-black/35 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
              onClick={() => setMoveTargetBooks(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="移至文件夹"
                className="animate-slide-up safe-bottom w-full max-w-sm rounded-t-3xl border border-paper-line bg-[#fffefa] p-5 shadow-float sm:rounded-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-serif text-base font-bold text-brand">移至文件夹</h3>
                  <button
                    type="button"
                    aria-label="关闭弹窗"
                    onClick={() => setMoveTargetBooks(null)}
                    className="rounded-lg p-1 text-ink-400 hover:bg-paper-soft"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <p className="mb-3 truncate text-xs text-ink-500">
                  {moveTargetBooks.length === 1
                    ? `《${moveTargetBooks[0].title}》`
                    : `已选 ${moveTargetBooks.length} 本书籍`}
                </p>

                <div className="max-h-48 space-y-1.5 overflow-y-auto scrollbar-thin">
                  <button
                    type="button"
                    onClick={() => void handleMoveBooksToFolder(undefined)}
                    className="flex w-full items-center gap-2 rounded-xl border border-paper-line bg-paper-card px-3 py-2 text-left text-xs font-medium text-ink-700 transition hover:border-brand/40 hover:bg-paper-soft"
                  >
                    <FolderMinus className="h-4 w-4 text-ink-400" />
                    <span>移出文件夹（放回主书架）</span>
                  </button>
                  {allFolders.map((f) => {
                    const currentSingle =
                      moveTargetBooks.length === 1 &&
                      normalizeFolderName(moveTargetBooks[0].group || '') === f.name;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => void handleMoveBooksToFolder(f.name)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition ${
                          currentSingle
                            ? 'border-seal/40 bg-seal-soft/60 text-brand'
                            : 'border-paper-line bg-paper-card text-ink-800 hover:border-brand/40 hover:bg-paper-soft'
                        }`}
                      >
                        <span className="inline-flex min-w-0 items-center gap-2 truncate">
                          <Folder className="h-4 w-4 shrink-0 text-seal/85" />
                          <span className="truncate">{f.name}</span>
                        </span>
                        {currentSingle && (
                          <span className="shrink-0 text-[10px] font-semibold text-seal">当前</span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3.5 border-t border-paper-line/80 pt-3">
                  <div className="mb-1.5 text-[11px] font-medium text-ink-500">
                    或新建文件夹并直接移入
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      maxLength={24}
                      value={newMoveFolderDraft}
                      onChange={(e) => setNewMoveFolderDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newMoveFolderDraft.trim()) {
                          void handleMoveBooksToFolder(newMoveFolderDraft);
                        }
                      }}
                      placeholder="新文件夹名..."
                      className="min-w-0 flex-1 rounded-xl border border-paper-line bg-paper-card px-3 py-2 text-xs outline-none focus:border-brand"
                    />
                    <button
                      type="button"
                      disabled={!newMoveFolderDraft.trim()}
                      onClick={() => void handleMoveBooksToFolder(newMoveFolderDraft)}
                      className="shrink-0 rounded-xl bg-brand px-3 py-2 text-xs font-medium text-paper disabled:opacity-40"
                    >
                      创建并移入
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )}

        {/* 添书入夹弹窗（Portal 挂载） */}
        {addBooksToFolderOpen &&
          openFolderName &&
          createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center bg-black/35 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
              onClick={() => setAddBooksToFolderOpen(false)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={`添加书籍至「${openFolderName}」`}
                className="animate-slide-up safe-bottom w-full max-w-md rounded-t-3xl border border-paper-line bg-[#fffefa] p-5 shadow-float sm:rounded-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-serif text-base font-bold text-brand">
                    添加书籍至「{openFolderName}」
                  </h3>
                  <button
                    type="button"
                    aria-label="关闭弹窗"
                    onClick={() => setAddBooksToFolderOpen(false)}
                    className="rounded-lg p-1 text-ink-400 hover:bg-paper-soft"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                {booksOutsideCurrentFolder.length === 0 ? (
                  <p className="py-6 text-center text-xs text-ink-500">
                    书架上的所有书籍都已经在此文件夹中了
                  </p>
                ) : (
                  <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-xl border border-paper-line bg-paper-card/60 p-2 scrollbar-thin">
                    {booksOutsideCurrentFolder.map((b) => {
                      const checked = addPickBookIds.has(b.id);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => {
                            setAddPickBookIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(b.id)) next.delete(b.id);
                              else next.add(b.id);
                              return next;
                            });
                          }}
                          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                            checked
                              ? 'bg-seal-soft/70 text-brand'
                              : 'text-ink-700 hover:bg-paper-soft'
                          }`}
                        >
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                              checked
                                ? 'border-seal bg-seal text-white'
                                : 'border-paper-deep bg-white text-transparent'
                            }`}
                          >
                            <Check className="h-3 w-3" strokeWidth={3} />
                          </span>
                          <span className="min-w-0 flex-1 truncate font-medium">{b.title}</span>
                          <span className="shrink-0 text-[10px] text-ink-400">
                            {b.group ? `原：${b.group}` : '主书架'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setAddBooksToFolderOpen(false)}
                    className="rounded-xl border border-paper-line px-3.5 py-2 text-xs text-ink-600"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={addPickBookIds.size === 0}
                    onClick={() => void handleConfirmAddBooksToFolder()}
                    className="rounded-xl bg-brand px-4 py-2 text-xs font-medium text-paper disabled:opacity-40"
                  >
                    移入所选（{addPickBookIds.size}）
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )}

        {/* 本地书导入中心弹窗（若在文件夹内打开，导入自动归入当前文件夹） */}
        {importModalOpen && (
          <LocalImportModal
            existingBooks={books}
            onImportBook={handleImportWithCurrentFolder}
            onOpenBook={onOpenBook}
            onClose={() => setImportModalOpen(false)}
            onNotify={onNotify}
          />
        )}

        {/* 卡片操作菜单（Portal：移动端底部抽屉防任何边缘裁切，桌面端视口钳制浮窗） */}
        {cardMenu &&
          createPortal(
            (() => {
              const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 640;
              const menuW = 172;
              const estH = cardMenu.kind === 'folder' ? 185 : 320;
              const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
              const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
              const clampedLeft = Math.max(8, Math.min(cardMenu.rect.right - menuW, vw - menuW - 8));
              const openAbove = cardMenu.rect.bottom + estH + 12 > vh && cardMenu.rect.top > estH + 12;
              const clampedTop = openAbove
                ? Math.max(8, cardMenu.rect.top - estH - 6)
                : Math.min(vh - estH - 8, cardMenu.rect.bottom + 6);

              const renderMenuItems = () => {
                if (cardMenu.kind === 'folder') {
                  const { folder, count } = cardMenu.summary;
                  return (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => handleEnterFolder(folder.name)}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs font-medium text-brand hover:bg-paper-soft sm:px-3.5 sm:py-2"
                      >
                        <FolderOpen className="h-4 w-4 text-seal sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                        <span>打开文件夹</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => openRenameFolderModal(folder.name)}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand sm:px-3.5 sm:py-2"
                      >
                        <Pencil className="h-4 w-4 text-ink-400 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                        <span>重命名</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => handleToggleFolderPinned(folder.name)}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand sm:px-3.5 sm:py-2"
                      >
                        <Pin className="h-4 w-4 text-ink-400 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                        <span>{folder.pinned ? '取消置顶' : '置顶文件夹'}</span>
                      </button>
                      <div className="my-1 h-px bg-paper-line/80" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => handleDissolveFolder(folder.name)}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-seal hover:bg-seal-soft sm:px-3.5 sm:py-2"
                      >
                        <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                        <span>{count > 0 ? '解散文件夹' : '删除文件夹'}</span>
                      </button>
                    </>
                  );
                }

                const b = cardMenu.book;
                const bPct = Math.round((b.progress?.fraction ?? 0) * 100);
                return (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCardMenu(null);
                        onOpenBook(b);
                      }}
                      className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs font-medium text-brand hover:bg-paper-soft sm:px-3.5 sm:py-2"
                    >
                      <BookOpen className="h-4 w-4 text-seal sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                      <span>{bPct > 0 ? '继续阅读' : '开始阅读'}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleTogglePin(b)}
                      className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand sm:px-3.5 sm:py-2"
                    >
                      <Pin className="h-4 w-4 text-ink-400 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                      <span>{b.pinned ? '取消置顶' : '置顶书籍'}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCardMenu(null);
                        setNewMoveFolderDraft('');
                        setMoveTargetBooks([b]);
                      }}
                      className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand sm:px-3.5 sm:py-2"
                    >
                      <FolderInput className="h-4 w-4 text-ink-400 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                      <span>移至文件夹</span>
                    </button>
                    {b.sourceUrl && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busyBookId === b.id}
                        onClick={() => void handleCheckSingleBookUpdate(b)}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand disabled:opacity-50 sm:px-3.5 sm:py-2"
                      >
                        <RefreshCw
                          className={`h-4 w-4 text-seal sm:h-3.5 sm:w-3.5 ${busyBookId === b.id ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>检查更新（追更）</span>
                      </button>
                    )}
                    {b.sourceUrl && (b.failedChapterCount ?? 0) > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busyBookId === b.id}
                        onClick={() => void handleRetrySingleBookFailed(b)}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-seal hover:bg-seal-soft disabled:opacity-50 sm:px-3.5 sm:py-2"
                      >
                        <Wrench className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                        <span>补抓 {b.failedChapterCount} 失败章</span>
                      </button>
                    )}
                    <div className="my-1 h-px bg-paper-line/80" />
                    {getExportOptions(b).map((opt) => (
                      <button
                        key={opt.fmt}
                        type="button"
                        role="menuitem"
                        onClick={() => void handleExport(b, opt.fmt)}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand sm:px-3.5 sm:py-2"
                      >
                        <Download className="h-4 w-4 text-ink-400 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                    <div className="my-1 h-px bg-paper-line/80" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleDelete(b)}
                      className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-xs text-seal hover:bg-seal-soft sm:px-3.5 sm:py-2"
                    >
                      <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                      <span>移除书籍</span>
                    </button>
                  </>
                );
              };

              if (isDesktop) {
                return (
                  <div
                    role="menu"
                    aria-label={cardMenu.kind === 'folder' ? '文件夹操作菜单' : '书籍操作菜单'}
                    style={{ left: `${clampedLeft}px`, top: `${clampedTop}px`, width: `${menuW}px` }}
                    onClick={(e) => e.stopPropagation()}
                    className="animate-fade-in fixed z-[60] overflow-hidden rounded-2xl border border-paper-line bg-[#fffefa] py-1.5 shadow-float"
                  >
                    {renderMenuItems()}
                  </div>
                );
              }

              return (
                <div
                  className="fixed inset-0 z-[60] flex items-end justify-center bg-black/35 backdrop-blur-[1px]"
                  onClick={() => setCardMenu(null)}
                >
                  <div
                    role="menu"
                    aria-label={cardMenu.kind === 'folder' ? '文件夹操作菜单' : '书籍操作菜单'}
                    onClick={(e) => e.stopPropagation()}
                    className="animate-slide-up safe-bottom max-h-[78dvh] w-full overflow-y-auto rounded-t-3xl border-t border-paper-line bg-[#fffefa] pb-3 pt-2 shadow-float"
                  >
                    <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-paper-deep/70" />
                    <div className="flex items-center justify-between border-b border-paper-line/80 px-4 pb-2.5">
                      <div className="min-w-0 pr-3">
                        <div className="truncate font-serif text-sm font-bold text-brand">
                          {cardMenu.kind === 'folder'
                            ? `文件夹 · ${cardMenu.summary.folder.name}`
                            : cardMenu.book.title}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-ink-400">
                          {cardMenu.kind === 'folder'
                            ? `${cardMenu.summary.count} 本藏书`
                            : `${cardMenu.book.author || '佚名'} · ${formatBookStats(cardMenu.book)}`}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label="关闭操作菜单"
                        onClick={() => setCardMenu(null)}
                        className="rounded-lg p-1.5 text-ink-400 hover:bg-paper-soft hover:text-brand"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="py-1">{renderMenuItems()}</div>
                  </div>
                </div>
              );
            })(),
            document.body
          )}

        {/* 数据整库备份与 WebDAV 云同步弹窗 */}
        {backupModalOpen && (
          <BackupModal
            bookCount={books.length}
            onRestored={async () => {
              setStoredFolders(loadShelfFolders());
              await onRefreshAll?.();
            }}
            onClose={() => setBackupModalOpen(false)}
            onNotify={onNotify}
          />
        )}

        {/* 统一应用内确认弹窗 */}
        {confirmDialog && (
          <ConfirmDialog
            title={confirmDialog.title}
            message={confirmDialog.message}
            confirmLabel={confirmDialog.confirmLabel}
            onConfirm={confirmDialog.onConfirm}
            onCancel={() => setConfirmDialog(null)}
          />
        )}
      </div>
    );
  }
);
