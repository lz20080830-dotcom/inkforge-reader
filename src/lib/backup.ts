import JSZip from 'jszip';
import {
  clearStoredRules,
  deleteBook,
  listAllFullBooks,
  listBooks,
  listComicImagesByBook,
  listStoredRules,
  loadReaderSettings,
  putComicImagesBulk,
  saveBook,
  saveReaderSettings,
  saveStoredRulesBulk,
  type StoredComicImage,
} from './storage';
import { reloadRulesStore } from './rules';
import { reloadReplaceRules } from './purify';
import { getScrapeSettings, updateScrapeSettings } from './scrapeSettings';
import { loadTtsPrefs, saveTtsPrefs } from './tts';
import { loadShelfFolders, saveShelfFolders } from './folders';
import { webdavRequest } from './fetcher';
import type { BookRecord, BookshelfFolder, ReaderSettings, SiteRule } from '../types';

const WEBDAV_CONFIG_KEY = 'inkforge.webdavConfig.v1';
const REPLACE_RULES_KEY = 'inkforge.replaceRules.v1';
const DOWNLOAD_HISTORY_KEY = 'inkforge.downloadHistory.v1';
const SEARCH_HISTORY_KEY = 'inkforge.searchHistory.v1';

export interface WebDavConfig {
  url: string;
  username: string;
  password: string;
  remoteDir: string;
}

export const DEFAULT_WEBDAV_CONFIG: WebDavConfig = {
  url: 'https://dav.jianguoyun.com/dav/',
  username: '',
  password: '',
  remoteDir: 'InkForgeReader',
};

export interface BackupOptions {
  includeBooks: boolean;
  includeComicImages: boolean;
  includeHistory: boolean;
}

export interface BackupManifest {
  schemaVersion: number;
  appVersion: string;
  createdAt: number;
  stats: {
    books: number;
    rules: number;
    folders: number;
    comicImages: number;
    hasReplaceRules: boolean;
  };
}

export interface RestoreSummary {
  booksRestored: number;
  rulesRestored: number;
  foldersRestored: number;
  comicImagesRestored: number;
  replaceRulesRestored: boolean;
}

export interface WebDavFileItem {
  name: string;
  href: string;
  size?: number;
  lastModified?: string;
}

export function loadWebDavConfig(): WebDavConfig {
  try {
    const raw = localStorage.getItem(WEBDAV_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_WEBDAV_CONFIG };
    const parsed = JSON.parse(raw) as Partial<WebDavConfig>;
    return {
      url: typeof parsed.url === 'string' && parsed.url.trim() ? parsed.url.trim() : DEFAULT_WEBDAV_CONFIG.url,
      username: typeof parsed.username === 'string' ? parsed.username : '',
      password: typeof parsed.password === 'string' ? parsed.password : '',
      remoteDir:
        typeof parsed.remoteDir === 'string' && parsed.remoteDir.trim()
          ? parsed.remoteDir.trim().replace(/^\/+|\/+$/g, '')
          : DEFAULT_WEBDAV_CONFIG.remoteDir,
    };
  } catch {
    return { ...DEFAULT_WEBDAV_CONFIG };
  }
}

export function saveWebDavConfig(cfg: WebDavConfig): void {
  try {
    localStorage.setItem(WEBDAV_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // 忽略配额错误
  }
}

function formatBackupTimestamp(ts = Date.now()): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export async function createBackupArchive(
  options: BackupOptions,
  onProgress?: (msg: string) => void
): Promise<{ blob: Blob; filename: string; manifest: BackupManifest }> {
  const zip = new JSZip();
  const createdAt = Date.now();

  onProgress?.('正在打包阅读设置、文件夹与规则...');
  const folders = loadShelfFolders();
  const settingsBundle = {
    readerSettings: loadReaderSettings(),
    scrapeSettings: getScrapeSettings(),
    ttsPrefs: loadTtsPrefs(),
    folders,
    searchHistory: (() => {
      try {
        return JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
      } catch {
        return [];
      }
    })(),
  };
  zip.file('settings.json', JSON.stringify(settingsBundle, null, 2));

  const storedRules = await listStoredRules();
  zip.file('rules.json', JSON.stringify(storedRules, null, 2));

  const rawReplaceRules = localStorage.getItem(REPLACE_RULES_KEY);
  if (rawReplaceRules) {
    zip.file('replace-rules.json', rawReplaceRules);
  }

  if (options.includeHistory) {
    const rawHist = localStorage.getItem(DOWNLOAD_HISTORY_KEY);
    if (rawHist) {
      zip.file('download-history.json', rawHist);
    }
  }

  let booksCount = 0;
  let comicImagesCount = 0;
  if (options.includeBooks) {
    onProgress?.('正在导出书架书籍、阅读进度与批注...');
    const fullBooks = await listAllFullBooks();
    booksCount = fullBooks.length;
    const serializableBooks = fullBooks.map((b) => {
      const { epubBlob: _drop, ...rest } = b;
      return { ...rest, payloadHydrated: true };
    });
    zip.file('books.json', JSON.stringify(serializableBooks));

    if (options.includeComicImages) {
      const comicBooks = fullBooks.filter((b) => b.kind === 'comic');
      const imgMetaIndex: Array<{ key: string; bookId: string; mime: string; name: string; entryPath: string }> = [];
      for (const cb of comicBooks) {
        onProgress?.(`正在打包漫画图片：《${cb.title}》...`);
        const imgs = await listComicImagesByBook(cb.id);
        for (let i = 0; i < imgs.length; i++) {
          const item = imgs[i];
          const entryPath = `comic-images/${cb.id}/${i}.bin`;
          const ab = await item.blob.arrayBuffer();
          zip.file(entryPath, ab);
          imgMetaIndex.push({
            key: item.key,
            bookId: item.bookId,
            mime: item.mime,
            name: item.name,
            entryPath,
          });
          comicImagesCount++;
        }
      }
      if (imgMetaIndex.length > 0) {
        zip.file('comic-images-index.json', JSON.stringify(imgMetaIndex));
      }
    }
  }

  const manifest: BackupManifest = {
    schemaVersion: 1,
    appVersion: '1.2.0',
    createdAt,
    stats: {
      books: booksCount,
      rules: storedRules.length,
      folders: folders.length,
      comicImages: comicImagesCount,
      hasReplaceRules: Boolean(rawReplaceRules),
    },
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  onProgress?.('正在压缩备份归档...');
  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  const filename = `墨铸阅读备份-${formatBackupTimestamp(createdAt)}.inkforge.zip`;
  return { blob, filename, manifest };
}

export async function restoreBackupArchive(
  blob: Blob,
  mode: 'merge' | 'overwrite',
  onProgress?: (msg: string) => void
): Promise<RestoreSummary> {
  onProgress?.('正在解析备份包...');
  const zip = await JSZip.loadAsync(blob);
  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) {
    throw new Error('备份包无效：缺少 manifest.json');
  }
  const manifest = JSON.parse(await manifestFile.async('string')) as BackupManifest;
  if (!manifest || typeof manifest.schemaVersion !== 'number') {
    throw new Error('备份包格式损坏或版本不兼容');
  }

  let foldersRestored = 0;
  const settingsFile = zip.file('settings.json');
  if (settingsFile) {
    onProgress?.('正在恢复阅读设置与书架文件夹...');
    const s = JSON.parse(await settingsFile.async('string')) as {
      readerSettings?: ReaderSettings;
      scrapeSettings?: ReturnType<typeof getScrapeSettings>;
      ttsPrefs?: ReturnType<typeof loadTtsPrefs>;
      folders?: BookshelfFolder[];
      searchHistory?: string[];
    };
    if (s.readerSettings) saveReaderSettings(s.readerSettings);
    if (s.scrapeSettings) updateScrapeSettings(s.scrapeSettings);
    if (s.ttsPrefs) saveTtsPrefs(s.ttsPrefs);
    if (Array.isArray(s.folders)) {
      if (mode === 'overwrite') {
        saveShelfFolders(s.folders);
        foldersRestored = s.folders.length;
      } else {
        const cur = loadShelfFolders();
        const existingNames = new Set(cur.map((f) => f.name));
        const merged = [...cur];
        for (const f of s.folders) {
          if (f && f.name && !existingNames.has(f.name)) {
            merged.push(f);
            existingNames.add(f.name);
            foldersRestored++;
          }
        }
        saveShelfFolders(merged);
      }
    }
    if (Array.isArray(s.searchHistory)) {
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(s.searchHistory.slice(0, 12)));
      } catch {
        // ignore
      }
    }
  }

  let replaceRulesRestored = false;
  const replaceFile = zip.file('replace-rules.json');
  if (replaceFile) {
    const raw = await replaceFile.async('string');
    if (raw.trim()) {
      localStorage.setItem(REPLACE_RULES_KEY, raw);
      reloadReplaceRules();
      replaceRulesRestored = true;
    }
  }

  const histFile = zip.file('download-history.json');
  if (histFile) {
    const raw = await histFile.async('string');
    if (raw.trim()) {
      localStorage.setItem(DOWNLOAD_HISTORY_KEY, raw);
    }
  }

  let rulesRestored = 0;
  const rulesFile = zip.file('rules.json');
  if (rulesFile) {
    onProgress?.('正在恢复自定义书源规则...');
    const rules = JSON.parse(await rulesFile.async('string')) as SiteRule[];
    if (Array.isArray(rules)) {
      if (mode === 'overwrite') {
        await clearStoredRules();
      }
      if (rules.length > 0) {
        await saveStoredRulesBulk(rules);
        rulesRestored = rules.length;
      }
      await reloadRulesStore();
    }
  }

  let booksRestored = 0;
  const booksFile = zip.file('books.json');
  if (booksFile) {
    onProgress?.('正在恢复书架书籍与阅读进度...');
    const incomingBooks = JSON.parse(await booksFile.async('string')) as BookRecord[];
    if (Array.isArray(incomingBooks)) {
      if (mode === 'overwrite') {
        const existing = await listBooks();
        for (const old of existing) {
          await deleteBook(old.id);
        }
      }
      for (const b of incomingBooks) {
        if (!b || !b.id || !b.title) continue;
        await saveBook({
          ...b,
          chapters: Array.isArray(b.chapters) ? b.chapters : [],
          bookmarks: Array.isArray(b.bookmarks) ? b.bookmarks : [],
          payloadHydrated: true,
        });
        booksRestored++;
      }
    }
  }

  let comicImagesRestored = 0;
  const imgIdxFile = zip.file('comic-images-index.json');
  if (imgIdxFile) {
    onProgress?.('正在恢复漫画本地图片缓存...');
    const idxList = JSON.parse(await imgIdxFile.async('string')) as Array<{
      key: string;
      bookId: string;
      mime: string;
      name: string;
      entryPath: string;
    }>;
    if (Array.isArray(idxList) && idxList.length > 0) {
      const batch: StoredComicImage[] = [];
      for (const item of idxList) {
        const entry = zip.file(item.entryPath);
        if (!entry) continue;
        const u8 = await entry.async('uint8array');
        batch.push({
          key: item.key,
          bookId: item.bookId,
          mime: item.mime || 'image/jpeg',
          name: item.name || 'page.jpg',
          blob: new Blob([u8 as BlobPart], { type: item.mime || 'image/jpeg' }),
        });
        comicImagesRestored++;
        if (batch.length >= 40) {
          await putComicImagesBulk(batch.splice(0, batch.length));
        }
      }
      if (batch.length > 0) {
        await putComicImagesBulk(batch);
      }
    }
  }

  return {
    booksRestored,
    rulesRestored,
    foldersRestored,
    comicImagesRestored,
    replaceRulesRestored,
  };
}

function buildWebDavDirUrl(cfg: WebDavConfig): string {
  const base = cfg.url.trim().replace(/\/+$/, '');
  const dir = cfg.remoteDir.trim().replace(/^\/+|\/+$/g, '');
  return dir ? `${base}/${dir}/` : `${base}/`;
}

function blobToBase64Simple(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const idx = raw.indexOf(',');
      resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
    };
    reader.onerror = () => reject(reader.error || new Error('读取备份数据失败'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(b64: string, mime = 'application/zip'): Blob {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export async function ensureWebDavDir(cfg: WebDavConfig): Promise<void> {
  const dirUrl = buildWebDavDirUrl(cfg);
  const probe = await webdavRequest({
    url: dirUrl,
    method: 'PROPFIND',
    username: cfg.username,
    password: cfg.password,
    depth: '0',
    timeoutSecs: 20,
  });
  if (probe.status === 401 || probe.status === 403) {
    throw new Error(`WebDAV 认证失败（HTTP ${probe.status}），请检查账号与应用密码`);
  }
  if (probe.status === 404) {
    const mk = await webdavRequest({
      url: dirUrl,
      method: 'MKCOL',
      username: cfg.username,
      password: cfg.password,
      timeoutSecs: 20,
    });
    if (!mk.ok && mk.status !== 405 && mk.status !== 301) {
      throw new Error(`创建远端备份目录失败（HTTP ${mk.status}）`);
    }
  } else if (!probe.ok && probe.status !== 207) {
    throw new Error(`连接 WebDAV 失败（HTTP ${probe.status}）`);
  }
}

export async function testWebDavConnection(cfg: WebDavConfig): Promise<{ ok: boolean; message: string }> {
  if (!cfg.url.trim()) return { ok: false, message: '请填写 WebDAV 服务器地址' };
  await ensureWebDavDir(cfg);
  return { ok: true, message: `连接成功，备份目录已就绪：${buildWebDavDirUrl(cfg)}` };
}

export async function uploadBackupToWebDav(
  cfg: WebDavConfig,
  options: BackupOptions,
  onProgress?: (msg: string) => void
): Promise<{ filename: string; bytes: number; remoteUrl: string }> {
  onProgress?.('正在校验 WebDAV 远端目录...');
  await ensureWebDavDir(cfg);
  const { blob, filename } = await createBackupArchive(options, onProgress);
  onProgress?.(`正在上传备份到云端（${(blob.size / 1024).toFixed(1)} KB）...`);
  const b64 = await blobToBase64Simple(blob);
  const remoteUrl = `${buildWebDavDirUrl(cfg)}${encodeURIComponent(filename)}`;
  const putRes = await webdavRequest({
    url: remoteUrl,
    method: 'PUT',
    username: cfg.username,
    password: cfg.password,
    bodyBase64: b64,
    contentType: 'application/zip',
    timeoutSecs: 120,
  });
  if (!putRes.ok && putRes.status !== 201 && putRes.status !== 204) {
    throw new Error(`上传云端备份失败（HTTP ${putRes.status}）`);
  }
  return { filename, bytes: blob.size, remoteUrl };
}

export function parseWebDavPropfindXml(xmlText: string): WebDavFileItem[] {
  const items: WebDavFileItem[] = [];
  const respRe = /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let m: RegExpExecArray | null;
  while ((m = respRe.exec(xmlText)) !== null) {
    const block = m[1];
    const hrefMatch = block.match(/<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i);
    if (!hrefMatch?.[1]) continue;
    const href = hrefMatch[1].trim();
    if (href.endsWith('/')) continue;
    const seg = href.split('/').filter(Boolean).pop() || '';
    let decodedName = seg;
    try {
      decodedName = decodeURIComponent(seg);
    } catch {
      // ignore
    }
    if (!/\.zip$/i.test(decodedName)) continue;

    const lenMatch = block.match(
      /<(?:[a-zA-Z0-9_-]+:)?getcontentlength\b[^>]*>(\d+)<\/(?:[a-zA-Z0-9_-]+:)?getcontentlength>/i
    );
    const modMatch = block.match(
      /<(?:[a-zA-Z0-9_-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getlastmodified>/i
    );
    items.push({
      name: decodedName,
      href,
      size: lenMatch ? Number(lenMatch[1]) : undefined,
      lastModified: modMatch ? modMatch[1].trim() : undefined,
    });
  }
  items.sort((a, b) => b.name.localeCompare(a.name));
  return items;
}

export async function listWebDavBackups(cfg: WebDavConfig): Promise<WebDavFileItem[]> {
  await ensureWebDavDir(cfg);
  const dirUrl = buildWebDavDirUrl(cfg);
  const res = await webdavRequest({
    url: dirUrl,
    method: 'PROPFIND',
    username: cfg.username,
    password: cfg.password,
    depth: '1',
    timeoutSecs: 30,
  });
  if (!res.ok && res.status !== 207) {
    throw new Error(`获取云端备份列表失败（HTTP ${res.status}）`);
  }
  return parseWebDavPropfindXml(res.bodyText);
}

export async function downloadWebDavBackup(cfg: WebDavConfig, item: WebDavFileItem): Promise<Blob> {
  const dirUrl = buildWebDavDirUrl(cfg);
  let targetUrl: string;
  try {
    targetUrl = item.href.startsWith('http')
      ? item.href
      : new URL(item.href, dirUrl).toString();
  } catch {
    targetUrl = `${dirUrl}${encodeURIComponent(item.name)}`;
  }
  if (new URL(targetUrl).origin !== new URL(dirUrl).origin) {
    throw new Error('安全校验失败：WebDAV 备份文件链接与配置服务器不同源，已拒绝发送凭据');
  }
  const res = await webdavRequest({
    url: targetUrl,
    method: 'GET',
    username: cfg.username,
    password: cfg.password,
    responseAsBase64: true,
    timeoutSecs: 120,
  });
  if (!res.ok || !res.bodyBase64) {
    throw new Error(`下载云端备份失败（HTTP ${res.status}）`);
  }
  return base64ToBlob(res.bodyBase64, 'application/zip');
}
