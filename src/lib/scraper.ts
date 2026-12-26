import { fetchBinaryAsBlob, fetchHtml } from './fetcher';
import {
  normalizeChapterOrder,
  parseCatalogPage,
  parseChapterPage,
  parseComicChapterPage,
  sortChaptersByNumber,
} from './parser';
import { getDefaultComicRule, matchRule } from './rules';
import { loadReplaceRules, purifyChapter, purifyTextWithStats } from './purify';
import { putComicImagesBulk, type StoredComicImage } from './storage';
import { makeThumbnailDataUrl } from './importer';
import type {
  BookRecord,
  CatalogResult,
  ChapterContent,
  ChapterRef,
  ComicPageRef,
  EncodingOption,
  ScrapeLogEntry,
  ScrapeProgress,
  SiteRule,
  SourceKind,
} from '../types';

export type ContentMode = 'auto' | SourceKind;

export interface ScrapeOptions {
  url?: string;
  ruleId?: string;
  contentMode?: ContentMode;
  encoding?: EncodingOption;
  concurrency?: number;
  delayMs?: number;
  getConcurrency?: () => number;
  getDelayMs?: () => number;
  startIndex?: number;
  endIndex?: number;
  fetchCover?: boolean;
  applyPurify?: boolean;
  onLog?: (entry: ScrapeLogEntry) => void;
  onProgress?: (progress: ScrapeProgress) => void;
  signal?: AbortSignal;
  isPaused?: () => boolean;
}

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function countWords(paragraphs: string[]): number {
  return paragraphs.reduce((acc, p) => acc + p.replace(/\s+/g, '').length, 0);
}

function mimeToExt(mime: string, fallbackUrl?: string): string {
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('avif')) return 'avif';
  if (mime.includes('bmp')) return 'bmp';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  const m = fallbackUrl?.match(/\.(jpg|jpeg|png|webp|gif|avif|bmp)(?:\?|#|$)/i);
  if (m) return m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  return 'jpg';
}

function buildEffectiveRule(url: string, ruleId?: string, contentMode: ContentMode = 'auto'): { rule: SiteRule; kind: SourceKind } {
  const matched = matchRule(url, ruleId);
  if (contentMode === 'comic') {
    if (matched.kind === 'comic') return { rule: matched, kind: 'comic' };
    const fallback = getDefaultComicRule();
    return {
      rule: {
        ...matched,
        kind: 'comic',
        catalog: {
          ...matched.catalog,
          chapterLinkSelectors: Array.from(
            new Set([...fallback.catalog.chapterLinkSelectors, ...matched.catalog.chapterLinkSelectors])
          ),
          skipLatestSectionBeforeSecondDt: false,
        },
        chapter: {
          ...fallback.chapter,
          titleSelectors: Array.from(new Set([...matched.chapter.titleSelectors, ...fallback.chapter.titleSelectors])),
        },
      },
      kind: 'comic',
    };
  }
  if (contentMode === 'novel') {
    return { rule: matched, kind: 'novel' };
  }
  return { rule: matched, kind: matched.kind === 'comic' ? 'comic' : 'novel' };
}

export async function fetchFullCatalog(
  url: string,
  options: {
    ruleId?: string;
    contentMode?: ContentMode;
    encoding?: EncodingOption;
    maxPages?: number;
    autoSortByNumber?: boolean;
    onLog?: (entry: ScrapeLogEntry) => void;
  } = {}
): Promise<CatalogResult> {
  const {
    ruleId,
    contentMode = 'auto',
    encoding = 'auto',
    maxPages = 200,
    autoSortByNumber = true,
    onLog,
  } = options;
  const { rule, kind } = buildEffectiveRule(url, ruleId, contentMode);
  const visited = new Set<string>();
  const allChapters: ChapterRef[] = [];
  const seenChapterUrls = new Set<string>();

  let currentUrl: string | undefined = url.trim();
  let firstCatalog: CatalogResult | null = null;
  let pageCount = 0;

  while (currentUrl && !visited.has(currentUrl) && pageCount < maxPages) {
    visited.add(currentUrl);
    pageCount++;
    onLog?.({ time: nowTime(), level: 'info', message: `正在解析目录第 ${pageCount} 页: ${currentUrl}` });

    const effectiveEncoding = encoding !== 'auto' ? encoding : rule.encoding || 'auto';
    const resp = await fetchHtml(currentUrl, { encoding: effectiveEncoding });
    const parsed = parseCatalogPage(resp.html, resp.finalUrl, rule, resp.detectedEncoding);

    if (!firstCatalog) {
      firstCatalog = parsed;
    } else if (!firstCatalog.coverUrl && parsed.coverUrl) {
      firstCatalog.coverUrl = parsed.coverUrl;
    }

    let added = 0;
    for (const ch of parsed.chapters) {
      if (seenChapterUrls.has(ch.url)) continue;
      seenChapterUrls.add(ch.url);
      allChapters.push({ ...ch, index: allChapters.length });
      added++;
    }

    onLog?.({
      time: nowTime(),
      level: added > 0 ? 'success' : 'warn',
      message: `目录第 ${pageCount} 页识别编码 ${resp.detectedEncoding}，新增 ${added} 章（累计 ${allChapters.length} 章）`,
    });

    currentUrl = parsed.nextPageUrl && !visited.has(parsed.nextPageUrl) ? parsed.nextPageUrl : undefined;
    if (added === 0 && pageCount > 1) break;
  }

  if (!firstCatalog) {
    throw new Error('未能解析到目录页内容');
  }

  let orderedChapters = allChapters;
  if (autoSortByNumber) {
    const sorted = sortChaptersByNumber(allChapters);
    if (sorted.sortedCount >= 3 && sorted.changed) {
      orderedChapters = sorted.chapters;
      onLog?.({
        time: nowTime(),
        level: 'info',
        message: `已按章节数字自动整理顺序（识别 ${sorted.sortedCount} 章）`,
      });
    }
  } else {
    const { chapters: normChapters, reversed } = normalizeChapterOrder(allChapters);
    orderedChapters = normChapters;
    if (reversed) {
      onLog?.({
        time: nowTime(),
        level: 'info',
        message: '检测到目录为倒序排列，已自动调整为正序（第 1 章 → 最新章）',
      });
    }
  }

  return {
    ...firstCatalog,
    kind,
    chapters:
      kind === 'comic'
        ? orderedChapters
        : (() => {
            const activeRules = loadReplaceRules();
            const ctx = { bookTitle: firstCatalog.title, sourceUrl: firstCatalog.url };
            return orderedChapters.map((ch) => {
              const cleaned = purifyTextWithStats(ch.title, activeRules, ctx, 'title').text.trim();
              return cleaned ? { ...ch, title: cleaned } : ch;
            });
          })(),
  };
}

async function fetchSingleChapterWithPagination(
  ref: ChapterRef,
  rule: SiteRule,
  encoding: EncodingOption,
  referer: string,
  knownChapterUrls: Set<string>,
  maxSubPages = 30
): Promise<ChapterContent> {
  const visited = new Set<string>();
  let currentUrl: string | undefined = ref.url;
  let mergedParagraphs: string[] = [];
  let title = ref.title;
  let pagesFetched = 0;

  while (currentUrl && !visited.has(currentUrl) && pagesFetched < maxSubPages) {
    visited.add(currentUrl);
    const resp = await fetchHtml(currentUrl, { encoding, referer });
    if (resp.finalUrl !== currentUrl && visited.has(resp.finalUrl)) {
      break;
    }
    visited.add(resp.finalUrl);
    const parsed = parseChapterPage(resp.html, resp.finalUrl, rule, knownChapterUrls);
    pagesFetched++;

    if (!title && parsed.title) {
      title = parsed.title;
    }
    if (parsed.paragraphs.length > 0) {
      // 去除跨页重复的首段提示
      const filtered = parsed.paragraphs.filter((p) => {
        if (mergedParagraphs.length === 0) return true;
        return p !== mergedParagraphs[mergedParagraphs.length - 1];
      });
      mergedParagraphs = mergedParagraphs.concat(filtered);
    }

    currentUrl = parsed.nextPageUrl && !visited.has(parsed.nextPageUrl) ? parsed.nextPageUrl : undefined;
  }

  return {
    index: ref.index,
    title: title || `第 ${ref.index + 1} 章`,
    sourceUrl: ref.url,
    paragraphs: mergedParagraphs,
    wordCount: countWords(mergedParagraphs),
    pagesFetched,
  };
}

function expandComicKnownChapterUrls(knownChapterUrls: Set<string>): Set<string> {
  const expanded = new Set<string>(knownChapterUrls);
  for (const u of knownChapterUrls) {
    try {
      const obj = new URL(u);
      if (obj.pathname.includes('/user/page_direct')) {
        const comicId = obj.searchParams.get('comic_id');
        const sectionSlot = obj.searchParams.get('section_slot') ?? '0';
        const chapterSlot = obj.searchParams.get('chapter_slot');
        if (comicId && chapterSlot !== null && /^\d+$/.test(sectionSlot) && /^\d+$/.test(chapterSlot)) {
          expanded.add(`${obj.origin}/comic/chapter/${comicId}/${sectionSlot}_${chapterSlot}.html`);
        }
      }
    } catch {
      // 忽略非法 URL
    }
  }
  return expanded;
}

async function fetchSingleComicChapter(
  ref: ChapterRef,
  rule: SiteRule,
  encoding: EncodingOption,
  referer: string,
  bookId: string,
  knownChapterUrls: Set<string>,
  signal?: AbortSignal,
  maxSubPages = 60
): Promise<{ chapter: ChapterContent; images: StoredComicImage[]; firstBlob?: Blob }> {
  const expandedKnownUrls = expandComicKnownChapterUrls(knownChapterUrls);
  const visited = new Set<string>();
  let currentUrl: string | undefined = ref.url;
  let title = ref.title;
  let pagesFetched = 0;
  let hitAppOnlyPlaceholder = false;
  const imageEntries: Array<{ url: string; pageReferer: string }> = [];
  const seenImgUrls = new Set<string>();

  while (currentUrl && !visited.has(currentUrl) && pagesFetched < maxSubPages) {
    if (signal?.aborted) throw new Error('抓取任务已取消');
    visited.add(currentUrl);
    const resp = await fetchHtml(currentUrl, { encoding, referer });
    if (resp.finalUrl !== currentUrl && visited.has(resp.finalUrl)) break;
    visited.add(resp.finalUrl);
    const parsed = parseComicChapterPage(resp.html, resp.finalUrl, rule, expandedKnownUrls);
    pagesFetched++;

    if (!title && parsed.title) title = parsed.title;
    if (parsed.appOnlyPlaceholder) hitAppOnlyPlaceholder = true;
    for (const imgUrl of parsed.imageUrls) {
      if (!seenImgUrls.has(imgUrl)) {
        seenImgUrls.add(imgUrl);
        imageEntries.push({ url: imgUrl, pageReferer: resp.finalUrl });
      }
    }
    currentUrl = parsed.nextPageUrl && !visited.has(parsed.nextPageUrl) ? parsed.nextPageUrl : undefined;
  }

  if (hitAppOnlyPlaceholder && imageEntries.length === 0) {
    throw new Error('该话被源站限制为仅限原站 APP 阅读（网页端仅返回二维码占位图），建议在聚合搜书切换其他漫画源');
  }

  // 并发 3 路下载本话图片（附带章节页 Referer 防盗链）
  const downloaded: Array<{ ref: ComicPageRef; stored: StoredComicImage } | null> = new Array(
    imageEntries.length
  ).fill(null);
  let cursor = 0;
  const dlWorker = async () => {
    while (true) {
      if (signal?.aborted) return;
      const i = cursor++;
      if (i >= imageEntries.length) return;
      const entry = imageEntries[i];
      const fetched = await fetchBinaryAsBlob(entry.url, entry.pageReferer, 1);
      if (!fetched) continue;
      const ext = mimeToExt(fetched.mime, entry.url);
      const key = `${bookId}:${String(ref.index).padStart(4, '0')}:${String(i).padStart(4, '0')}`;
      const name = `${String(i + 1).padStart(3, '0')}.${ext}`;
      downloaded[i] = {
        ref: { key, name, mime: fetched.mime, sourceUrl: entry.url },
        stored: { key, bookId, blob: fetched.blob, mime: fetched.mime, name },
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(3, Math.max(1, imageEntries.length)) }, () => dlWorker())
  );

  const valid = downloaded.filter((x): x is { ref: ComicPageRef; stored: StoredComicImage } => Boolean(x));
  return {
    chapter: {
      index: ref.index,
      title: title || `第 ${ref.index + 1} 话`,
      sourceUrl: ref.url,
      paragraphs: [],
      images: valid.map((x) => x.ref),
      wordCount: 0,
      pagesFetched,
    },
    images: valid.map((x) => x.stored),
    firstBlob: valid[0]?.stored.blob,
  };
}

export async function scrapeBook(
  catalog: CatalogResult,
  options: ScrapeOptions
): Promise<BookRecord> {
  const {
    ruleId,
    contentMode,
    encoding = 'auto',
    concurrency = 3,
    delayMs = 150,
    getConcurrency,
    getDelayMs,
    startIndex = 0,
    endIndex = catalog.chapters.length - 1,
    fetchCover = true,
    applyPurify = true,
    onLog,
    onProgress,
    signal,
    isPaused,
  } = options;

  const effectiveMode: ContentMode = contentMode || (catalog.kind === 'comic' ? 'comic' : 'auto');
  const { rule, kind } = buildEffectiveRule(catalog.url, ruleId || catalog.ruleId, effectiveMode);
  const isComic = kind === 'comic' || catalog.kind === 'comic';
  const safeStart = Math.max(0, startIndex);
  const safeEnd = Math.min(catalog.chapters.length - 1, endIndex);
  const targets = catalog.chapters.slice(safeStart, safeEnd + 1);

  if (targets.length === 0) {
    throw new Error('章节范围为空，请检查起止章节设置。');
  }

  const now = Date.now();
  const bookId = `${isComic ? 'comic' : 'book'}-${now}-${Math.random().toString(36).slice(2, 8)}`;

  let coverDataUrl: string | undefined;
  if (fetchCover && catalog.coverUrl) {
    onProgress?.({
      phase: 'cover',
      done: 0,
      total: targets.length,
      failed: 0,
      currentTitle: '正在下载封面图片...',
      speedCharsPerSec: 0,
    });
    const coverBlob = await fetchBinaryAsBlob(catalog.coverUrl, catalog.url, 1);
    if (coverBlob) {
      coverDataUrl = await makeThumbnailDataUrl(coverBlob.blob);
      onLog?.({ time: nowTime(), level: 'success', message: '已抓取并内嵌封面缩略图' });
    }
  }

  const knownChapterUrls = new Set(catalog.chapters.map((c) => c.url));
  const activeReplaceRules = !isComic && applyPurify ? loadReplaceRules() : [];
  const purifyCtx = { bookTitle: catalog.title, sourceUrl: catalog.url };
  const results: Array<ChapterContent | null> = new Array(targets.length).fill(null);
  let nextIdx = 0;
  let done = 0;
  let failed = 0;
  let totalChars = 0;
  let totalImages = 0;
  let fallbackCoverBlob: Blob | undefined;
  const startedAt = Date.now();

  const waitWhilePaused = async () => {
    while (isPaused?.()) {
      if (signal?.aborted) return;
      onProgress?.({
        phase: 'paused',
        done,
        total: targets.length,
        failed,
        currentTitle: '已暂停',
        speedCharsPerSec: 0,
      });
      await new Promise((r) => setTimeout(r, 250));
    }
  };

  const maxWorkers = isComic ? 4 : 12;
  const resolveDesiredWorkers = () => {
    const raw = getConcurrency ? getConcurrency() : concurrency;
    const num = Number.isFinite(raw) ? Math.round(raw) : concurrency;
    return Math.max(1, Math.min(maxWorkers, num, targets.length));
  };
  const resolveDelayMs = () => {
    const raw = getDelayMs ? getDelayMs() : delayMs;
    const num = Number.isFinite(raw) ? Math.round(raw) : delayMs;
    return Math.max(0, Math.min(5000, num));
  };

  const sleepDynamic = async () => {
    const startedWait = Date.now();
    while (!signal?.aborted && !isPaused?.()) {
      const targetMs = resolveDelayMs();
      const elapsed = Date.now() - startedWait;
      const remain = targetMs - elapsed;
      if (remain <= 0) return;
      await new Promise((r) => setTimeout(r, Math.min(100, remain)));
    }
  };

  let activeWorkers = 0;
  let allDoneResolve: (() => void) | null = null;
  const allDonePromise = new Promise<void>((resolve) => {
    allDoneResolve = resolve;
  });

  const checkFinish = () => {
    if (activeWorkers === 0 && (signal?.aborted || nextIdx >= targets.length)) {
      allDoneResolve?.();
    }
  };

  const ensureWorkers = () => {
    if (signal?.aborted || nextIdx >= targets.length) {
      checkFinish();
      return;
    }
    const desired = resolveDesiredWorkers();
    while (activeWorkers < desired && nextIdx < targets.length && !signal?.aborted) {
      spawnWorker();
    }
  };

  const spawnWorker = () => {
    activeWorkers++;
    void (async () => {
      try {
        while (true) {
          if (signal?.aborted) return;
          if (activeWorkers > resolveDesiredWorkers()) return;
          await waitWhilePaused();
          if (signal?.aborted) return;
          if (activeWorkers > resolveDesiredWorkers()) return;

          const idx = nextIdx++;
          if (idx >= targets.length) return;
          const ref = targets[idx];

          try {
            if (isComic) {
              const comicRes = await fetchSingleComicChapter(
                { ...ref, index: idx },
                rule,
                encoding === 'auto' ? (catalog.detectedEncoding as EncodingOption) || 'auto' : encoding,
                catalog.url,
                bookId,
                knownChapterUrls,
                signal,
                60
              );
              if (!comicRes.chapter.images || comicRes.chapter.images.length === 0) {
                throw new Error('未提取到漫画图片');
              }
              await putComicImagesBulk(comicRes.images);
              if (!coverDataUrl && !fallbackCoverBlob && comicRes.firstBlob) {
                fallbackCoverBlob = comicRes.firstBlob;
              }
              results[idx] = comicRes.chapter;
              totalImages += comicRes.chapter.images.length;
              done++;
              const pageTip =
                comicRes.chapter.pagesFetched && comicRes.chapter.pagesFetched > 1
                  ? `（拼接 ${comicRes.chapter.pagesFetched} 页）`
                  : '';
              onLog?.({
                time: nowTime(),
                level: 'info',
                message: `[${done}/${targets.length}] ${comicRes.chapter.title}${pageTip} · ${comicRes.chapter.images.length} 图`,
              });
            } else {
              const rawChapter = await fetchSingleChapterWithPagination(
                { ...ref, index: idx },
                rule,
                encoding === 'auto' ? (catalog.detectedEncoding as EncodingOption) || 'auto' : encoding,
                catalog.url,
                knownChapterUrls,
                30
              );
              if (rawChapter.paragraphs.length === 0) {
                throw new Error('未提取到正文内容');
              }
              let chapter = rawChapter;
              let purifiedRemoved = 0;
              if (applyPurify && activeReplaceRules.length > 0) {
                const pRes = purifyChapter(rawChapter, purifyCtx, activeReplaceRules, { skipBlindSwap: true });
                chapter = pRes.chapter;
                purifiedRemoved = pRes.removedChars;
              }
              results[idx] = chapter;
              totalChars += chapter.wordCount;
              done++;
              const pageTip = chapter.pagesFetched && chapter.pagesFetched > 1 ? `（拼接 ${chapter.pagesFetched} 页）` : '';
              const purifyTip = purifiedRemoved > 0 ? ` · 净化 ${purifiedRemoved} 字` : '';
              onLog?.({
                time: nowTime(),
                level: 'info',
                message: `[${done}/${targets.length}] ${chapter.title}${pageTip} · ${chapter.wordCount} 字${purifyTip}`,
              });
            }
          } catch (err) {
            failed++;
            done++;
            const msg = err instanceof Error ? err.message : String(err);
            onLog?.({
              time: nowTime(),
              level: 'error',
              message: `抓取失败《${ref.title}》: ${msg}`,
            });
            results[idx] = {
              index: idx,
              title: ref.title,
              sourceUrl: ref.url,
              paragraphs: isComic ? [] : [`[本章抓取失败: ${msg}]`, `原文链接: ${ref.url}`],
              ...(isComic ? { images: [] } : {}),
              wordCount: 0,
              pagesFetched: 1,
            };
          }

          const elapsedSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
          onProgress?.({
            phase: 'chapters',
            done,
            total: targets.length,
            failed,
            currentTitle: ref.title,
            speedCharsPerSec: Math.round((isComic ? totalImages : totalChars) / elapsedSec),
          });

          if (resolveDelayMs() > 0 && nextIdx < targets.length && !signal?.aborted) {
            await sleepDynamic();
          }
          ensureWorkers();
        }
      } finally {
        activeWorkers--;
        ensureWorkers();
        checkFinish();
      }
    })();
  };

  // 每 250ms 巡检一次动态并发数，保证用户调高线程数时能立刻生效
  const scaleTimer = setInterval(ensureWorkers, 250);
  try {
    ensureWorkers();
    await allDonePromise;
  } finally {
    clearInterval(scaleTimer);
  }

  if (signal?.aborted) {
    onProgress?.({
      phase: 'cancelled',
      done,
      total: targets.length,
      failed,
      currentTitle: '已取消抓取',
      speedCharsPerSec: 0,
    });
    throw new Error('抓取任务已取消');
  }

  if (isComic && totalImages === 0) {
    throw new Error('未能抓取到有效漫画图片（可能该漫画被源站限制仅限原站 APP 查看，建议切换其他漫画源）');
  }

  if (!coverDataUrl && fallbackCoverBlob) {
    coverDataUrl = await makeThumbnailDataUrl(fallbackCoverBlob);
  }

  const chapters = results.filter((c): c is ChapterContent => Boolean(c));
  const totalWords = isComic ? 0 : chapters.reduce((acc, ch) => acc + ch.wordCount, 0);

  const book: BookRecord = {
    id: bookId,
    title: catalog.title,
    author: catalog.author,
    description: catalog.description,
    kind: isComic ? 'comic' : 'novel',
    sourceUrl: catalog.url,
    coverDataUrl,
    origin: isComic ? 'scraped-comic' : 'scraped',
    chapters,
    totalWords,
    ...(isComic ? { totalImages, importSummary: `在线漫画 · ${chapters.length} 话 ${totalImages} 页` } : {}),
    createdAt: now,
    updatedAt: now,
    bookmarks: [],
  };

  onLog?.({
    time: nowTime(),
    level: failed === 0 ? 'success' : 'warn',
    message: isComic
      ? `抓取完成：共 ${chapters.length} 话，${totalImages} 页图片，失败 ${failed} 话`
      : `抓取完成：共 ${chapters.length} 章，${totalWords.toLocaleString()} 字，失败 ${failed} 章`,
  });

  return book;
}
