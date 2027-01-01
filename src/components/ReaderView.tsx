import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowUpDown,
  BookOpenText,
  Bookmark,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Headphones,
  Highlighter,
  List,
  Loader2,
  Moon,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  Replace,
  Search,
  Settings2,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { FoliateTocItem } from 'foliate-js/view.js';
import { FoliateReader, type FoliateReaderHandle, type SearchResultItem } from './FoliateReader';
import { NativeReader, type NativeReaderHandle } from './NativeReader';
import { ReaderSettingsPanel, type SettingsTabId } from './ReaderSettingsPanel';
import { QuickReplaceModal } from './QuickReplaceModal';
import { resolveThemePalette } from '../lib/themes';
import { generateEpub } from '../lib/exporters';
import { saveExportedBook, saveExportedFile } from '../lib/clientExporter';
import { sortChaptersByNumber } from '../lib/parser';
import { checkAndUpdateBook, findFailedChapterIndices, retryFailedChapters } from '../lib/scraper';
import { isFailedChapter } from '../lib/storage';
import {
  restoreDefaultAndroidSystemBars,
  syncAndroidBackgroundTask,
  syncAndroidMediaState,
  syncAndroidSystemBars,
} from '../lib/androidBridge';
import {
  DICTIONARY_SOURCES,
  buildDictionaryUrl,
  lookupDictionary,
  type DictionaryLookupResult,
} from '../lib/dictionary';
import {
  getReplaceRulesSignature,
  loadReplaceRules,
  purifyBook,
  subscribeReplaceRulesChange,
  upsertReplaceRule,
} from '../lib/purify';
import {
  AISPEECH_VOICES,
  isTtsSupported,
  listTtsVoices,
  loadTtsPrefs,
  prefetchTtsText,
  saveTtsPrefs,
  speakText,
  stopTts,
  type TtsPrefs,
  type TtsVoiceOption,
} from '../lib/tts';
import type {
  Annotation,
  AnnotationColor,
  BookRecord,
  ExportFormat,
  PageTurnMode,
  ReaderSettings,
} from '../types';

declare global {
  interface Window {
    __inkforgeVolumeKey?: (dir: 'up' | 'down') => void;
  }
}

const NOTE_COLORS: Array<{ id: AnnotationColor; label: string; hex: string }> = [
  { id: 'amber', label: '琥珀', hex: '#d99b26' },
  { id: 'jade', label: '青竹', hex: '#2d8a68' },
  { id: 'rose', label: '朱砂', hex: '#c24531' },
  { id: 'sky', label: '天青', hex: '#3b82c4' },
];

type DrawerTab = null | 'toc' | 'search' | 'bookmarks' | 'settings' | 'export';

export interface ReaderViewHandle {
  handleBack: () => boolean;
}

interface ReaderViewProps {
  book: BookRecord;
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onSaveBook: (updated: BookRecord) => Promise<void>;
  onClose: () => void;
  onOpenPurifyRules?: () => void;
  onSwitchSource?: (bookTitle: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const ReaderView = forwardRef<ReaderViewHandle, ReaderViewProps>(function ReaderView(
  { book, settings, onUpdateSettings, onSaveBook, onClose, onOpenPurifyRules, onSwitchSource, onNotify },
  ref
) {
  const [chromeVisible, setChromeVisible] = useState(true);
  const [drawer, setDrawer] = useState<DrawerTab>(null);
  const [rawEpubBlob, setRawEpubBlob] = useState<Blob | undefined>(book.epubBlob);
  const [purifiedEpubBlob, setPurifiedEpubBlob] = useState<Blob | undefined>(undefined);
  const [purifiedEpubKey, setPurifiedEpubKey] = useState<string>('');
  const [preparingEpub, setPreparingEpub] = useState(false);
  const epubGenIdRef = useRef(0);
  const [updatingBook, setUpdatingBook] = useState(false);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [purifyVersion, setPurifyVersion] = useState(0);

  useEffect(() => subscribeReplaceRulesChange(() => setPurifyVersion((v) => v + 1)), []);

  const purifyEnabled = settings.purifyEnabled !== false;
  const activePurifyCount = useMemo(
    () => loadReplaceRules().filter((r) => r.isEnabled).length,
    [purifyVersion]
  );
  const purifySignature = useMemo(
    () => `${book.id}:${book.updatedAt}:${purifyEnabled ? getReplaceRulesSignature() : 'off'}`,
    [book.id, book.updatedAt, purifyEnabled, purifyVersion]
  );
  const purifiedResult = useMemo(
    () => (purifyEnabled ? purifyBook(book) : { book, changed: false, removedChars: 0 }),
    // 仅在正文内容或净化规则变更时重算，避免翻页/保存进度触发全书正则重洗
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book.id, book.kind, book.title, book.sourceUrl, book.chapters, purifyEnabled, purifyVersion]
  );
  const displayBook = purifiedResult.book;
  const displayBookRef = useRef(displayBook);
  displayBookRef.current = displayBook;

  const [tocItems, setTocItems] = useState<FoliateTocItem[]>([]);
  const tocItemsRef = useRef(tocItems);
  tocItemsRef.current = tocItems;
  const [tocFilter, setTocFilter] = useState('');
  const [tocReversed, setTocReversed] = useState(false);
  const [fraction, setFraction] = useState(
    Number.isFinite(book.progress?.fraction) ? Math.max(0, Math.min(1, book.progress!.fraction)) : 0
  );
  const [chapterIndex, setChapterIndex] = useState(book.progress?.chapterIndex ?? 0);
  const [scrollRatio, setScrollRatio] = useState(book.progress?.scrollRatio ?? 0);
  const [currentCfi, setCurrentCfi] = useState<string | undefined>(book.progress?.cfi);
  const [currentLabel, setCurrentLabel] = useState(
    book.chapters[book.progress?.chapterIndex ?? 0]?.title || book.title
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeHighlight, setActiveHighlight] = useState<string | undefined>(undefined);
  const [bookmarks, setBookmarks] = useState(book.bookmarks || []);
  const [annotations, setAnnotations] = useState<Annotation[]>(book.annotations || []);
  const bookmarksRef = useRef(bookmarks);
  const annotationsRef = useRef(annotations);
  bookmarksRef.current = bookmarks;
  annotationsRef.current = annotations;
  const [noteDrawerTab, setNoteDrawerTab] = useState<'bookmarks' | 'annotations'>('bookmarks');
  const [annotationMode, setAnnotationMode] = useState(false);
  const [activeNoteEditor, setActiveNoteEditor] = useState<{
    chapterIndex: number;
    chapterTitle: string;
    paragraphIndex: number;
    quote: string;
    existingId?: string;
    color: AnnotationColor;
    note: string;
  } | null>(null);

  // TTS 语音朗读状态（思必驰 AI 主播 + 系统离线回退 + 定时关闭）
  const [ttsActive, setTtsActive] = useState(false);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsStatus, setTtsStatus] = useState<'idle' | 'synthesizing' | 'playing' | 'fallback'>('idle');
  const [ttsParaIdx, setTtsParaIdx] = useState(0);
  const [ttsPrefs, setTtsPrefs] = useState<TtsPrefs>(() => loadTtsPrefs());
  const [ttsVoices, setTtsVoices] = useState<TtsVoiceOption[]>([]);
  const [sleepMinutes, setSleepMinutes] = useState(0); // 0=关闭, -1=本章完, >0=倒计时分钟
  const [sleepRemainingSec, setSleepRemainingSec] = useState<number | null>(null);
  const ttsPlayingRef = useRef(false);
  const ttsPrefsRef = useRef(ttsPrefs);
  const sleepMinutesRef = useRef(sleepMinutes);
  ttsPlayingRef.current = ttsPlaying;
  ttsPrefsRef.current = ttsPrefs;
  sleepMinutesRef.current = sleepMinutes;

  // 自动阅读与查词典状态
  const [autoReadActive, setAutoReadActive] = useState(false);
  const [dictOpen, setDictOpen] = useState(false);
  const [dictQuery, setDictQuery] = useState('');
  const [dictSourceId, setDictSourceId] = useState('zdic');
  const [dictLoading, setDictLoading] = useState(false);
  const [dictResult, setDictResult] = useState<DictionaryLookupResult | null>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceInitialFind, setReplaceInitialFind] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const [engineOverride, setEngineOverride] = useState<'foliate' | 'native' | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('typography');
  const foliateRef = useRef<FoliateReaderHandle>(null);
  const nativeRef = useRef<NativeReaderHandle>(null);
  const activeTocBtnRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  const latestBookRef = useRef(book);
  latestBookRef.current = book;

  const pageTurnMode: PageTurnMode = settings.pageTurnMode || 'slide';
  const brightness = settings.brightness ?? 100;
  const eyeCareWarmth = settings.eyeCareWarmth ?? 0;
  const showHeader = settings.showHeader !== false;
  const showFooter = settings.showFooter !== false;
  const autoReadSpeed = settings.autoReadSpeed ?? 4;
  const isBinaryFoliateBook = book.chapters.length === 0 && Boolean(rawEpubBlob);
  const requiresNativeAnim =
    !isBinaryFoliateBook &&
    settings.flow === 'paginated' &&
    (pageTurnMode === 'simulation' || pageTurnMode === 'cover');
  const desiredEngine = isBinaryFoliateBook
    ? 'foliate'
    : requiresNativeAnim
      ? 'native'
      : engineOverride || settings.engine;
  const needsPurifiedEpub = !isBinaryFoliateBook && purifyEnabled && purifiedResult.changed;
  // 净化版 EPUB 重新生成期间保留上一份可用 EPUB，避免闪回原生阅读器与丢失定位
  const activeEpubBlob = needsPurifiedEpub
    ? purifiedEpubBlob || rawEpubBlob
    : rawEpubBlob;
  const activeEpubKey = needsPurifiedEpub
    ? purifiedEpubBlob && purifiedEpubKey
      ? purifiedEpubKey
      : `raw-${book.id}`
    : `raw-${book.id}`;
  const useFoliate = desiredEngine === 'foliate' && Boolean(activeEpubBlob);
  const useFoliateRef = useRef(useFoliate);
  useFoliateRef.current = useFoliate;

  // 若用户选择 Foliate 引擎，按需在内存生成净化版 EPUB（不覆盖原始 epubBlob）或原始 EPUB
  useEffect(() => {
    let cancelled = false;
    if (desiredEngine !== 'foliate' || displayBook.chapters.length === 0) return;

    if (needsPurifiedEpub) {
      if (purifiedEpubKey === purifySignature && purifiedEpubBlob) return;
      const genId = ++epubGenIdRef.current;
      setPreparingEpub(true);
      generateEpub(displayBook)
        .then((blob) => {
          if (cancelled || epubGenIdRef.current !== genId) return;
          setPurifiedEpubBlob(blob);
          setPurifiedEpubKey(purifySignature);
        })
        .catch(() => {
          if (!cancelled && epubGenIdRef.current === genId) {
            setEngineOverride('native');
          }
        })
        .finally(() => {
          if (!cancelled && epubGenIdRef.current === genId) setPreparingEpub(false);
        });
      return () => {
        cancelled = true;
      };
    }

    if (!rawEpubBlob) {
      const genId = ++epubGenIdRef.current;
      setPreparingEpub(true);
      generateEpub(book)
        .then((blob) => {
          if (cancelled || epubGenIdRef.current !== genId) return;
          setRawEpubBlob(blob);
          onSaveBook({
            ...latestBookRef.current,
            bookmarks: bookmarksRef.current,
            annotations: annotationsRef.current,
            epubBlob: blob,
          });
        })
        .catch(() => {
          if (!cancelled && epubGenIdRef.current === genId) {
            setEngineOverride('native');
          }
        })
        .finally(() => {
          if (!cancelled && epubGenIdRef.current === genId) setPreparingEpub(false);
        });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desiredEngine, needsPurifiedEpub, purifySignature, rawEpubBlob, book.id]);

  // 同步 Android 顶部状态栏与底部导航栏颜色以适配夜间/深色阅读主题
  useEffect(() => {
    const pal = resolveThemePalette(settings);
    syncAndroidSystemBars(pal.bg, Boolean(pal.isDark));
    return () => {
      restoreDefaultAndroidSystemBars();
    };
  }, [settings]);

  // 同步 Android 后台听书前台服务与锁屏 MediaSession 控制
  useEffect(() => {
    if (ttsActive && ttsPlaying) {
      syncAndroidBackgroundTask('tts', true, `墨铸听书 · ${book.title}`, currentLabel || '正在朗读', 0, 0);
      syncAndroidMediaState(true, book.title, currentLabel || '正在朗读');
    } else if (ttsActive) {
      syncAndroidMediaState(false, book.title, currentLabel || '已暂停');
    } else {
      syncAndroidBackgroundTask('tts', false);
    }
  }, [ttsActive, ttsPlaying, book.title, currentLabel]);

  useEffect(() => {
    return () => {
      syncAndroidBackgroundTask('tts', false);
    };
  }, []);

  const failedChapterIndices = useMemo(
    () => findFailedChapterIndices(book),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book.kind, book.chapters]
  );
  const isCurrentChapterFailed = useMemo(() => {
    const ch = book.chapters[chapterIndex];
    return Boolean(ch && isFailedChapter(ch, false));
  }, [book.chapters, chapterIndex]);

  const handleCheckUpdateInReader = async () => {
    if (updatingBook || !book.sourceUrl) return;
    setUpdatingBook(true);
    try {
      const res = await checkAndUpdateBook(
        {
          ...latestBookRef.current,
          bookmarks: bookmarksRef.current,
          annotations: annotationsRef.current,
        },
        {
          onProgress: (m) => onNotify(m, 'info'),
        }
      );
      await onSaveBook(res.book);
      if (res.addedCount > 0) {
        setRawEpubBlob(undefined);
        onNotify(`追更成功：新增 ${res.addedCount} 章（最新：${res.latestTitle || ''}）`, 'success');
      } else {
        onNotify('已是最新章节，暂无更新', 'info');
      }
    } catch (err) {
      onNotify(`追更失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setUpdatingBook(false);
    }
  };

  const handleRetryFailedInReader = async (singleIdx?: number) => {
    if (retryingFailed) return;
    setRetryingFailed(true);
    try {
      const res = await retryFailedChapters(
        {
          ...latestBookRef.current,
          bookmarks: bookmarksRef.current,
          annotations: annotationsRef.current,
        },
        {
          indices: singleIdx !== undefined ? [singleIdx] : undefined,
        }
      );
      if (res.fixedCount > 0) {
        await onSaveBook(res.book);
        setRawEpubBlob(undefined);
        onNotify(
          singleIdx !== undefined
            ? '本章重新抓取成功'
            : `已成功补抓 ${res.fixedCount} 章${res.remainingFailed > 0 ? `（仍有 ${res.remainingFailed} 章失败）` : ''}`,
          'success'
        );
      } else {
        onNotify('补抓未获取到正文，可能源站暂时不可达，建议换源重试', 'error');
      }
    } catch (err) {
      onNotify(`补抓失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setRetryingFailed(false);
    }
  };

  // 全局键盘快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setDrawer('search');
        setTimeout(() => searchInputRef.current?.focus(), 60);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        handleOpenQuickReplace();
        return;
      }

      if (e.key === 'Escape') {
        if (replaceOpen) {
          setReplaceOpen(false);
        } else if (drawer) {
          setDrawer(null);
        } else {
          handleCloseReader();
        }
        return;
      }

      if (inInput) return;

      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (useFoliate) foliateRef.current?.prev();
        else nativeRef.current?.prevPage();
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        if (useFoliate) foliateRef.current?.next();
        else nativeRef.current?.nextPage();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer, replaceOpen, useFoliate, onClose]);

  // 打开目录抽屉时自动滚动到当前章节
  useEffect(() => {
    if (drawer === 'toc') {
      requestAnimationFrame(() => {
        activeTocBtnRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      });
    } else if (drawer === 'search') {
      setTimeout(() => searchInputRef.current?.focus(), 80);
    }
  }, [drawer]);

  const schedulePersistProgress = (next: {
    chapterIndex: number;
    scrollRatio: number;
    fraction: number;
    cfi?: string;
  }) => {
    if (persistTimerRef.current) window.clearTimeout(persistTimerRef.current);
    persistTimerRef.current = window.setTimeout(() => {
      // 仅落盘轻量化元信息与最新书签/批注引用，避免翻页重写整本正文与 EPUB 二进制
      onSaveBook({
        ...latestBookRef.current,
        bookmarks: bookmarksRef.current,
        annotations: annotationsRef.current,
        payloadHydrated: false,
        lastReadAt: Date.now(),
        progress: {
          ...next,
          updatedAt: Date.now(),
        },
      });
    }, 600);
  };

  useEffect(() => {
    return () => {
      if (persistTimerRef.current) window.clearTimeout(persistTimerRef.current);
    };
  }, []);

  const handleFoliateRelocate = (info: {
    fraction: number;
    cfi?: string;
    chapterTitle?: string;
    index?: number;
  }) => {
    const safeFrac = Number.isFinite(info.fraction) ? Math.max(0, Math.min(1, info.fraction)) : 0;
    setFraction(safeFrac);
    if (info.cfi) setCurrentCfi(info.cfi);
    if (info.chapterTitle) setCurrentLabel(info.chapterTitle);

    let estIdx = chapterIndex;
    if (info.chapterTitle) {
      const matched = displayBook.chapters.findIndex(
        (c) => c.title.trim() === info.chapterTitle?.trim()
      );
      if (matched >= 0) {
        estIdx = matched;
      } else if (typeof info.index === 'number' && info.index > 0) {
        estIdx = Math.min(displayBook.chapters.length - 1, info.index - 1);
      }
    } else if (typeof info.index === 'number' && info.index > 0) {
      estIdx = Math.min(displayBook.chapters.length - 1, info.index - 1);
    }

    setChapterIndex(estIdx);
    schedulePersistProgress({
      chapterIndex: estIdx,
      scrollRatio: 0,
      fraction: safeFrac,
      cfi: info.cfi,
    });
  };

  // 音量键翻页与防息屏常亮桥接（卸载时自动复位）
  useEffect(() => {
    const enabled = Boolean(settings.volumeKeyPaging);
    try {
      window.AndroidReader?.setVolumePaging(enabled);
    } catch {
      // 忽略桌面端桥接不存在
    }
    window.__inkforgeVolumeKey = (dir) => {
      if (dir === 'up') {
        if (useFoliate) foliateRef.current?.prev();
        else nativeRef.current?.prevPage();
      } else {
        if (useFoliate) foliateRef.current?.next();
        else nativeRef.current?.nextPage();
      }
    };
    return () => {
      try {
        window.AndroidReader?.setVolumePaging(false);
      } catch {
        // 忽略
      }
      delete window.__inkforgeVolumeKey;
    };
  }, [settings.volumeKeyPaging, useFoliate]);

  useEffect(() => {
    const keepOn = Boolean(settings.keepScreenOn);
    try {
      window.AndroidReader?.setKeepScreenOn(keepOn);
    } catch {
      // 忽略
    }
    let sentinel: { release?: () => Promise<void> } | null = null;
    if (keepOn && typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      (navigator as unknown as { wakeLock: { request: (t: string) => Promise<{ release?: () => Promise<void> }> } }).wakeLock
        .request('screen')
        .then((s) => {
          sentinel = s;
        })
        .catch(() => {
          // 浏览器环境可能拒绝后台唤醒锁
        });
    }
    return () => {
      try {
        window.AndroidReader?.setKeepScreenOn(false);
      } catch {
        // 忽略
      }
      try {
        void sentinel?.release?.();
      } catch {
        // 忽略
      }
    };
  }, [settings.keepScreenOn]);

  // 自动阅读 / 自动翻页控制器
  useEffect(() => {
    if (!autoReadActive || drawer || dictOpen || replaceOpen || activeNoteEditor) return;
    if (settings.flow === 'paginated') {
      const intervalMs = Math.max(1800, Math.round(16000 / Math.max(1, autoReadSpeed)));
      const timer = window.setInterval(() => {
        if (useFoliate) void foliateRef.current?.next();
        else nativeRef.current?.nextPage();
      }, intervalMs);
      return () => window.clearInterval(timer);
    }
    // 滚动模式：通过 NativeReader 暴露的 scrollBy 匀速推进纵向阅读容器
    let rafId = 0;
    const step = () => {
      if (!useFoliate) {
        const speedPx = 0.25 + autoReadSpeed * 0.22;
        nativeRef.current?.scrollBy(speedPx);
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [autoReadActive, autoReadSpeed, settings.flow, useFoliate, drawer, dictOpen, replaceOpen, activeNoteEditor]);

  // TTS 定时关闭倒计时
  useEffect(() => {
    if (sleepMinutes <= 0 || !ttsPlaying) {
      if (sleepMinutes <= 0) setSleepRemainingSec(null);
      return;
    }
    const timer = window.setInterval(() => {
      setSleepRemainingSec((prev) => {
        if (prev === null) return sleepMinutes * 60;
        if (prev <= 1) {
          stopTts();
          setTtsPlaying(false);
          setTtsActive(false);
          setSleepMinutes(0);
          onNotify('定时关闭时间已到，已自动停止听书', 'info');
          return null;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sleepMinutes, ttsPlaying]);

  const handleCloseReader = () => {
    stopTts();
    setTtsActive(false);
    setTtsPlaying(false);
    setAutoReadActive(false);
    try {
      window.AndroidReader?.setVolumePaging(false);
      window.AndroidReader?.setKeepScreenOn(false);
    } catch {
      // 忽略
    }
    if (persistTimerRef.current) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    onSaveBook({
      ...latestBookRef.current,
      bookmarks: bookmarksRef.current,
      annotations: annotationsRef.current,
      payloadHydrated: false,
      lastReadAt: Date.now(),
      progress: {
        chapterIndex,
        scrollRatio: useFoliate ? 0 : scrollRatio,
        fraction: Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0,
        cfi: currentCfi,
        updatedAt: Date.now(),
      },
    });
    onClose();
  };

  useEffect(() => {
    if (!chromeVisible) setMoreMenuOpen(false);
  }, [chromeVisible]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const close = () => setMoreMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen]);

  useImperativeHandle(ref, () => ({
    handleBack() {
      if (moreMenuOpen) {
        setMoreMenuOpen(false);
        return true;
      }
      if (replaceOpen) {
        setReplaceOpen(false);
        return true;
      }
      if (dictOpen) {
        setDictOpen(false);
        return true;
      }
      if (activeNoteEditor) {
        setActiveNoteEditor(null);
        return true;
      }
      if (drawer) {
        setDrawer(null);
        return true;
      }
      if (annotationMode) {
        setAnnotationMode(false);
        return true;
      }
      handleCloseReader();
      return true;
    },
  }));

  // TTS 朗读控制与卸载清理
  useEffect(() => {
    const refreshVoices = () => setTtsVoices(listTtsVoices());
    refreshVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
    }
    return () => {
      stopTts();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', refreshVoices);
      }
    };
  }, [book.id]);

  const speakChapterPara = (chapIdx: number, paraIdx: number) => {
    const ch = displayBookRef.current.chapters[chapIdx];
    if (!ch || ch.paragraphs.length === 0) {
      setTtsPlaying(false);
      setTtsStatus('idle');
      return;
    }
    if (paraIdx >= ch.paragraphs.length) {
      if (sleepMinutesRef.current === -1) {
        setTtsPlaying(false);
        setTtsActive(false);
        setTtsStatus('idle');
        setSleepMinutes(0);
        onNotify('已读完本章，按定时设置停止听书', 'info');
        return;
      }
      if (chapIdx + 1 < displayBookRef.current.chapters.length) {
        const nextCh = chapIdx + 1;
        const totalCh = Math.max(1, displayBookRef.current.chapters.length);
        const nextFrac = Math.max(0, Math.min(1, nextCh / totalCh));
        setChapterIndex(nextCh);
        setScrollRatio(0);
        setFraction(nextFrac);
        setCurrentLabel(displayBookRef.current.chapters[nextCh].title);
        if (useFoliateRef.current) {
          const tocHref = tocItemsRef.current[nextCh]?.href;
          void foliateRef.current?.goTo(tocHref ?? nextCh + 1);
        } else {
          nativeRef.current?.goToChapter(nextCh, 0);
        }
        schedulePersistProgress({
          chapterIndex: nextCh,
          scrollRatio: 0,
          fraction: nextFrac,
        });
        setTtsParaIdx(0);
        if (ttsPlayingRef.current) {
          setTimeout(() => speakChapterPara(nextCh, 0), 120);
        }
      } else {
        setTtsPlaying(false);
        setTtsStatus('idle');
        onNotify('已朗读完本书最后一章', 'info');
      }
      return;
    }
    const text = ch.paragraphs[paraIdx];
    const prefs = ttsPrefsRef.current;
    setTtsParaIdx(paraIdx);
    // 预取下一段在线音频以消除停顿
    if (paraIdx + 1 < ch.paragraphs.length) {
      prefetchTtsText(ch.paragraphs[paraIdx + 1], {
        engine: prefs.engine,
        rate: prefs.rate,
        aiVoiceCode: prefs.aiVoiceCode,
        customHttpUrl: prefs.customHttpUrl,
      });
    }
    const ok = speakText(text, {
      engine: prefs.engine,
      rate: prefs.rate,
      voiceURI: prefs.voiceURI,
      aiVoiceCode: prefs.aiVoiceCode,
      customHttpUrl: prefs.customHttpUrl,
      onStateChange: (st) => {
        setTtsStatus(st);
      },
      onEnd: () => {
        if (!ttsPlayingRef.current) return;
        speakChapterPara(chapIdx, paraIdx + 1);
      },
      onError: (msg) => {
        setTtsPlaying(false);
        setTtsStatus('idle');
        onNotify(msg, 'error');
      },
    });
    if (!ok) {
      setTtsPlaying(false);
      setTtsStatus('idle');
    }
  };

  const handleToggleTtsBar = () => {
    if (ttsActive) {
      stopTts();
      setTtsPlaying(false);
      setTtsActive(false);
      setTtsStatus('idle');
      return;
    }
    if (!isTtsSupported()) {
      onNotify('当前环境暂未检测到可用的语音朗读引擎', 'error');
      return;
    }
    setTtsVoices(listTtsVoices());
    setTtsActive(true);
    setTtsPlaying(true);
    ttsPlayingRef.current = true;
    const startIdx = Math.max(
      0,
      Math.min(Math.max(0, (displayBook.chapters[chapterIndex]?.paragraphs.length || 1) - 1), ttsParaIdx)
    );
    speakChapterPara(chapterIndex, startIdx);
  };

  const handleToggleTtsPlayPause = () => {
    if (ttsPlaying) {
      stopTts();
      setTtsPlaying(false);
      setTtsStatus('idle');
    } else {
      setTtsPlaying(true);
      ttsPlayingRef.current = true;
      speakChapterPara(chapterIndex, ttsParaIdx);
    }
  };

  const handleTtsStep = (delta: number) => {
    const ch = displayBook.chapters[chapterIndex];
    if (!ch) return;
    const next = Math.max(0, Math.min(ch.paragraphs.length - 1, ttsParaIdx + delta));
    setTtsParaIdx(next);
    if (ttsPlaying) {
      speakChapterPara(chapterIndex, next);
    }
  };

  // 响应 Android 锁屏/蓝牙耳机 MediaSession 播放控制
  const mediaHandlersRef = useRef({
    playPause: handleToggleTtsPlayPause,
    step: handleTtsStep,
    stop: () => {
      stopTts();
      setTtsPlaying(false);
      setTtsActive(false);
      setTtsStatus('idle');
    },
    isPlaying: ttsPlaying,
  });
  mediaHandlersRef.current = {
    playPause: handleToggleTtsPlayPause,
    step: handleTtsStep,
    stop: () => {
      stopTts();
      setTtsPlaying(false);
      setTtsActive(false);
      setTtsStatus('idle');
    },
    isPlaying: ttsPlaying,
  };
  useEffect(() => {
    window.__inkforgeMediaAction = (action) => {
      if (action === 'play' && !mediaHandlersRef.current.isPlaying) {
        mediaHandlersRef.current.playPause();
      } else if (action === 'pause' && mediaHandlersRef.current.isPlaying) {
        mediaHandlersRef.current.playPause();
      } else if (action === 'next') {
        mediaHandlersRef.current.step(1);
      } else if (action === 'prev') {
        mediaHandlersRef.current.step(-1);
      } else if (action === 'stop') {
        mediaHandlersRef.current.stop();
      }
    };
    return () => {
      delete window.__inkforgeMediaAction;
    };
  }, []);

  const handleUpdateTtsPrefs = (patch: Partial<TtsPrefs>) => {
    const next: TtsPrefs = { ...ttsPrefsRef.current, ...patch };
    setTtsPrefs(next);
    ttsPrefsRef.current = next;
    saveTtsPrefs(next);
    if (ttsPlaying) {
      speakChapterPara(chapterIndex, ttsParaIdx);
    }
  };

  const handlePreviewAiVoice = (voiceCode: string) => {
    handleUpdateTtsPrefs({ engine: 'online-aispeech', aiVoiceCode: voiceCode });
    const voice = AISPEECH_VOICES.find((v) => v.code === voiceCode);
    speakText(`你好，我是墨铸阅读主播${voice?.name || ''}，祝你阅读愉快。`, {
      engine: 'online-aispeech',
      rate: ttsPrefsRef.current.rate,
      aiVoiceCode: voiceCode,
      onStateChange: (st) => {
        if (st === 'fallback') {
          onNotify('在线语音暂不可用，已自动切换系统语音试听', 'info');
        }
      },
      onError: (msg) => onNotify(msg, 'error'),
    });
  };

  const handleSetSleepTimer = (minutes: number) => {
    setSleepMinutes(minutes);
    sleepMinutesRef.current = minutes;
    if (minutes > 0) {
      setSleepRemainingSec(minutes * 60);
      onNotify(`已设置 ${minutes} 分钟后自动停止听书`, 'info');
    } else if (minutes === -1) {
      setSleepRemainingSec(null);
      onNotify('已设置为读完本章后自动停止', 'info');
    } else {
      setSleepRemainingSec(null);
      onNotify('已关闭听书定时', 'info');
    }
  };

  const handleOpenQuickReplace = (initialText?: string) => {
    const sel =
      initialText !== undefined
        ? initialText.trim()
        : typeof window !== 'undefined'
          ? window.getSelection()?.toString().trim() || ''
          : '';
    setReplaceInitialFind(sel.slice(0, 60));
    setDrawer(null);
    setActiveNoteEditor(null);
    setDictOpen(false);
    setReplaceOpen(true);
  };

  const handleOpenDictionary = (initialWord?: string) => {
    const sel =
      initialWord?.trim() ||
      (typeof window !== 'undefined' ? window.getSelection()?.toString().trim() || '' : '');
    setDictOpen(true);
    setDictQuery(sel.slice(0, 24));
    setDictResult(null);
    if (sel) {
      void runDictLookup(sel.slice(0, 24), dictSourceId);
    }
  };

  const runDictLookup = async (word: string, sourceId: string) => {
    if (!word.trim()) return;
    setDictLoading(true);
    try {
      const res = await lookupDictionary(word, sourceId);
      setDictResult(res);
    } finally {
      setDictLoading(false);
    }
  };

  const handleQuickPurifyQuote = (quote: string) => {
    const cleanQuote = quote.trim();
    if (!cleanQuote) return;
    const ruleId = `quick-${Date.now()}`;
    upsertReplaceRule({
      id: ruleId,
      name: `快捷净化：${cleanQuote.slice(0, 14)}${cleanQuote.length > 14 ? '…' : ''}`,
      group: '快捷净化',
      pattern: cleanQuote,
      replacement: '',
      isEnabled: true,
      isRegex: false,
      scope: book.title,
      scopeTitle: false,
      scopeContent: true,
      builtin: false,
    });
    setActiveNoteEditor(null);
    onNotify(`已加入本书净化规则并即时生效`, 'success');
  };

  const handleToggleDayNight = () => {
    if (settings.theme === 'night' && !settings.customThemeColors) {
      const restore = settings.dayThemeBeforeNight && settings.dayThemeBeforeNight !== 'night'
        ? settings.dayThemeBeforeNight
        : 'paper';
      onUpdateSettings({ ...settings, theme: restore, customThemeColors: null });
    } else {
      onUpdateSettings({
        ...settings,
        dayThemeBeforeNight: settings.theme !== 'night' ? settings.theme : 'paper',
        theme: 'night',
        customThemeColors: null,
      });
    }
  };

  const handleOpenParagraphNote = (paragraphIndex: number, quote: string, existing?: Annotation) => {
    setActiveNoteEditor({
      chapterIndex,
      chapterTitle: displayBook.chapters[chapterIndex]?.title || `第 ${chapterIndex + 1} 章`,
      paragraphIndex,
      quote: quote.slice(0, 260),
      existingId: existing?.id,
      color: existing?.color || 'amber',
      note: existing?.note || '',
    });
  };

  const handleSaveAnnotation = async () => {
    if (!activeNoteEditor) return;
    const now = Date.now();
    let next: Annotation[];
    if (activeNoteEditor.existingId) {
      next = annotations.map((a) =>
        a.id === activeNoteEditor.existingId
          ? { ...a, color: activeNoteEditor.color, note: activeNoteEditor.note.trim(), updatedAt: now }
          : a
      );
    } else {
      const created: Annotation = {
        id: `ann-${now}-${Math.random().toString(36).slice(2, 6)}`,
        chapterIndex: activeNoteEditor.chapterIndex,
        chapterTitle: activeNoteEditor.chapterTitle,
        paragraphIndex: activeNoteEditor.paragraphIndex,
        quote: activeNoteEditor.quote,
        note: activeNoteEditor.note.trim(),
        color: activeNoteEditor.color,
        createdAt: now,
        updatedAt: now,
      };
      next = [created, ...annotations];
    }
    setAnnotations(next);
    setActiveNoteEditor(null);
    await onSaveBook({
      ...latestBookRef.current,
      bookmarks: bookmarksRef.current,
      annotations: next,
      payloadHydrated: false,
      lastReadAt: now,
    });
    onNotify('已保存批注高亮', 'success');
  };

  const handleDeleteAnnotation = async (id: string) => {
    const next = annotations.filter((a) => a.id !== id);
    setAnnotations(next);
    if (activeNoteEditor?.existingId === id) setActiveNoteEditor(null);
    await onSaveBook({
      ...latestBookRef.current,
      bookmarks: bookmarksRef.current,
      annotations: next,
      payloadHydrated: false,
    });
    onNotify('已删除批注', 'info');
  };

  const handleExportAnnotationsMd = async () => {
    if (annotations.length === 0) {
      onNotify('暂无批注笔记可导出', 'info');
      return;
    }
    const sorted = [...annotations].sort(
      (a, b) => a.chapterIndex - b.chapterIndex || a.paragraphIndex - b.paragraphIndex
    );
    const lines = [
      `# 《${book.title}》阅读批注与高亮笔记`,
      '',
      `> 作者：${book.author || '佚名'} · 共 ${sorted.length} 条批注 · 导出自墨铸阅读`,
      '',
      '---',
      '',
    ];
    for (const a of sorted) {
      const colorName = NOTE_COLORS.find((c) => c.id === a.color)?.label || a.color;
      lines.push(`### ${a.chapterTitle}（${colorName}高亮）`);
      lines.push('');
      lines.push(`> ${a.quote}`);
      if (a.note) {
        lines.push('');
        lines.push(`**批注**：${a.note}`);
      }
      lines.push('');
      lines.push('---');
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const safeName = `${book.title.replace(/[\\/:*?"<>|]/g, '_')}-批注笔记.md`;
    const res = await saveExportedFile(blob, safeName);
    if (!res.cancelled) {
      onNotify(res.message, res.success ? 'success' : 'error');
    }
  };

  const handleNativeChange = (idx: number, ratio: number, frac: number) => {
    const safeFrac = Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0;
    setChapterIndex(idx);
    setScrollRatio(ratio);
    setFraction(safeFrac);
    const title = displayBook.chapters[idx]?.title;
    if (title) setCurrentLabel(title);
    schedulePersistProgress({
      chapterIndex: idx,
      scrollRatio: ratio,
      fraction: safeFrac,
      cfi: currentCfi,
    });
  };

  const handleAddBookmark = async () => {
    const bm = {
      id: `bm-${Date.now()}`,
      chapterIndex,
      chapterTitle: currentLabel || displayBook.chapters[chapterIndex]?.title || `第 ${chapterIndex + 1} 章`,
      excerpt: `${Math.round(safeFraction * 100)}% 处书签`,
      cfi: useFoliate ? currentCfi : undefined,
      scrollRatio: useFoliate ? undefined : scrollRatio,
      createdAt: Date.now(),
    };
    const next = [bm, ...bookmarks];
    setBookmarks(next);
    await onSaveBook({
      ...latestBookRef.current,
      bookmarks: next,
      annotations: annotationsRef.current,
      payloadHydrated: false,
      lastReadAt: Date.now(),
    });
    onNotify(`已添加书签：${bm.chapterTitle}`, 'success');
  };

  const handleDeleteBookmark = async (id: string) => {
    const next = bookmarks.filter((b) => b.id !== id);
    setBookmarks(next);
    await onSaveBook({
      ...latestBookRef.current,
      bookmarks: next,
      annotations: annotationsRef.current,
      payloadHydrated: false,
    });
  };

  const handleSearch = async () => {
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      if (useFoliate && foliateRef.current) {
        const res = await foliateRef.current.search(searchQuery);
        setSearchResults(res);
      } else if (nativeRef.current) {
        setSearchResults(nativeRef.current.search(searchQuery));
        setActiveHighlight(searchQuery);
      }
    } finally {
      setSearching(false);
    }
  };

  const handleJumpSearchResult = async (item: SearchResultItem) => {
    if (useFoliate && foliateRef.current) {
      await foliateRef.current.goTo(item.target);
    } else if (nativeRef.current) {
      nativeRef.current.goToChapter(Number(item.target) || 0, 0);
      setActiveHighlight(searchQuery);
    }
    setDrawer(null);
  };

  const handleExport = async (format: ExportFormat) => {
    try {
      const targetBook: BookRecord = {
        ...displayBook,
        epubBlob: needsPurifiedEpub
          ? purifiedEpubKey === purifySignature
            ? purifiedEpubBlob
            : undefined
          : rawEpubBlob || book.epubBlob,
      };
      const res = await saveExportedBook(targetBook, format, { skipPurify: true });
      if (!res.cancelled) {
        onNotify(res.message, res.success ? 'success' : 'error');
      }
    } catch (err) {
      onNotify(`导出失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const theme = resolveThemePalette(settings);
  const safeFraction = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
  const pct = Math.round(safeFraction * 100);
  const activeAiVoice = AISPEECH_VOICES.find((v) => v.code === ttsPrefs.aiVoiceCode);
  const currentVoiceLabel =
    ttsPrefs.engine === 'online-aispeech'
      ? `AI·${activeAiVoice?.name || '零八'}`
      : ttsPrefs.engine === 'custom-http'
        ? '自定义语音'
        : '系统语音';
  const formatRemaining = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const filteredFoliateToc = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    const list = !q ? tocItems : tocItems.filter((item) => item.label.toLowerCase().includes(q));
    return tocReversed ? [...list].reverse() : list;
  }, [tocItems, tocFilter, tocReversed]);

  const filteredNativeChapters = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    const mapped = displayBook.chapters.map((ch, arrayIdx) => ({ ch, arrayIdx }));
    const list = !q ? mapped : mapped.filter(({ ch }) => ch.title.toLowerCase().includes(q));
    return tocReversed ? [...list].reverse() : list;
  }, [displayBook.chapters, tocFilter, tocReversed]);

  const handleSortBookChapters = async () => {
    const curTitle = book.chapters[chapterIndex]?.title;
    const res = sortChaptersByNumber(book.chapters);
    if (res.sortedCount === 0) {
      onNotify('未在章节标题中识别到数字章号', 'info');
      return;
    }
    if (!res.changed) {
      onNotify('章节顺序已按数字排好', 'info');
      return;
    }
    const newIdx = curTitle
      ? Math.max(0, res.chapters.findIndex((c) => c.title === curTitle))
      : 0;
    const nextFrac = Math.max(0, Math.min(1, newIdx / Math.max(1, res.chapters.length)));
    setChapterIndex(newIdx);
    setScrollRatio(0);
    setFraction(nextFrac);
    setCurrentCfi(undefined);
    setCurrentLabel(res.chapters[newIdx]?.title || book.title);
    setRawEpubBlob(undefined);
    setPurifiedEpubBlob(undefined);
    setPurifiedEpubKey('');
    setTocItems([]);
    const updated: BookRecord = {
      ...latestBookRef.current,
      bookmarks: bookmarksRef.current,
      annotations: annotationsRef.current,
      chapters: res.chapters,
      epubBlob: undefined,
      updatedAt: Date.now(),
      progress: {
        chapterIndex: newIdx,
        scrollRatio: 0,
        fraction: nextFrac,
        cfi: undefined,
        updatedAt: Date.now(),
      },
    };
    await onSaveBook(updated);
    onNotify(`已按章节数字整理（共 ${res.sortedCount} 章）`, 'success');
  };

  const sliderStyle = {
    ['--slider-track' as string]: `${theme.border}`,
    ['--slider-thumb' as string]: theme.accent,
  };

  const renderSettingsBody = () => (
    <ReaderSettingsPanel
      settings={settings}
      settingsTab={settingsTab}
      onChangeTab={setSettingsTab}
      onUpdateSettings={onUpdateSettings}
      desiredEngine={desiredEngine}
      onChangeEngine={(eng) => setEngineOverride(eng)}
      purifyEnabled={purifyEnabled}
      activePurifyCount={activePurifyCount}
      removedChars={purifiedResult.removedChars}
      onOpenPurifyRules={onOpenPurifyRules}
      onOpenQuickReplace={() => handleOpenQuickReplace()}
      ttsPrefs={ttsPrefs}
      ttsVoices={ttsVoices}
      ttsPlaying={ttsPlaying}
      sleepMinutes={sleepMinutes}
      onUpdateTtsPrefs={handleUpdateTtsPrefs}
      onPreviewAiVoice={handlePreviewAiVoice}
      onSetSleepTimer={handleSetSleepTimer}
      autoReadActive={autoReadActive}
      onToggleAutoRead={() => {
        const next = !autoReadActive;
        setAutoReadActive(next);
        if (next) {
          setDrawer(null);
          setChromeVisible(false);
          onNotify('已开启自动阅读，轻点屏幕中央或胶囊可暂停', 'info');
        }
      }}
      onNotify={onNotify}
      onCloseDrawerForNav={() => {
        setDrawer(null);
        handleCloseReader();
        onOpenPurifyRules?.();
      }}
    />
  );

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col overflow-hidden"
      style={{ backgroundColor: theme.bg, color: theme.text }}
    >
      {/* 阅读亮度调暗层 & 护眼暖黄滤镜层（pointer-events-none，不挡任何交互） */}
      {brightness < 100 && (
        <div
          className="pointer-events-none fixed inset-0 z-[42]"
          style={{ backgroundColor: `rgba(0, 0, 0, ${((100 - brightness) * 0.008).toFixed(3)})` }}
        />
      )}
      {eyeCareWarmth > 0 && (
        <div
          className="pointer-events-none fixed inset-0 z-[41]"
          style={{ backgroundColor: `rgba(245, 180, 80, ${(eyeCareWarmth * 0.0085).toFixed(3)})` }}
        />
      )}

      {/* 沉浸态常驻微页眉 */}
      {showHeader && (
        <div
          className={`safe-top pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between px-6 py-2 text-[11px] transition-opacity duration-300 ${
            chromeVisible ? 'opacity-0' : 'opacity-45'
          }`}
          style={{ color: theme.muted }}
        >
          <span className="truncate font-serif">{book.title}</span>
          <span className="ml-4 shrink-0 truncate">{currentLabel}</span>
        </div>
      )}

      {/* 主阅读视口 */}
      <div className="relative flex-1 overflow-hidden">
        {preparingEpub && useFoliate && (
          <div
            className="pointer-events-none absolute right-4 top-14 z-20 flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] shadow-sm backdrop-blur-md"
            style={{ backgroundColor: `${theme.surface}e8`, borderColor: theme.border, color: theme.muted }}
          >
            <Loader2 className="h-3 w-3 animate-spin" style={{ color: theme.accent }} />
            <span>正在同步净化排版...</span>
          </div>
        )}
        {isCurrentChapterFailed && book.sourceUrl && (
          <div className="absolute inset-x-4 top-14 z-20 mx-auto flex max-w-md items-center justify-between gap-2 rounded-xl border border-seal/30 bg-[#fff5f3]/95 px-3.5 py-2 text-xs text-seal shadow-float backdrop-blur-md">
            <span className="truncate font-medium">本章之前抓取失败，可立即单章重试</span>
            <button
              type="button"
              disabled={retryingFailed}
              onClick={() => handleRetryFailedInReader(chapterIndex)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-seal px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${retryingFailed ? 'animate-spin' : ''}`} />
              <span>{retryingFailed ? '重抓中' : '重抓本章'}</span>
            </button>
          </div>
        )}
        {useFoliate && activeEpubBlob ? (
          <FoliateReader
            key={activeEpubKey}
            ref={foliateRef}
            epubBlob={activeEpubBlob}
            bookTitle={book.title}
            sourceFileName={book.sourceFileName}
            initialCfi={needsPurifiedEpub ? undefined : book.progress?.cfi}
            initialChapterIndex={chapterIndex}
            initialFraction={fraction}
            settings={settings}
            onTocLoaded={setTocItems}
            onRelocate={handleFoliateRelocate}
            onToggleChrome={() => setChromeVisible((v) => !v)}
            onFallbackToNative={(reason) => {
              onNotify(reason, 'info');
              setEngineOverride('native');
            }}
          />
        ) : (
          <NativeReader
            ref={nativeRef}
            chapters={displayBook.chapters}
            chapterIndex={chapterIndex}
            initialScrollRatio={scrollRatio}
            highlightQuery={activeHighlight}
            annotations={annotations}
            annotationMode={annotationMode}
            speakingParagraphIndex={ttsActive ? ttsParaIdx : null}
            onParagraphSelect={handleOpenParagraphNote}
            settings={settings}
            onChapterChange={handleNativeChange}
            onToggleChrome={() => setChromeVisible((v) => !v)}
          />
        )}
      </div>

      {/* 沉浸态常驻微页脚（原生翻页模式底部已自带页码栏，避免文字重叠） */}
      {showFooter && (useFoliate || settings.flow !== 'paginated') && (
        <div
          className={`safe-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center justify-between px-6 py-2 font-mono text-[11px] transition-opacity duration-300 ${
            chromeVisible ? 'opacity-0' : 'opacity-45'
          }`}
          style={{ color: theme.muted }}
        >
          <span>{useFoliate ? 'Foliate EPUB' : '原生阅读'}</span>
          <span>{pct}%</span>
        </div>
      )}

      {/* 顶部沉浸式毛玻璃工具栏 */}
      <header
        className={`safe-top absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 border-b px-3 py-2.5 backdrop-blur-xl transition-transform duration-200 md:px-5 ${
          chromeVisible ? 'translate-y-0' : '-translate-y-full'
        }`}
        style={{
          backgroundColor: `${theme.surface}e0`,
          borderColor: theme.border,
          color: theme.text,
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={handleCloseReader}
            className="rounded-xl p-1.5 transition hover:bg-black/10"
            title="返回书架 (Esc)"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <div className="truncate font-serif text-sm font-bold md:text-[15px]">{book.title}</div>
            <div className="truncate text-[11px]" style={{ color: theme.muted }}>
              {currentLabel}
            </div>
          </div>
        </div>

        <div
          role="toolbar"
          aria-label="阅读器顶栏操作"
          className="flex shrink-0 items-center gap-1"
        >
          <button
            type="button"
            aria-label="语音听书"
            aria-pressed={ttsActive}
            onClick={handleToggleTtsBar}
            title="语音听书"
            className="rounded-xl p-2 transition hover:bg-black/10"
            style={ttsActive ? { color: theme.accent, backgroundColor: `${theme.accent}18` } : undefined}
          >
            <Headphones className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="添加书签"
            onClick={handleAddBookmark}
            title="添加书签"
            className="rounded-xl p-2 transition hover:bg-black/10"
          >
            <BookmarkPlus className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              aria-label="更多阅读工具"
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="更多阅读工具"
              className="relative rounded-xl p-2 transition hover:bg-black/10"
              style={
                moreMenuOpen || annotationMode
                  ? { color: theme.accent, backgroundColor: `${theme.accent}18` }
                  : undefined
              }
            >
              <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />
              {annotationMode && (
                <span
                  className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: theme.accent }}
                />
              )}
            </button>

            {moreMenuOpen && (
              <div
                role="menu"
                aria-label="更多阅读工具菜单"
                className="animate-fade-in absolute right-0 top-11 z-50 w-48 overflow-hidden rounded-2xl border py-1.5 shadow-float backdrop-blur-xl"
                style={{
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                  color: theme.text,
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleOpenQuickReplace();
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium transition hover:bg-black/5"
                >
                  <Replace className="h-4 w-4 shrink-0" style={{ color: theme.accent }} aria-hidden="true" />
                  <span>自定义一键替换</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleOpenDictionary();
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium transition hover:bg-black/5"
                >
                  <BookOpenText className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
                  <span>查词典 · 百科</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    if (useFoliate) {
                      setEngineOverride('native');
                      setAnnotationMode(true);
                      onNotify('已切至原生引擎并开启批注模式：轻点任意段落即可高亮记笔记', 'info');
                      return;
                    }
                    const next = !annotationMode;
                    setAnnotationMode(next);
                    if (next) onNotify('批注模式已开启：轻点任意段落即可高亮记笔记', 'info');
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs font-medium transition hover:bg-black/5"
                >
                  <span className="flex items-center gap-2.5">
                    <Highlighter
                      className="h-4 w-4 shrink-0"
                      style={{ color: annotationMode ? theme.accent : undefined }}
                      aria-hidden="true"
                    />
                    <span>段落批注高亮</span>
                  </span>
                  {annotationMode && (
                    <span className="text-[10px] font-semibold" style={{ color: theme.accent }}>
                      开启中
                    </span>
                  )}
                </button>
                {onSwitchSource && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleCloseReader();
                      onSwitchSource(book.title);
                    }}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium transition hover:bg-black/5"
                  >
                    <RefreshCw className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
                    <span>全网搜索换源</span>
                  </button>
                )}
                <div className="my-1 h-px" style={{ backgroundColor: theme.border }} />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    if (isBinaryFoliateBook) {
                      onNotify('本书为原始电子书格式，仅支持 Foliate 引擎渲染', 'info');
                      return;
                    }
                    const nextEng: 'foliate' | 'native' = useFoliate ? 'native' : 'foliate';
                    setEngineOverride(nextEng);
                    if (nextEng === 'foliate' && requiresNativeAnim) {
                      onUpdateSettings({ ...settings, engine: 'foliate', pageTurnMode: 'slide' });
                      onNotify('已切换为 Foliate 引擎（翻页效果已同步为平移）', 'info');
                    } else {
                      onUpdateSettings({ ...settings, engine: nextEng });
                      onNotify(
                        nextEng === 'foliate' ? '已切换为 Foliate 引擎' : '已切换为原生阅读引擎',
                        'info'
                      );
                    }
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs font-medium transition hover:bg-black/5"
                >
                  <span className="flex items-center gap-2.5">
                    <Sparkles className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
                    <span>阅读引擎</span>
                  </span>
                  <span className="font-mono text-[10px]" style={{ color: theme.muted }}>
                    {preparingEpub ? '打包中' : useFoliate ? 'Foliate' : '原生'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setDrawer(drawer === 'export' ? null : 'export');
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-xs font-medium transition hover:bg-black/5"
                >
                  <Download className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
                  <span>导出电子书</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 自动阅读轻量控制胶囊 */}
      {autoReadActive && !ttsActive && (
        <div
          className={`safe-bottom fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-xs shadow-float backdrop-blur-xl transition-all duration-200 ${
            chromeVisible ? 'bottom-[104px]' : 'bottom-4'
          }`}
          style={{ backgroundColor: `${theme.surface}f2`, borderColor: theme.border, color: theme.text }}
        >
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full" style={{ backgroundColor: theme.accent }} />
          <span className="shrink-0">自动阅读 · {autoReadSpeed}档</span>
          <button
            type="button"
            aria-label="减慢自动阅读速度"
            onClick={() => onUpdateSettings({ ...settings, autoReadSpeed: Math.max(1, autoReadSpeed - 1) })}
            className="shrink-0 rounded px-1.5 py-0.5 font-mono hover:bg-black/10"
          >
            -
          </button>
          <button
            type="button"
            aria-label="加快自动阅读速度"
            onClick={() => onUpdateSettings({ ...settings, autoReadSpeed: Math.min(10, autoReadSpeed + 1) })}
            className="shrink-0 rounded px-1.5 py-0.5 font-mono hover:bg-black/10"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => setAutoReadActive(false)}
            className="shrink-0 rounded-full px-2.5 py-0.5 font-medium text-white"
            style={{ backgroundColor: theme.accent }}
          >
            停止
          </button>
        </div>
      )}

      {/* TTS 悬浮听书控制条 */}
      {ttsActive && (
        <div
          className={`safe-bottom fixed inset-x-3 z-30 mx-auto max-w-2xl rounded-2xl border px-3.5 py-2.5 shadow-float backdrop-blur-xl transition-all duration-200 ${
            chromeVisible ? 'bottom-[104px]' : 'bottom-4'
          }`}
          style={{
            backgroundColor: `${theme.surface}f2`,
            borderColor: theme.border,
            color: theme.text,
          }}
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">
                {displayBook.chapters[chapterIndex]?.paragraphs[ttsParaIdx] || currentLabel}
              </div>
              <div className="mt-0.5 font-mono text-[10px]" style={{ color: theme.muted }}>
                {currentVoiceLabel}
                {ttsStatus === 'synthesizing' ? ' · 合成中' : ttsStatus === 'fallback' ? ' · 已切系统' : ''}
                {' · '}第 {ttsParaIdx + 1}/{displayBook.chapters[chapterIndex]?.paragraphs.length || 0} 段
                {' · '}{ttsPrefs.rate.toFixed(1)}x
                {sleepRemainingSec !== null ? ` · 定时 ${formatRemaining(sleepRemainingSec)}` : sleepMinutes === -1 ? ' · 本章停' : ''}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => handleTtsStep(-1)}
                title="上一段"
                className="rounded-lg p-1.5 hover:bg-black/10"
              >
                <SkipBack className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleToggleTtsPlayPause}
                title={ttsPlaying ? '暂停朗读' : '继续朗读'}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white shadow-sm"
                style={{ backgroundColor: theme.accent }}
              >
                {ttsPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => handleTtsStep(1)}
                title="下一段"
                className="rounded-lg p-1.5 hover:bg-black/10"
              >
                <SkipForward className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleUpdateTtsPrefs({ rate: Math.round(Math.max(0.6, ttsPrefs.rate - 0.1) * 10) / 10 })}
                className="rounded-lg border px-1.5 py-1 font-mono text-[11px] hover:bg-black/5"
                style={{ borderColor: theme.border }}
              >
                -
              </button>
              <button
                type="button"
                onClick={() => handleUpdateTtsPrefs({ rate: Math.round(Math.min(2.0, ttsPrefs.rate + 0.1) * 10) / 10 })}
                className="rounded-lg border px-1.5 py-1 font-mono text-[11px] hover:bg-black/5"
                style={{ borderColor: theme.border }}
              >
                +
              </button>
              <button
                type="button"
                onClick={() => {
                  setSettingsTab('tts');
                  setDrawer('settings');
                }}
                title="听书设置与切换主播"
                className="rounded-lg border px-1.5 py-1 text-[10px] hover:bg-black/5"
                style={{ borderColor: theme.border, color: theme.accent }}
              >
                主播
              </button>
              <button
                type="button"
                onClick={handleToggleTtsBar}
                title="停止并关闭听书"
                className="rounded-lg p-1.5 opacity-75 hover:bg-black/10 hover:opacity-100"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 自定义一键替换弹窗（Portal 挂载到 body） */}
      {replaceOpen && (
        <QuickReplaceModal
          book={book}
          displayBook={displayBook}
          currentChapterIndex={chapterIndex}
          initialFind={replaceInitialFind}
          purifyEnabled={purifyEnabled}
          theme={theme}
          onEnsurePurifyEnabled={() => onUpdateSettings({ ...settings, purifyEnabled: true })}
          onClose={() => setReplaceOpen(false)}
          onOpenPurifyRules={
            onOpenPurifyRules
              ? () => {
                  handleCloseReader();
                  onOpenPurifyRules();
                }
              : undefined
          }
          onNotify={onNotify}
        />
      )}

      {/* 查词典 / 百科弹窗（Portal 挂载到 body） */}
      {dictOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[58] flex items-end justify-center bg-black/35 backdrop-blur-[1px] sm:items-center sm:p-4"
            onClick={() => setDictOpen(false)}
          >
            <div
              className="animate-slide-up safe-bottom flex max-h-[82dvh] w-full max-w-md flex-col rounded-t-3xl border p-5 shadow-float sm:rounded-2xl"
              style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <BookOpenText className="h-4 w-4" style={{ color: theme.accent }} />
                  <h3 className="font-serif text-base font-bold">查词典 · 百科</h3>
                </div>
                <button
                  type="button"
                  aria-label="关闭查词典弹窗"
                  onClick={() => setDictOpen(false)}
                  className="rounded-lg p-1 hover:bg-black/10"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={dictQuery}
                  onChange={(e) => setDictQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && runDictLookup(dictQuery, dictSourceId)}
                  placeholder="输入生僻字、成语或名词..."
                  className="flex-1 rounded-xl border px-3 py-2 text-sm outline-none focus:border-[#c24531]"
                  style={{ backgroundColor: theme.bg, borderColor: theme.border, color: theme.text }}
                />
                <button
                  type="button"
                  disabled={dictLoading}
                  onClick={() => runDictLookup(dictQuery, dictSourceId)}
                  className="rounded-xl px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
                  style={{ backgroundColor: theme.accent }}
                >
                  {dictLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : '查询'}
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {DICTIONARY_SOURCES.map((src) => {
                  const active = dictSourceId === src.id;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      onClick={() => {
                        setDictSourceId(src.id);
                        if (dictQuery.trim()) void runDictLookup(dictQuery, src.id);
                      }}
                      className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition"
                      style={{
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? `${theme.accent}18` : theme.bg,
                        color: active ? theme.accent : theme.muted,
                      }}
                    >
                      {src.name}
                    </button>
                  );
                })}
              </div>
              <div
                className="mt-3 flex-1 overflow-y-auto rounded-xl border p-3 text-xs leading-relaxed scrollbar-thin"
                style={{ borderColor: theme.border, backgroundColor: theme.bg }}
              >
                {dictLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 opacity-70">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在查询释义...</span>
                  </div>
                ) : dictResult ? (
                  <div className="space-y-2.5">
                    {dictResult.summary ? (
                      <p className="whitespace-pre-wrap">{dictResult.summary}</p>
                    ) : (
                      <p style={{ color: theme.muted }}>{dictResult.error}</p>
                    )}
                    <a
                      href={dictResult.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium hover:bg-black/5"
                      style={{ borderColor: theme.border, color: theme.accent }}
                    >
                      <span>打开「{dictResult.source.name}」完整词条</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : (
                  <div className="space-y-2 py-6 text-center" style={{ color: theme.muted }}>
                    <p>已内置 6 个中文词典与百科源（源自字典大全 1.0）</p>
                    {dictQuery.trim() && (
                      <a
                        href={buildDictionaryUrl(dictSourceId, dictQuery)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline"
                        style={{ color: theme.accent }}
                      >
                        直接打开网页查询 <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* 批注高亮轻量编辑浮卡（Portal 挂载到 body） */}
      {activeNoteEditor &&
        createPortal(
          <div
            className="fixed inset-0 z-[55] flex items-end justify-center bg-black/30 backdrop-blur-[1px] sm:items-center sm:p-4"
            onClick={() => setActiveNoteEditor(null)}
          >
            <div
              className="animate-slide-up safe-bottom w-full max-w-md rounded-t-3xl border p-5 shadow-float sm:rounded-2xl"
              style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
              onClick={(e) => e.stopPropagation()}
            >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-serif text-base font-bold">段落高亮与批注</h3>
              <button
                type="button"
                aria-label="关闭批注编辑弹窗"
                onClick={() => setActiveNoteEditor(null)}
                className="rounded-lg p-1 hover:bg-black/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div
              className="mb-3 max-h-24 overflow-y-auto rounded-xl border p-2.5 text-xs leading-relaxed opacity-90 scrollbar-thin"
              style={{ borderColor: theme.border, backgroundColor: theme.bg }}
            >
              “{activeNoteEditor.quote}”
            </div>
            <div className="mb-3 flex items-center gap-2">
              <span className="text-xs" style={{ color: theme.muted }}>
                高亮色：
              </span>
              {NOTE_COLORS.map((c) => {
                const active = activeNoteEditor.color === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setActiveNoteEditor({ ...activeNoteEditor, color: c.id })}
                    className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition"
                    style={{
                      borderColor: active ? c.hex : theme.border,
                      backgroundColor: active ? `${c.hex}24` : 'transparent',
                      color: active ? c.hex : theme.text,
                    }}
                  >
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: c.hex }} />
                    <span>{c.label}</span>
                  </button>
                );
              })}
            </div>
            <textarea
              rows={3}
              value={activeNoteEditor.note}
              onChange={(e) => setActiveNoteEditor({ ...activeNoteEditor, note: e.target.value })}
              placeholder="写下你的想法或批注（留空则仅保留高亮）..."
              className="w-full rounded-xl border p-3 text-xs outline-none focus:border-[#c24531]"
              style={{ backgroundColor: theme.bg, borderColor: theme.border, color: theme.text }}
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const word = activeNoteEditor.quote.slice(0, 12);
                  setActiveNoteEditor(null);
                  handleOpenDictionary(word);
                }}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] hover:bg-black/5"
                style={{ borderColor: theme.border, color: theme.text }}
              >
                <BookOpenText className="h-3 w-3" />
                <span>查词</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const text = activeNoteEditor.quote.slice(0, 24);
                  handleOpenQuickReplace(text);
                }}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] hover:bg-black/5"
                style={{ borderColor: theme.border, color: theme.accent }}
              >
                <Replace className="h-3 w-3" />
                <span>替换文字</span>
              </button>
              <button
                type="button"
                onClick={() => handleQuickPurifyQuote(activeNoteEditor.quote)}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] hover:bg-black/5"
                style={{ borderColor: theme.border, color: theme.accent }}
              >
                <Sparkles className="h-3 w-3" />
                <span>一键加入净化规则</span>
              </button>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              {activeNoteEditor.existingId ? (
                <button
                  type="button"
                  onClick={() => handleDeleteAnnotation(activeNoteEditor.existingId!)}
                  className="inline-flex items-center gap-1 rounded-xl border border-seal/30 px-3 py-2 text-xs text-seal"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>删除</span>
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveNoteEditor(null)}
                  className="rounded-xl border px-3.5 py-2 text-xs"
                  style={{ borderColor: theme.border }}
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSaveAnnotation}
                  className="rounded-xl px-4 py-2 text-xs font-medium text-white shadow-sm"
                  style={{ backgroundColor: theme.accent }}
                >
                  保存批注
                </button>
              </div>
            </div>
          </div>
          </div>,
          document.body
        )}

      {/* 底部进度与操作栏 */}
      <footer
        className={`safe-bottom absolute inset-x-0 bottom-0 z-30 border-t px-4 py-2.5 backdrop-blur-xl transition-transform duration-200 md:px-6 ${
          chromeVisible ? 'translate-y-0' : 'translate-y-full'
        }`}
        style={{
          backgroundColor: `${theme.surface}e0`,
          borderColor: theme.border,
          color: theme.text,
        }}
      >
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <button
            type="button"
            onClick={() => (useFoliate ? foliateRef.current?.prev() : nativeRef.current?.prevPage())}
            className="rounded-lg p-1.5 transition hover:bg-black/10"
            title={settings.flow === 'paginated' ? '上一页 (←)' : '上一章 (←)'}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(safeFraction * 1000)}
            onChange={(e) => {
              const f = Number(e.target.value) / 1000;
              setFraction(f);
              if (useFoliate) foliateRef.current?.goToFraction(f);
              else nativeRef.current?.goToFraction(f);
            }}
            className="ink-slider flex-1"
            style={sliderStyle}
          />
          <span className="w-10 text-right font-mono text-xs font-medium" style={{ color: theme.muted }}>
            {pct}%
          </span>
          <button
            type="button"
            onClick={() => (useFoliate ? foliateRef.current?.next() : nativeRef.current?.nextPage())}
            className="rounded-lg p-1.5 transition hover:bg-black/10"
            title={settings.flow === 'paginated' ? '下一页 (→)' : '下一章 (→)'}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="mx-auto mt-2 flex max-w-3xl items-center justify-around text-xs">
          {[
            { id: 'toc' as const, label: '目录', icon: List },
            { id: 'bookmarks' as const, label: `书签(${bookmarks.length + annotations.length})`, icon: Bookmark },
            { id: 'search' as const, label: '搜索', icon: Search },
            { id: 'settings' as const, label: '设置', icon: Settings2 },
          ].map((item) => {
            const Icon = item.icon;
            const active = drawer === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setDrawer(active ? null : item.id)}
                className="flex items-center gap-1 rounded-xl px-2.5 py-1.5 font-medium transition hover:bg-black/10"
                style={{
                  color: active ? theme.accent : theme.text,
                  backgroundColor: active ? `${theme.accent}14` : undefined,
                }}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={handleToggleDayNight}
            title={theme.isDark ? '切换日间模式' : '切换夜间模式'}
            className="flex items-center gap-1 rounded-xl px-2.5 py-1.5 font-medium transition hover:bg-black/10"
            style={{ color: theme.text }}
          >
            {theme.isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            <span>{theme.isDark ? '日间' : '夜间'}</span>
          </button>
        </div>
      </footer>

      {/* 所见即所得排版面板：桌面端右下悬浮卡（无全屏暗遮罩），移动端 Bottom Sheet */}
      {drawer === 'settings' && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-end justify-center md:items-end md:justify-end md:p-6 md:pb-[104px]">
          <div
            className="pointer-events-auto fixed inset-0 bg-black/25 md:hidden"
            onClick={() => setDrawer(null)}
          />
          <div
            className="animate-slide-up safe-bottom pointer-events-auto relative max-h-[84vh] w-full overflow-y-auto rounded-t-3xl border p-4 shadow-float scrollbar-thin md:w-[348px] md:rounded-2xl md:p-5"
            style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full opacity-25 md:hidden" style={{ backgroundColor: theme.text }} />
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-serif text-base font-bold">页面与听书设置</h3>
              <button
                type="button"
                aria-label="关闭设置面板"
                onClick={() => setDrawer(null)}
                className="rounded-lg p-1 opacity-70 transition hover:bg-black/10 hover:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderSettingsBody()}
          </div>
        </div>
      )}

      {/* 目录 / 搜索 / 书签 / 导出 侧边抽屉 */}
      {drawer && drawer !== 'settings' && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="flex-1 bg-black/25 backdrop-blur-[1px]" onClick={() => setDrawer(null)} />
          <aside
            className="animate-slide-left safe-top safe-bottom flex h-full w-80 max-w-[88vw] flex-col border-l shadow-float"
            style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
          >
            <div
              className="flex items-center justify-between border-b px-4 py-3"
              style={{ borderColor: theme.border }}
            >
              <div className="flex items-baseline gap-2">
                <h3 className="font-serif text-base font-bold">
                  {drawer === 'toc'
                    ? '章节目录'
                    : drawer === 'search'
                      ? '全文检索'
                      : drawer === 'bookmarks'
                        ? '我的书签'
                        : '导出电子书'}
                </h3>
                {drawer === 'toc' && (
                  <span className="font-mono text-[11px]" style={{ color: theme.muted }}>
                    {(useFoliate && tocItems.length > 0 ? tocItems : displayBook.chapters).length} 章
                  </span>
                )}
              </div>
              <button
                type="button"
                aria-label="关闭侧边抽屉"
                onClick={() => setDrawer(null)}
                className="rounded-lg p-1 transition hover:bg-black/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {drawer === 'toc' && (
              <div className="space-y-2 border-b px-3 py-2.5" style={{ borderColor: theme.border }}>
                <div className="flex items-center gap-2">
                  <div className="relative min-w-0 flex-1">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
                      style={{ color: theme.muted }}
                    />
                    <input
                      type="text"
                      value={tocFilter}
                      onChange={(e) => setTocFilter(e.target.value)}
                      placeholder="筛选章节标题..."
                      className="w-full rounded-lg border py-1.5 pl-8 pr-3 text-xs outline-none transition focus:border-[#c24531]"
                      style={{
                        backgroundColor: theme.bg,
                        borderColor: theme.border,
                        color: theme.text,
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setTocReversed((r) => !r)}
                    title="切换目录正序/倒序"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition hover:opacity-80"
                    style={{
                      backgroundColor: tocReversed ? `${theme.accent}14` : theme.bg,
                      borderColor: tocReversed ? theme.accent : theme.border,
                      color: tocReversed ? theme.accent : theme.text,
                    }}
                  >
                    <span>{tocReversed ? '倒序' : '正序'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSortBookChapters}
                    title="根据章节数字重新整理顺序"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition hover:opacity-80"
                    style={{
                      backgroundColor: theme.bg,
                      borderColor: theme.border,
                      color: theme.text,
                    }}
                  >
                    <ArrowUpDown className="h-3 w-3" />
                    <span>排序</span>
                  </button>
                </div>
                {(book.sourceUrl || failedChapterIndices.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {book.sourceUrl && (
                      <button
                        type="button"
                        disabled={updatingBook}
                        onClick={handleCheckUpdateInReader}
                        className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                        style={{
                          backgroundColor: `${theme.accent}12`,
                          borderColor: `${theme.accent}44`,
                          color: theme.accent,
                        }}
                      >
                        <RefreshCw className={`h-3 w-3 ${updatingBook ? 'animate-spin' : ''}`} />
                        <span>{updatingBook ? '追更中...' : '检查更新（追更）'}</span>
                      </button>
                    )}
                    {failedChapterIndices.length > 0 && book.sourceUrl && (
                      <button
                        type="button"
                        disabled={retryingFailed}
                        onClick={() => handleRetryFailedInReader()}
                        className="inline-flex items-center gap-1 rounded-lg border border-seal/35 bg-seal-soft/50 px-2.5 py-1 text-[11px] font-medium text-seal transition hover:opacity-85 disabled:opacity-50"
                      >
                        <Wrench className={`h-3 w-3 ${retryingFailed ? 'animate-spin' : ''}`} />
                        <span>
                          {retryingFailed ? '补抓中...' : `一键补抓 ${failedChapterIndices.length} 个失败章`}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3 scrollbar-thin">
              {drawer === 'toc' && (
                <div className="space-y-0.5">
                  {useFoliate && tocItems.length > 0
                    ? filteredFoliateToc.map((item, idx) => {
                        const isActive = item.label === currentLabel;
                        return (
                          <button
                            key={`${item.href}-${idx}`}
                            ref={isActive ? activeTocBtnRef : undefined}
                            type="button"
                            onClick={async () => {
                              await foliateRef.current?.goTo(item.href);
                              setDrawer(null);
                            }}
                            className="relative flex w-full items-center truncate rounded-lg px-3 py-2.5 text-left text-sm transition hover:bg-black/5"
                            style={{
                              color: isActive ? theme.accent : theme.text,
                              backgroundColor: isActive ? `${theme.accent}12` : undefined,
                              fontWeight: isActive ? 600 : 400,
                            }}
                          >
                            {isActive && (
                              <span
                                className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full"
                                style={{ backgroundColor: theme.accent }}
                              />
                            )}
                            <span className="truncate">{item.label}</span>
                          </button>
                        );
                      })
                    : filteredNativeChapters.map(({ ch, arrayIdx }, listPos) => {
                        const isActive = arrayIdx === chapterIndex;
                        const prevVol = listPos > 0 ? filteredNativeChapters[listPos - 1].ch.volume : undefined;
                        const showVolumeHeader = Boolean(ch.volume && ch.volume !== prevVol);
                        return (
                          <div key={`${arrayIdx}-${ch.title}`}>
                            {showVolumeHeader && (
                              <div
                                className="mt-2 px-3 py-1.5 font-serif text-xs font-bold tracking-wider opacity-75"
                                style={{ color: theme.accent }}
                              >
                                {ch.volume}
                              </div>
                            )}
                            <button
                              ref={isActive ? activeTocBtnRef : undefined}
                              type="button"
                              onClick={() => {
                                const nextFrac = Math.max(
                                  0,
                                  Math.min(1, arrayIdx / Math.max(1, book.chapters.length))
                                );
                                setChapterIndex(arrayIdx);
                                setScrollRatio(0);
                                setFraction(nextFrac);
                                setCurrentLabel(ch.title);
                                nativeRef.current?.goToChapter(arrayIdx, 0);
                                setDrawer(null);
                              }}
                              className="relative flex w-full items-center truncate rounded-lg px-3 py-2.5 text-left text-sm transition hover:bg-black/5"
                              style={{
                                color: isActive ? theme.accent : theme.text,
                                backgroundColor: isActive ? `${theme.accent}12` : undefined,
                                fontWeight: isActive ? 600 : 400,
                              }}
                            >
                              {isActive && (
                                <span
                                  className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full"
                                  style={{ backgroundColor: theme.accent }}
                                />
                              )}
                              <span className="truncate">{ch.title}</span>
                            </button>
                          </div>
                        );
                      })}
                </div>
              )}

              {drawer === 'search' && (
                <div className="p-1">
                  <div className="flex gap-2">
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
                      placeholder="输入关键词回车检索..."
                      className="flex-1 rounded-xl border px-3 py-2 text-sm outline-none focus:border-[#c24531]"
                      style={{
                        backgroundColor: theme.bg,
                        borderColor: theme.border,
                        color: theme.text,
                      }}
                    />
                    <button
                      type="button"
                      onClick={handleSearch}
                      disabled={searching}
                      className="rounded-xl bg-seal px-3.5 py-2 text-xs font-medium text-white transition hover:bg-seal-hover"
                    >
                      {searching ? '...' : '搜索'}
                    </button>
                  </div>
                  {searchQuery.trim() && (
                    <button
                      type="button"
                      onClick={() => handleOpenQuickReplace(searchQuery)}
                      className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition hover:bg-black/5"
                      style={{ borderColor: theme.border, color: theme.accent, backgroundColor: theme.bg }}
                    >
                      <Replace className="h-3.5 w-3.5" />
                      <span className="truncate">一键替换「{searchQuery.trim()}」</span>
                    </button>
                  )}
                  {searchResults.length > 0 && (
                    <div className="mt-3 space-y-2">
                      <div className="flex items-center justify-between text-xs" style={{ color: theme.muted }}>
                        <span>找到 {searchResults.length} 条结果</span>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchResults([]);
                            setActiveHighlight(undefined);
                            foliateRef.current?.clearSearch();
                          }}
                          className="underline hover:opacity-80"
                        >
                          清除
                        </button>
                      </div>
                      {searchResults.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleJumpSearchResult(item)}
                          className="block w-full rounded-xl border p-3 text-left text-xs transition hover:bg-black/5"
                          style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                        >
                          <div className="font-semibold" style={{ color: theme.accent }}>
                            {item.label}
                          </div>
                          <div className="mt-1 line-clamp-2 leading-relaxed opacity-85">
                            {item.excerpt}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {drawer === 'bookmarks' && (
                <div className="space-y-3 p-1">
                  <div className="flex items-center gap-1.5 rounded-xl border p-1 text-xs" style={{ borderColor: theme.border, backgroundColor: theme.bg }}>
                    <button
                      type="button"
                      onClick={() => setNoteDrawerTab('bookmarks')}
                      className="flex-1 rounded-lg py-1.5 font-medium transition"
                      style={{
                        backgroundColor: noteDrawerTab === 'bookmarks' ? theme.surface : 'transparent',
                        color: noteDrawerTab === 'bookmarks' ? theme.accent : theme.muted,
                      }}
                    >
                      书签 ({bookmarks.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setNoteDrawerTab('annotations')}
                      className="flex-1 rounded-lg py-1.5 font-medium transition"
                      style={{
                        backgroundColor: noteDrawerTab === 'annotations' ? theme.surface : 'transparent',
                        color: noteDrawerTab === 'annotations' ? theme.accent : theme.muted,
                      }}
                    >
                      批注 ({annotations.length})
                    </button>
                  </div>

                  {noteDrawerTab === 'bookmarks' ? (
                    bookmarks.length === 0 ? (
                      <p className="py-10 text-center text-sm" style={{ color: theme.muted }}>
                        暂无书签，点击顶部书签按钮收藏当前位置
                      </p>
                    ) : (
                      bookmarks.map((bm) => (
                        <div
                          key={bm.id}
                          className="flex items-start justify-between gap-2 rounded-xl border p-3"
                          style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                        >
                          <button
                            type="button"
                            onClick={async () => {
                              if (useFoliate && bm.cfi) {
                                await foliateRef.current?.goTo(bm.cfi);
                              } else {
                                const safeIdx = Math.max(0, Math.min(displayBook.chapters.length - 1, bm.chapterIndex));
                                const ratio = bm.scrollRatio || 0;
                                setChapterIndex(safeIdx);
                                setScrollRatio(ratio);
                                setCurrentLabel(displayBook.chapters[safeIdx]?.title || bm.chapterTitle);
                                nativeRef.current?.goToChapter(safeIdx, ratio);
                              }
                              setDrawer(null);
                            }}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="truncate text-sm font-semibold">{bm.chapterTitle}</div>
                            <div className="mt-0.5 text-xs" style={{ color: theme.muted }}>
                              {bm.excerpt}
                            </div>
                          </button>
                          <button
                            type="button"
                            aria-label="删除该书签"
                            onClick={() => handleDeleteBookmark(bm.id)}
                            className="rounded-lg p-1 opacity-60 transition hover:bg-black/10 hover:opacity-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )
                  ) : (
                    <div className="space-y-2">
                      {annotations.length > 0 && (
                        <button
                          type="button"
                          onClick={handleExportAnnotationsMd}
                          className="flex w-full items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition hover:bg-black/5"
                          style={{ borderColor: theme.border, color: theme.accent }}
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>导出笔记 (.md)</span>
                        </button>
                      )}
                      {annotations.length === 0 ? (
                        <p className="py-10 text-center text-xs leading-relaxed" style={{ color: theme.muted }}>
                          暂无批注，点击顶栏「⋯ → 段落批注高亮」开启批注模式，轻点任意段落即可高亮记笔记
                        </p>
                      ) : (
                        annotations.map((ann) => {
                          const colorHex = NOTE_COLORS.find((c) => c.id === ann.color)?.hex || '#d99b26';
                          return (
                            <div
                              key={ann.id}
                              className="rounded-xl border p-3"
                              style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const safeIdx = Math.max(0, Math.min(displayBook.chapters.length - 1, ann.chapterIndex));
                                    setEngineOverride('native');
                                    setChapterIndex(safeIdx);
                                    setScrollRatio(0);
                                    setCurrentLabel(displayBook.chapters[safeIdx]?.title || ann.chapterTitle);
                                    nativeRef.current?.goToChapter(safeIdx, 0);
                                    setDrawer(null);
                                  }}
                                  className="min-w-0 flex-1 text-left"
                                >
                                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: colorHex }} />
                                    <span className="truncate">{ann.chapterTitle}</span>
                                  </div>
                                  <div
                                    className="mt-1.5 line-clamp-2 rounded px-1.5 py-1 text-xs leading-relaxed"
                                    style={{ backgroundColor: `${colorHex}1f` }}
                                  >
                                    {ann.quote}
                                  </div>
                                  {ann.note && (
                                    <div className="mt-1.5 text-xs font-medium opacity-90">
                                      笔记：{ann.note}
                                    </div>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  aria-label="删除该批注"
                                  onClick={() => handleDeleteAnnotation(ann.id)}
                                  className="rounded-lg p-1 opacity-60 hover:bg-black/10 hover:opacity-100"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}

              {drawer === 'export' && (
                <div className="space-y-2.5 p-1">
                  {isBinaryFoliateBook ? (
                    <>
                      <p className="text-xs leading-relaxed" style={{ color: theme.muted }}>
                        当前《{book.title}》为原始电子书文件（{book.sourceFileName || 'MOBI/FB2'}），由内置 foliate-js 直接渲染，可一键导出原始文件备份。
                      </p>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!rawEpubBlob) return;
                          const outName = book.sourceFileName || `${book.title}.bin`;
                          const res = await saveExportedFile(rawEpubBlob, outName);
                          if (!res.cancelled) {
                            onNotify(res.message, res.success ? 'success' : 'error');
                          }
                        }}
                        className="flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition hover:bg-black/5"
                        style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                      >
                        <div>
                          <div className="text-sm font-semibold">导出原始电子书文件</div>
                          <div className="mt-0.5 text-[11px]" style={{ color: theme.muted }}>
                            {book.sourceFileName || '保留原始格式与排版'}
                          </div>
                        </div>
                        <Download className="h-4 w-4 shrink-0" style={{ color: theme.accent }} />
                      </button>
                    </>
                  ) : (
                    <>
                      <p className="text-xs leading-relaxed" style={{ color: theme.muted }}>
                        将《{book.title}》导出到本地文件。桌面端支持原生另存为对话框，Android 端将自动保存至下载目录 `InkForgeReader`。
                      </p>
                      {(
                        [
                          { id: 'epub' as const, title: 'EPUB 3 电子书', desc: '带目录与封面排版 · 推荐' },
                          { id: 'txt' as const, title: '纯文本 TXT', desc: '通用简洁、轻量兼容' },
                          { id: 'md' as const, title: 'Markdown (.md)', desc: '带 Frontmatter 与目录锚点' },
                          { id: 'html' as const, title: '单文件离线 HTML', desc: '自带目录与日夜切换' },
                        ]
                      ).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleExport(item.id)}
                          className="flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition hover:bg-black/5"
                          style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                        >
                          <div>
                            <div className="text-sm font-semibold">{item.title}</div>
                            <div className="mt-0.5 text-[11px]" style={{ color: theme.muted }}>
                              {item.desc}
                            </div>
                          </div>
                          <Download className="h-4 w-4 shrink-0" style={{ color: theme.accent }} />
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
});
