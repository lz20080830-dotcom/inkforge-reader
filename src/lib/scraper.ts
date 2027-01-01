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
import {
  countBookFailedChapters,
  isFailedChapter,
  putComicImagesBulk,
  type StoredComicImage,
} from './storage';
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
  existingBookId?: string;
  /** 追更增量抓取时传入已有章节数，防止漫画图片 IndexedDB key 与旧章节碰撞覆盖 */
  chapterIndexOffset?: number;
  resumeChapters?: Map<number, ChapterContent>;
  onCheckpoint?: (completed: Array<{ offset: number; chapter: ChapterContent }>) => void;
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
  maxSubPages = 30,
  signal?: AbortSignal
): Promise<ChapterContent> {
  const visited = new Set<string>();
  let currentUrl: string | undefined = ref.url;
  let mergedParagraphs: string[] = [];
  let title = ref.title;
  let pagesFetched = 0;

  while (currentUrl && !visited.has(currentUrl) && pagesFetched < maxSubPages) {
    if (signal?.aborted) throw new Error('抓取任务已取消');
    visited.add(currentUrl);
    const resp = await fetchHtml(currentUrl, { encoding, referer, signal });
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
    const resp = await fetchHtml(currentUrl, { encoding, referer, signal });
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
    existingBookId,
    chapterIndexOffset = 0,
    resumeChapters,
    onCheckpoint,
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
  const bookId =
    existingBookId || `${isComic ? 'comic' : 'book'}-${now}-${Math.random().toString(36).slice(2, 8)}`;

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
  let newlyDoneSinceCheckpoint = 0;
  let fallbackCoverBlob: Blob | undefined;
  const startedAt = Date.now();

  // 断点续传：跳过缓存中已成功抓取的章节
  if (resumeChapters && resumeChapters.size > 0) {
    let resumedCount = 0;
    for (const [offset, cachedCh] of resumeChapters.entries()) {
      if (offset >= 0 && offset < targets.length && !isFailedChapter(cachedCh, isComic)) {
        results[offset] = { ...cachedCh, index: chapterIndexOffset + offset };
        done++;
        resumedCount++;
        if (isComic) totalImages += cachedCh.images?.length || 0;
        else totalChars += cachedCh.wordCount;
      }
    }
    if (resumedCount > 0) {
      onLog?.({
        time: nowTime(),
        level: 'success',
        message: `断点续传已复用 ${resumedCount} 章已缓存进度，继续抓取剩余 ${targets.length - resumedCount} 章`,
      });
    }
  }

  const emitCheckpoint = () => {
    if (!onCheckpoint) return;
    const completed: Array<{ offset: number; chapter: ChapterContent }> = [];
    for (let i = 0; i < results.length; i++) {
      const ch = results[i];
      if (ch && !isFailedChapter(ch, isComic)) {
        completed.push({ offset: i, chapter: ch });
      }
    }
    if (completed.length > 0) {
      onCheckpoint(completed);
    }
  };

  const waitWhilePaused = async () => {
    let flushedOnPause = false;
    while (isPaused?.()) {
      if (signal?.aborted) return;
      if (!flushedOnPause) {
        flushedOnPause = true;
        emitCheckpoint();
      }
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
          if (results[idx] && !isFailedChapter(results[idx]!, isComic)) {
            continue;
          }
          const ref = targets[idx];

          try {
            const logicalIndex = chapterIndexOffset + idx;
            if (isComic) {
              const comicRes = await fetchSingleComicChapter(
                { ...ref, index: logicalIndex },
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
                { ...ref, index: logicalIndex },
                rule,
                encoding === 'auto' ? (catalog.detectedEncoding as EncodingOption) || 'auto' : encoding,
                catalog.url,
                knownChapterUrls,
                30,
                signal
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
            if (signal?.aborted) return;
            failed++;
            done++;
            const msg = err instanceof Error ? err.message : String(err);
            onLog?.({
              time: nowTime(),
              level: 'error',
              message: `抓取失败《${ref.title}》: ${msg}`,
            });
            results[idx] = {
              index: chapterIndexOffset + idx,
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

          newlyDoneSinceCheckpoint++;
          if (newlyDoneSinceCheckpoint >= 8) {
            newlyDoneSinceCheckpoint = 0;
            emitCheckpoint();
          }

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
    emitCheckpoint();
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
    ruleId: rule.id,
    coverDataUrl,
    origin: isComic ? 'scraped-comic' : 'scraped',
    chapters,
    chapterCount: chapters.length,
    failedChapterCount: countBookFailedChapters({ kind: isComic ? 'comic' : 'novel', chapters }),
    latestChapterTitle: chapters[chapters.length - 1]?.title,
    payloadHydrated: true,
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

export function findFailedChapterIndices(book: BookRecord): number[] {
  const isComic = book.kind === 'comic';
  const indices: number[] = [];
  for (let i = 0; i < book.chapters.length; i++) {
    if (isFailedChapter(book.chapters[i], isComic)) {
      indices.push(i);
    }
  }
  return indices;
}

/**
 * 失败章节一键补抓（支持全书失败章或指定单章重试，原地保留书籍 ID、进度、书签与批注）
 */
export async function retryFailedChapters(
  book: BookRecord,
  options: {
    indices?: number[];
    applyPurify?: boolean;
    onProgress?: (done: number, total: number, currentTitle: string) => void;
    signal?: AbortSignal;
  } = {}
): Promise<{ book: BookRecord; fixedCount: number; remainingFailed: number }> {
  const targetIndices =
    options.indices && options.indices.length > 0
      ? options.indices.filter((i) => i >= 0 && i < book.chapters.length)
      : findFailedChapterIndices(book);

  if (targetIndices.length === 0) {
    return { book, fixedCount: 0, remainingFailed: 0 };
  }

  const isComic = book.kind === 'comic';
  const baseSourceUrl = book.sourceUrl || book.chapters[targetIndices[0]]?.sourceUrl || '';
  if (!baseSourceUrl) {
    throw new Error('该书缺少来源网址，无法补抓失败章节');
  }

  const { rule } = buildEffectiveRule(baseSourceUrl, book.ruleId, isComic ? 'comic' : 'novel');
  const knownUrls = new Set(
    book.chapters.map((c) => c.sourceUrl).filter((u): u is string => Boolean(u))
  );
  const activeReplaceRules = !isComic && options.applyPurify !== false ? loadReplaceRules() : [];
  const purifyCtx = { bookTitle: book.title, sourceUrl: book.sourceUrl };

  const updatedChapters = [...book.chapters];
  let fixedCount = 0;
  let completed = 0;

  for (const idx of targetIndices) {
    if (options.signal?.aborted) break;
    const ch = updatedChapters[idx];
    const url = ch?.sourceUrl;
    completed++;
    options.onProgress?.(completed, targetIndices.length, ch?.title || `第 ${idx + 1} 章`);
    if (!url) continue;

    try {
      if (isComic) {
        const comicRes = await fetchSingleComicChapter(
          { title: ch.title, url, index: idx },
          rule,
          rule.encoding || 'auto',
          baseSourceUrl,
          book.id,
          knownUrls,
          options.signal,
          60
        );
        if (comicRes.chapter.images && comicRes.chapter.images.length > 0) {
          await putComicImagesBulk(comicRes.images);
          updatedChapters[idx] = { ...comicRes.chapter, index: idx };
          fixedCount++;
        }
      } else {
        const rawChapter = await fetchSingleChapterWithPagination(
          { title: ch.title, url, index: idx },
          rule,
          rule.encoding || 'auto',
          baseSourceUrl,
          knownUrls,
          30,
          options.signal
        );
        if (rawChapter.paragraphs.length > 0) {
          let nextCh = rawChapter;
          if (activeReplaceRules.length > 0) {
            nextCh = purifyChapter(rawChapter, purifyCtx, activeReplaceRules, { skipBlindSwap: true }).chapter;
          }
          updatedChapters[idx] = { ...nextCh, index: idx };
          fixedCount++;
        }
      }
    } catch {
      // 保留原失败占位，继续补抓其余章节
    }
  }

  const totalWords = isComic ? 0 : updatedChapters.reduce((acc, c) => acc + c.wordCount, 0);
  const totalImages = isComic
    ? updatedChapters.reduce((acc, c) => acc + (c.images?.length || 0), 0)
    : book.totalImages;
  const remainingFailed = countBookFailedChapters({ kind: book.kind, chapters: updatedChapters });

  const updatedBook: BookRecord = {
    ...book,
    chapters: updatedChapters,
    chapterCount: updatedChapters.length,
    failedChapterCount: remainingFailed,
    latestChapterTitle: updatedChapters[updatedChapters.length - 1]?.title || book.latestChapterTitle,
    totalWords,
    totalImages,
    epubBlob: fixedCount > 0 ? undefined : book.epubBlob,
    updatedAt: fixedCount > 0 ? Date.now() : book.updatedAt,
    payloadHydrated: true,
  };

  return { book: updatedBook, fixedCount, remainingFailed };
}

function normalizeUrlKey(raw?: string): string {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    u.hash = '';
    return u.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return raw.trim().replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * 追更增量更新：重新解析目录，比对已有章节，仅抓取新增章节并原地合并到同一本书
 */
export async function checkAndUpdateBook(
  book: BookRecord,
  options: {
    autoSortByNumber?: boolean;
    applyPurify?: boolean;
    concurrency?: number;
    delayMs?: number;
    onProgress?: (msg: string, done?: number, total?: number) => void;
    signal?: AbortSignal;
  } = {}
): Promise<{ book: BookRecord; addedCount: number; latestTitle?: string }> {
  if (!book.sourceUrl) {
    throw new Error('本地导入书籍没有源站目录地址，无法在线追更');
  }
  const isComic = book.kind === 'comic';
  options.onProgress?.('正在拉取最新目录...');

  const catalog = await fetchFullCatalog(book.sourceUrl, {
    ruleId: book.ruleId,
    contentMode: isComic ? 'comic' : 'novel',
    autoSortByNumber: options.autoSortByNumber ?? true,
  });

  if (options.signal?.aborted) {
    throw new Error('追更已取消');
  }

  const existingUrlSet = new Set(
    book.chapters.map((c) => normalizeUrlKey(c.sourceUrl)).filter(Boolean)
  );
  const existingTitleSet = new Set(
    book.chapters.map((c) => c.title.replace(/\s+/g, '').toLowerCase())
  );

  let newRefs: ChapterRef[] = [];
  if (existingUrlSet.size > 0) {
    // 找出最后一个已存在章节在最新目录中的位置，优先抓取其后的新增章节
    let lastKnownPos = -1;
    for (let i = 0; i < catalog.chapters.length; i++) {
      if (existingUrlSet.has(normalizeUrlKey(catalog.chapters[i].url))) {
        lastKnownPos = i;
      }
    }
    if (lastKnownPos >= 0) {
      newRefs = catalog.chapters
        .slice(lastKnownPos + 1)
        .filter((ref) => !existingUrlSet.has(normalizeUrlKey(ref.url)));
    } else {
      newRefs = catalog.chapters.filter(
        (ref) =>
          !existingUrlSet.has(normalizeUrlKey(ref.url)) &&
          !existingTitleSet.has(ref.title.replace(/\s+/g, '').toLowerCase())
      );
    }
  } else if (catalog.chapters.length > book.chapters.length) {
    newRefs = catalog.chapters.slice(book.chapters.length);
  }

  const now = Date.now();
  if (newRefs.length === 0) {
    return {
      book: {
        ...book,
        ruleId: book.ruleId || catalog.ruleId,
        lastCheckedAt: now,
        latestChapterTitle: book.chapters[book.chapters.length - 1]?.title || book.latestChapterTitle,
      },
      addedCount: 0,
      latestTitle: book.chapters[book.chapters.length - 1]?.title,
    };
  }

  options.onProgress?.(`发现 ${newRefs.length} 个新章节，正在增量抓取...`, 0, newRefs.length);
  const deltaCatalog: CatalogResult = {
    ...catalog,
    chapters: newRefs.map((r, i) => ({ ...r, index: i })),
  };

  const scrapedDelta = await scrapeBook(deltaCatalog, {
    url: catalog.url,
    ruleId: book.ruleId || catalog.ruleId,
    contentMode: isComic ? 'comic' : 'novel',
    concurrency: options.concurrency ?? 3,
    delayMs: options.delayMs ?? 150,
    fetchCover: false,
    applyPurify: options.applyPurify ?? true,
    existingBookId: book.id,
    chapterIndexOffset: book.chapters.length,
    signal: options.signal,
    onProgress: (p) => {
      options.onProgress?.(`追更抓取：${p.currentTitle}`, p.done, p.total);
    },
  });

  const baseIdx = book.chapters.length;
  const appended = scrapedDelta.chapters.map((ch, i) => ({
    ...ch,
    index: baseIdx + i,
  }));
  const mergedChapters = [...book.chapters, ...appended];
  const totalWords = isComic ? 0 : mergedChapters.reduce((acc, c) => acc + c.wordCount, 0);
  const totalImages = isComic
    ? mergedChapters.reduce((acc, c) => acc + (c.images?.length || 0), 0)
    : book.totalImages;
  const latestTitle = mergedChapters[mergedChapters.length - 1]?.title;

  const updatedBook: BookRecord = {
    ...book,
    ruleId: book.ruleId || catalog.ruleId,
    chapters: mergedChapters,
    chapterCount: mergedChapters.length,
    failedChapterCount: countBookFailedChapters({ kind: book.kind, chapters: mergedChapters }),
    latestChapterTitle: latestTitle,
    newChapterBadge: (book.newChapterBadge || 0) + appended.length,
    lastCheckedAt: now,
    totalWords,
    totalImages,
    epubBlob: undefined,
    updatedAt: now,
    payloadHydrated: true,
    ...(isComic ? { importSummary: `在线漫画 · ${mergedChapters.length} 话 ${totalImages || 0} 页` } : {}),
  };

  return {
    book: updatedBook,
    addedCount: appended.length,
    latestTitle,
  };
}
