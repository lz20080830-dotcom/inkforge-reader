import type { BookRecord, ChapterContent, ReaderSettings, SiteRule } from '../types';

const DB_NAME = 'inkforge_reader_db';
const DB_VERSION = 5;
const STORE_BOOKS = 'books';
const STORE_BOOK_PAYLOADS = 'book_payloads';
const STORE_SCRAPE_CHECKPOINTS = 'scrape_checkpoints';
const STORE_RULES = 'rules';
const STORE_COMIC_IMAGES = 'comic_images';
const STORE_CUSTOM_FONTS = 'custom_fonts';
const SETTINGS_KEY = 'inkforge.readerSettings.v1';

export interface StoredCustomFont {
  id: string;
  name: string;
  family: string;
  format: 'truetype' | 'opentype' | 'woff2' | 'woff';
  size: number;
  blob: Blob;
  createdAt: number;
}

export interface StoredComicImage {
  key: string;
  bookId: string;
  blob: Blob;
  mime: string;
  name: string;
}

export interface StoredBookPayload {
  bookId: string;
  chapters: ChapterContent[];
  epubBlob?: Blob;
  updatedAt: number;
}

export interface ScrapeCheckpointRecord {
  id: string;
  bookId?: string;
  sourceUrl: string;
  title: string;
  kind: 'novel' | 'comic';
  startChap: number;
  endChap: number;
  chapters: Array<{ offset: number; chapter: ChapterContent }>;
  updatedAt: number;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'paper',
  font: 'serif',
  fontSize: 19,
  lineHeight: 1.9,
  maxWidth: 740,
  flow: 'paginated',
  engine: 'foliate',
  pageTurnMode: 'slide',
  swipeSensitivity: 'high',
  paragraphSpacing: 0.75,
  indent: true,
  comicMode: 'webtoon',
  comicBg: 'dark',
  comicFit: 'width',
  purifyEnabled: true,
  fontWeight: 'normal',
  letterSpacing: 0,
  pagePaddingX: 20,
  titleAlign: 'left',
  customFontId: '',
  brightness: 100,
  eyeCareWarmth: 0,
  showHeader: true,
  showFooter: true,
  volumeKeyPaging: false,
  tapTurnMode: 'standard',
  keepScreenOn: false,
  autoReadSpeed: 4,
  customThemeColors: null,
  dayThemeBeforeNight: 'paper',
};

export function isFailedChapter(ch: ChapterContent, isComic = false): boolean {
  if (isComic) {
    return !ch.images || ch.images.length === 0;
  }
  if (!ch.paragraphs || ch.paragraphs.length === 0) return true;
  if (ch.wordCount === 0 && ch.paragraphs[0]?.startsWith('[本章抓取失败:')) return true;
  return false;
}

export function countBookFailedChapters(book: Pick<BookRecord, 'kind' | 'chapters' | 'failedChapterCount'>): number {
  if (book.chapters.length > 0) {
    const isComic = book.kind === 'comic';
    let failed = 0;
    for (const ch of book.chapters) {
      if (isFailedChapter(ch, isComic)) failed++;
    }
    return failed;
  }
  return book.failedChapterCount ?? 0;
}

export function getBookChapterCount(book: Pick<BookRecord, 'chapters' | 'chapterCount'>): number {
  return book.chapters.length > 0 ? book.chapters.length : (book.chapterCount ?? 0);
}

export function toLightweightBookMeta(book: BookRecord): BookRecord {
  const hasChapters = book.chapters.length > 0;
  const chapterCount = hasChapters ? book.chapters.length : (book.chapterCount ?? 0);
  const failedChapterCount = hasChapters
    ? countBookFailedChapters(book)
    : (book.failedChapterCount ?? 0);
  const latestChapterTitle = hasChapters
    ? book.chapters[book.chapters.length - 1]?.title || book.latestChapterTitle
    : book.latestChapterTitle;

  return {
    ...book,
    chapters: [],
    epubBlob: undefined,
    chapterCount,
    failedChapterCount,
    latestChapterTitle,
    payloadHydrated: false,
  };
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BOOK_PAYLOADS)) {
        db.createObjectStore(STORE_BOOK_PAYLOADS, { keyPath: 'bookId' });
      }
      if (!db.objectStoreNames.contains(STORE_SCRAPE_CHECKPOINTS)) {
        db.createObjectStore(STORE_SCRAPE_CHECKPOINTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_RULES)) {
        db.createObjectStore(STORE_RULES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_COMIC_IMAGES)) {
        const imgStore = db.createObjectStore(STORE_COMIC_IMAGES, { keyPath: 'key' });
        imgStore.createIndex('by_book', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CUSTOM_FONTS)) {
        db.createObjectStore(STORE_CUSTOM_FONTS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB 被其他标签页阻塞'));
    };
  });
  return dbPromise;
}

async function migrateLegacyBooksInBackground(legacyBooks: BookRecord[]): Promise<void> {
  if (legacyBooks.length === 0) return;
  try {
    const db = await openDb();
    for (const full of legacyBooks) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_BOOKS, STORE_BOOK_PAYLOADS], 'readwrite');
        const payloadStore = tx.objectStore(STORE_BOOK_PAYLOADS);
        const bookStore = tx.objectStore(STORE_BOOKS);
        // 事务内重查最新记录，避免把已删除书籍复活或用旧快照覆盖新阅读进度
        const curReq = bookStore.get(full.id);
        curReq.onsuccess = () => {
          const current = curReq.result as BookRecord | undefined;
          if (!current) return;
          if (!((current.chapters && current.chapters.length > 0) || current.epubBlob)) return;
          payloadStore.put({
            bookId: current.id,
            chapters: current.chapters,
            epubBlob: current.epubBlob,
            updatedAt: current.updatedAt || Date.now(),
          } satisfies StoredBookPayload);
          bookStore.put(toLightweightBookMeta(current));
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  } catch {
    // 后台迁移失败不影响本次阅读，下次启动会自动重试
  }
}

/**
 * 书架轻量读取：仅加载元信息，不把所有书的章节正文与 EPUB 二进制一次性读进内存
 */
export async function listBooks(): Promise<BookRecord[]> {
  const db = await openDb();
  const legacyToMigrate: BookRecord[] = [];
  const items = await new Promise<BookRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readonly');
    const store = tx.objectStore(STORE_BOOKS);
    const out: BookRecord[] = [];
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        out.sort((a, b) => (b.lastReadAt || b.updatedAt) - (a.lastReadAt || a.updatedAt));
        resolve(out);
        return;
      }
      const rec = cursor.value as BookRecord;
      if ((rec.chapters && rec.chapters.length > 0) || rec.epubBlob) {
        legacyToMigrate.push(rec);
        out.push(toLightweightBookMeta(rec));
      } else {
        out.push({ ...rec, chapters: [], epubBlob: undefined, payloadHydrated: false });
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });

  if (legacyToMigrate.length > 0) {
    void migrateLegacyBooksInBackground(legacyToMigrate);
  }
  return items;
}

/**
 * 按需加载单本书的完整数据（元信息 + 全部章节 + EPUB 二进制）
 */
export async function getBook(id: string): Promise<BookRecord | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOOKS, STORE_BOOK_PAYLOADS], 'readonly');
    let meta: BookRecord | undefined;
    let payload: StoredBookPayload | undefined;

    const metaReq = tx.objectStore(STORE_BOOKS).get(id);
    metaReq.onsuccess = () => {
      meta = metaReq.result as BookRecord | undefined;
    };
    const payloadReq = tx.objectStore(STORE_BOOK_PAYLOADS).get(id);
    payloadReq.onsuccess = () => {
      payload = payloadReq.result as StoredBookPayload | undefined;
    };

    tx.oncomplete = () => {
      if (!meta) {
        resolve(undefined);
        return;
      }
      const chapters = payload?.chapters ?? meta.chapters ?? [];
      const epubBlob = payload?.epubBlob ?? meta.epubBlob;
      resolve({
        ...meta,
        chapters,
        epubBlob,
        chapterCount: chapters.length || meta.chapterCount || 0,
        failedChapterCount: chapters.length > 0 ? countBookFailedChapters({ kind: meta.kind, chapters }) : (meta.failedChapterCount ?? 0),
        latestChapterTitle: chapters.length > 0 ? chapters[chapters.length - 1]?.title || meta.latestChapterTitle : meta.latestChapterTitle,
        payloadHydrated: true,
      });
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function hydrateBook(book: BookRecord): Promise<BookRecord> {
  if (book.payloadHydrated !== false && (book.chapters.length > 0 || book.epubBlob || (book.chapterCount ?? 0) === 0)) {
    return book;
  }
  const full = await getBook(book.id);
  return full ? { ...full, ...book, chapters: full.chapters, epubBlob: full.epubBlob, payloadHydrated: true } : book;
}

export async function listAllFullBooks(): Promise<BookRecord[]> {
  const metas = await listBooks();
  const fullList: BookRecord[] = [];
  for (const meta of metas) {
    const full = await getBook(meta.id);
    if (full) fullList.push(full);
  }
  return fullList;
}

export async function saveBook(book: BookRecord): Promise<void> {
  const db = await openDb();
  const isMetaOnly = book.payloadHydrated === false;

  if (isMetaOnly) {
    const meta = toLightweightBookMeta(book);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readwrite');
      tx.objectStore(STORE_BOOKS).put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  const meta = toLightweightBookMeta(book);
  const payload: StoredBookPayload = {
    bookId: book.id,
    chapters: book.chapters,
    epubBlob: book.epubBlob,
    updatedAt: book.updatedAt || Date.now(),
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOOKS, STORE_BOOK_PAYLOADS], 'readwrite');
    tx.objectStore(STORE_BOOKS).put(meta);
    tx.objectStore(STORE_BOOK_PAYLOADS).put(payload);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteBook(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_BOOKS, STORE_BOOK_PAYLOADS], 'readwrite');
    tx.objectStore(STORE_BOOKS).delete(id);
    tx.objectStore(STORE_BOOK_PAYLOADS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await deleteComicImagesByBook(id);
}

export async function saveScrapeCheckpoint(record: ScrapeCheckpointRecord): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SCRAPE_CHECKPOINTS, 'readwrite');
    tx.objectStore(STORE_SCRAPE_CHECKPOINTS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getScrapeCheckpoint(id: string): Promise<ScrapeCheckpointRecord | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SCRAPE_CHECKPOINTS, 'readonly');
    const req = tx.objectStore(STORE_SCRAPE_CHECKPOINTS).get(id);
    req.onsuccess = () => resolve(req.result as ScrapeCheckpointRecord | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteScrapeCheckpoint(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SCRAPE_CHECKPOINTS, 'readwrite');
    tx.objectStore(STORE_SCRAPE_CHECKPOINTS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearOldScrapeCheckpoints(maxAgeMs = 7 * 24 * 3600 * 1000): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  const cutoff = Date.now() - maxAgeMs;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SCRAPE_CHECKPOINTS, 'readwrite');
    const store = tx.objectStore(STORE_SCRAPE_CHECKPOINTS);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const rec = cursor.value as ScrapeCheckpointRecord;
      if (!rec.updatedAt || rec.updatedAt < cutoff) {
        cursor.delete();
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function putComicImagesBulk(entries: StoredComicImage[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  const BATCH = 50;
  for (let i = 0; i < entries.length; i += BATCH) {
    const slice = entries.slice(i, i + BATCH);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_COMIC_IMAGES, 'readwrite');
      const store = tx.objectStore(STORE_COMIC_IMAGES);
      for (const entry of slice) {
        store.put(entry);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

export async function getComicImagesByKeys(keys: string[]): Promise<Map<string, Blob>> {
  const result = new Map<string, Blob>();
  if (keys.length === 0) return result;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_COMIC_IMAGES, 'readonly');
    const store = tx.objectStore(STORE_COMIC_IMAGES);
    for (const key of keys) {
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result as StoredComicImage | undefined;
        if (rec?.blob) result.set(key, rec.blob);
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return result;
}

export async function listComicImagesByBook(bookId: string): Promise<StoredComicImage[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_COMIC_IMAGES, 'readonly');
    const idx = tx.objectStore(STORE_COMIC_IMAGES).index('by_book');
    const req = idx.getAll(IDBKeyRange.only(bookId));
    req.onsuccess = () => resolve((req.result as StoredComicImage[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteComicImagesByBook(bookId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_COMIC_IMAGES, 'readwrite');
    const store = tx.objectStore(STORE_COMIC_IMAGES);
    const idx = store.index('by_book');
    const req = idx.openCursor(IDBKeyRange.only(bookId));
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function loadReaderSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_READER_SETTINGS;
    return { ...DEFAULT_READER_SETTINGS, ...(JSON.parse(raw) as Partial<ReaderSettings>) };
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

export function saveReaderSettings(settings: ReaderSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export async function listStoredRules(): Promise<SiteRule[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RULES, 'readonly');
    const req = tx.objectStore(STORE_RULES).getAll();
    req.onsuccess = () => resolve((req.result as SiteRule[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function putStoredRule(rule: SiteRule): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RULES, 'readwrite');
    tx.objectStore(STORE_RULES).put(rule);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveStoredRulesBulk(rules: SiteRule[]): Promise<void> {
  if (rules.length === 0) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RULES, 'readwrite');
    const store = tx.objectStore(STORE_RULES);
    for (const rule of rules) {
      store.put(rule);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteStoredRule(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RULES, 'readwrite');
    tx.objectStore(STORE_RULES).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearStoredRules(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RULES, 'readwrite');
    tx.objectStore(STORE_RULES).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listStoredFonts(): Promise<StoredCustomFont[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_FONTS, 'readonly');
    const req = tx.objectStore(STORE_CUSTOM_FONTS).getAll();
    req.onsuccess = () => {
      const list = (req.result as StoredCustomFont[]) || [];
      list.sort((a, b) => b.createdAt - a.createdAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveStoredFont(font: StoredCustomFont): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_FONTS, 'readwrite');
    tx.objectStore(STORE_CUSTOM_FONTS).put(font);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteStoredFont(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_FONTS, 'readwrite');
    tx.objectStore(STORE_CUSTOM_FONTS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
