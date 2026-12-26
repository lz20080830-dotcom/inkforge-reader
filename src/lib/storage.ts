import type { BookRecord, ReaderSettings, SiteRule } from '../types';

const DB_NAME = 'inkforge_reader_db';
const DB_VERSION = 4;
const STORE_BOOKS = 'books';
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

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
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
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listBooks(): Promise<BookRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readonly');
    const store = tx.objectStore(STORE_BOOKS);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = (req.result as BookRecord[]) || [];
      items.sort((a, b) => (b.lastReadAt || b.updatedAt) - (a.lastReadAt || a.updatedAt));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getBook(id: string): Promise<BookRecord | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readonly');
    const req = tx.objectStore(STORE_BOOKS).get(id);
    req.onsuccess = () => resolve(req.result as BookRecord | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function saveBook(book: BookRecord): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readwrite');
    tx.objectStore(STORE_BOOKS).put(book);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteBook(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readwrite');
    tx.objectStore(STORE_BOOKS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await deleteComicImagesByBook(id);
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
