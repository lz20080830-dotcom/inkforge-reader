import JSZip from 'jszip';
import { putComicImagesBulk, type StoredComicImage } from './storage';
import type { BookRecord, ChapterContent, ComicPageRef, TxtSplitPreset } from '../types';

export const SUPPORTED_BOOK_EXT_RE = /\.(txt|epub|mobi|azw3|kf8|fb2|md|html|htm|cbz|zip)$/i;
const INNER_ARCHIVE_BOOK_EXT_RE = /\.(txt|epub|mobi|azw3|kf8|fb2|md|html|htm)$/i;
const FOLIATE_BINARY_EXT_RE = /\.(mobi|azw3|kf8|fb2)$/i;

export function isSupportedBookFileName(name: string): boolean {
  return SUPPORTED_BOOK_EXT_RE.test(name.trim());
}

export function detectBookFormatLabel(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith('.epub')) return 'EPUB';
  if (lower.endsWith('.mobi')) return 'MOBI';
  if (lower.endsWith('.azw3')) return 'AZW3';
  if (lower.endsWith('.kf8')) return 'KF8';
  if (lower.endsWith('.fb2')) return 'FB2';
  if (lower.endsWith('.cbz')) return 'CBZ';
  if (lower.endsWith('.zip')) return 'ZIP';
  if (lower.endsWith('.md')) return 'MD';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'HTML';
  if (lower.endsWith('.txt')) return 'TXT';
  return '文件';
}

const naturalCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const COMIC_IMG_EXT_RE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;

function mimeFromImageName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

export async function makeThumbnailDataUrl(blob: Blob, maxW = 360, maxH = 504): Promise<string> {
  try {
    if (typeof document === 'undefined') {
      return await readBlobAsDataUrl(blob);
    }
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片解码失败'));
        el.src = url;
      });
      const natW = img.naturalWidth || maxW;
      const natH = img.naturalHeight || maxH;
      const scale = Math.min(1, maxW / natW, maxH / natH);
      const w = Math.max(1, Math.round(natW * scale));
      const h = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return await readBlobAsDataUrl(blob);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    try {
      return await readBlobAsDataUrl(blob);
    } catch {
      return '';
    }
  }
}

export async function importComicArchive(file: File): Promise<BookRecord> {
  const buf = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);

  const imageEntries: Array<{ path: string; entry: JSZip.JSZipObject }> = [];
  let comicInfoEntry: JSZip.JSZipObject | undefined;

  zip.forEach((relPath, entry) => {
    if (entry.dir) return;
    const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const lower = norm.toLowerCase();
    if (lower.includes('__macosx/') || norm.split('/').some((seg) => seg.startsWith('.'))) {
      return;
    }
    if (lower.endsWith('comicinfo.xml') && !comicInfoEntry) {
      comicInfoEntry = entry;
      return;
    }
    if (COMIC_IMG_EXT_RE.test(lower)) {
      imageEntries.push({ path: norm, entry });
    }
  });

  if (imageEntries.length === 0) {
    throw new Error('该压缩包内未找到漫画图片（若要导入书源请前往「书源规则」页）');
  }

  let title = stripExt(file.name);
  let author = '本地导入';
  let description = '';
  if (comicInfoEntry) {
    try {
      const xml = await comicInfoEntry.async('string');
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const pickTag = (tag: string) =>
        doc.getElementsByTagName(tag)[0]?.textContent?.trim() || '';
      const xmlTitle = pickTag('Title') || pickTag('Series');
      const xmlWriter = pickTag('Writer') || pickTag('Penciller');
      const xmlSummary = pickTag('Summary');
      if (xmlTitle) title = xmlTitle;
      if (xmlWriter) author = xmlWriter;
      if (xmlSummary) description = xmlSummary;
    } catch {
      // 忽略损坏的 ComicInfo.xml
    }
  }

  // 若全部图片共享同一顶层目录，则剥离该公共前缀
  let splitPaths = imageEntries.map((item) => ({
    ...item,
    segs: item.path.split('/').filter(Boolean),
  }));
  while (
    splitPaths.length > 0 &&
    splitPaths.every((p) => p.segs.length > 1 && p.segs[0] === splitPaths[0].segs[0])
  ) {
    splitPaths = splitPaths.map((p) => ({ ...p, segs: p.segs.slice(1) }));
  }

  // 按子目录分组分话
  const groups = new Map<string, Array<{ fileName: string; entry: JSZip.JSZipObject }>>();
  for (const item of splitPaths) {
    const dir = item.segs.length > 1 ? item.segs.slice(0, -1).join(' / ') : '';
    const fileName = item.segs[item.segs.length - 1];
    const bucket = groups.get(dir);
    if (bucket) bucket.push({ fileName, entry: item.entry });
    else groups.set(dir, [{ fileName, entry: item.entry }]);
  }

  const sortedDirs = Array.from(groups.keys()).sort((a, b) => naturalCollator.compare(a, b));
  const now = Date.now();
  const bookId = `comic-${now}-${Math.random().toString(36).slice(2, 8)}`;

  const chapters: ChapterContent[] = [];
  const storedBatch: StoredComicImage[] = [];
  let totalImages = 0;
  let firstBlob: Blob | undefined;

  for (let chIdx = 0; chIdx < sortedDirs.length; chIdx++) {
    const dir = sortedDirs[chIdx];
    const items = (groups.get(dir) || []).sort((a, b) =>
      naturalCollator.compare(a.fileName, b.fileName)
    );
    const refs: ComicPageRef[] = [];
    for (let imgIdx = 0; imgIdx < items.length; imgIdx++) {
      const { fileName, entry } = items[imgIdx];
      const mime = mimeFromImageName(fileName);
      const u8 = await entry.async('uint8array');
      const blob = new Blob([u8 as BlobPart], { type: mime });
      if (!firstBlob) firstBlob = blob;
      const key = `${bookId}:${String(chIdx).padStart(4, '0')}:${String(imgIdx).padStart(4, '0')}`;
      storedBatch.push({ key, bookId, blob, mime, name: fileName });
      refs.push({ key, name: fileName, mime });
      totalImages++;
    }
    chapters.push({
      index: chIdx,
      title: dir || (sortedDirs.length === 1 ? title : `第 ${chIdx + 1} 话`),
      paragraphs: [],
      images: refs,
      wordCount: 0,
    });
  }

  await putComicImagesBulk(storedBatch);
  const coverDataUrl = firstBlob ? await makeThumbnailDataUrl(firstBlob) : undefined;
  const summary = `CBZ · ${chapters.length} 话 ${totalImages} 页`;

  return {
    id: bookId,
    title,
    author,
    description: description || `导入自 ${file.name}（${summary}）`,
    kind: 'comic',
    coverDataUrl,
    origin: 'imported-cbz',
    chapters,
    totalWords: 0,
    totalImages,
    createdAt: now,
    updatedAt: now,
    bookmarks: [],
    annotations: [],
    importSummary: summary,
  };
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim() || '导入书籍';
}

function countChars(paragraphs: string[]): number {
  return paragraphs.reduce((sum, p) => sum + p.replace(/\s+/g, '').length, 0);
}

export function decodeTextBuffer(buf: ArrayBuffer): { text: string; encoding: string } {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16LE' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16BE' };
  }

  try {
    const strictUtf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: strictUtf8, encoding: 'UTF-8' };
  } catch {
    try {
      const gb = new TextDecoder('gb18030').decode(bytes);
      return { text: gb, encoding: 'GB18030' };
    } catch {
      return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'UTF-8' };
    }
  }
}

const VOLUME_RE =
  /^\s*(?:【\s*)?(?:第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[卷部篇](?:[：:\s—\-][^。！？!?；;]{0,30})?|卷\s*[0-9零〇一二两三四五六七八九十百千万]+(?:[：:\s—\-][^。！？!?；;]{0,30})?|Volume\s+\d+(?:[：:\s—\-].{0,30})?)(?:\s*】)?\s*$/i;

const CHAPTER_PRIMARY_RE =
  /^\s*(?:正文\s*)?(?:第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节集话幕篇卷][^\n。！？!?]{0,42}|[◎☪]\s*[^\n。！？!?]{1,36}|(?:楔子|序章|序言|前言|引子|卷首语|作品相关|扉页|尾声|终章|番外|后记|大结局|完本感言)(?:[：:\s—\-][^\n。！？!?]{0,32})?|Chapter\s+\d+[^\n]{0,40}|##\s+.+|#\s+.+)\s*$/i;

const CHAPTER_STRICT_RE =
  /^\s*(?:正文\s*)?(?:第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节][^\n。！？!?]{0,42}|Chapter\s+\d+[^\n]{0,40})\s*$/i;

const CHAPTER_JINJIANG_RE =
  /^\s*(?:[◎☪]\s*[^\n。！？!?]{1,36}|(?:楔子|序章|序言|前言|引子|卷首语|扉页|尾声|终章|番外|后记|大结局|完本感言)(?:[：:\s—\-][^\n。！？!?]{0,32})?|第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[幕话章回节][^\n。！？!?]{0,42})\s*$/i;

const CHAPTER_NUMERIC_RE = /^\s*(\d{1,4})\s*[.、:：\-—]\s*([^\n。！？!?；;]{1,36})\s*$/;
const CHAPTER_NUMERIC_LOOSE_RE = /^\s*(\d{1,4})\s+([^\n。！？!?；;]{1,36})\s*$/;

const TXT_WATERMARK_RE =
  /^\s*(?:请记住本书首发域名|手机版阅读网址|天才一秒记住|本书由.{0,12}整理|最新章节请访问|无弹窗小说网)/i;

function isLikelyHeadingLine(line: string, re: RegExp): boolean {
  if (line.length > 52) return false;
  // 排除典型对话或完整句子末尾
  if (/^["“'「『]/.test(line)) return false;
  if (/[。；;”"’'」』]$/.test(line) && !/^第.+[章回节集话幕]/.test(line)) return false;
  return re.test(line);
}

export interface ParsedTxtResult {
  chapters: ChapterContent[];
  author: string;
  description: string;
  volumeCount: number;
  usedFallbackSplit: boolean;
}

export function parseTxtWithVolumes(raw: string, preset: TxtSplitPreset = 'auto'): ParsedTxtResult {
  const normalizedLines = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\u3000+/g, ' ')
    .split('\n');

  // 1. 提取前 25 行中的作者与简介元数据
  let author = '本地导入';
  let description = '';
  const metaSkipIndices = new Set<number>();
  const scanLimit = Math.min(25, normalizedLines.length);
  for (let i = 0; i < scanLimit; i++) {
    const t = normalizedLines[i].trim();
    if (!t) continue;
    const authorMatch = t.match(/^(?:作\s*者|著|author)\s*[:：]\s*(.{1,24})$/i);
    if (authorMatch && author === '本地导入') {
      author = authorMatch[1].trim();
      metaSkipIndices.add(i);
      continue;
    }
    const introMatch = t.match(/^(?:简\s*介|内容简介|作品简介|intro)\s*[:：]\s*(.+)$/i);
    if (introMatch && !description) {
      description = introMatch[1].trim();
      metaSkipIndices.add(i);
    }
  }

  // 固定字数切节预设：强制均匀拆分，适合无标准章标的长文档
  if (preset === 'fixed-size') {
    const allParas: string[] = [];
    for (let i = 0; i < normalizedLines.length; i++) {
      if (metaSkipIndices.has(i)) continue;
      const t = normalizedLines[i].trim();
      if (t && !TXT_WATERMARK_RE.test(t)) allParas.push(t);
    }
    const chunked: ChapterContent[] = [];
    let bucket: string[] = [];
    let bucketLen = 0;
    const TARGET_CHARS = 4000;
    for (const p of allParas) {
      bucket.push(p);
      bucketLen += p.length;
      if (bucketLen >= TARGET_CHARS) {
        chunked.push({
          index: chunked.length,
          title: `第 ${chunked.length + 1} 节`,
          paragraphs: bucket,
          wordCount: countChars(bucket),
        });
        bucket = [];
        bucketLen = 0;
      }
    }
    if (bucket.length > 0) {
      chunked.push({
        index: chunked.length,
        title: `第 ${chunked.length + 1} 节`,
        paragraphs: bucket,
        wordCount: countChars(bucket),
      });
    }
    return {
      chapters: chunked.length > 0 ? chunked : [{ index: 0, title: '全文', paragraphs: [], wordCount: 0 }],
      author,
      description,
      volumeCount: 0,
      usedFallbackSplit: true,
    };
  }

  const activePrimaryRe =
    preset === 'chapter'
      ? CHAPTER_STRICT_RE
      : preset === 'jinjiang'
        ? CHAPTER_JINJIANG_RE
        : CHAPTER_PRIMARY_RE;

  // 2. 判定是否启用行首纯数字章标
  let primaryHits = 0;
  let numericHits = 0;
  for (const rawLine of normalizedLines) {
    const t = rawLine.trim();
    if (!t) continue;
    if (isLikelyHeadingLine(t, activePrimaryRe)) primaryHits++;
    else if (isLikelyHeadingLine(t, CHAPTER_NUMERIC_RE) || isLikelyHeadingLine(t, CHAPTER_NUMERIC_LOOSE_RE)) {
      numericHits++;
    }
  }
  const allowNumeric = preset === 'numeric' || (preset === 'auto' && primaryHits < 3 && numericHits >= 3);

  const chapters: ChapterContent[] = [];
  const volumeSet = new Set<string>();
  let currentVolume: string | undefined;
  let currentTitle = '序言';
  let currentParas: string[] = [];
  let hasSeenChapter = false;

  const flush = () => {
    const cleaned = currentParas
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !TXT_WATERMARK_RE.test(p));
    if (cleaned.length > 0) {
      chapters.push({
        index: chapters.length,
        title: currentTitle,
        volume: currentVolume,
        paragraphs: cleaned,
        wordCount: countChars(cleaned),
      });
    }
    currentParas = [];
  };

  for (let i = 0; i < normalizedLines.length; i++) {
    if (metaSkipIndices.has(i)) continue;
    const t = normalizedLines[i].trim();
    if (!t) continue;

    // 卷标判定（如「第一卷 初出茅庐」「卷一 启程」「Volume 1」）
    if (t.length <= 42 && VOLUME_RE.test(t) && !/第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节集话]/.test(t)) {
      flush();
      const cleanedVol = t.replace(/^【\s*|\s*】$/g, '').trim();
      currentVolume = cleanedVol;
      volumeSet.add(cleanedVol);
      continue;
    }

    const isChapter =
      (preset === 'numeric'
        ? isLikelyHeadingLine(t, CHAPTER_NUMERIC_RE) || isLikelyHeadingLine(t, CHAPTER_NUMERIC_LOOSE_RE)
        : isLikelyHeadingLine(t, activePrimaryRe)) ||
      (allowNumeric && (isLikelyHeadingLine(t, CHAPTER_NUMERIC_RE) || isLikelyHeadingLine(t, CHAPTER_NUMERIC_LOOSE_RE)));

    if (isChapter) {
      flush();
      currentTitle = t.replace(/^(?:#+\s*|[◎☪]\s*)/, '').trim();
      hasSeenChapter = true;
      continue;
    }

    // 丢弃正文前的纯水印广告行，其余加入当前章节段落
    if (!TXT_WATERMARK_RE.test(t)) {
      currentParas.push(t);
    }
  }
  flush();

  // 3. 若未识别到章节标题且全文超过 6,000 字，按段落边界约每 4,000 字智能切节，避免单章渲染卡顿
  let usedFallbackSplit = false;
  if (!hasSeenChapter && chapters.length <= 1) {
    const allParas = chapters[0]?.paragraphs || [];
    const totalChars = countChars(allParas);
    if (totalChars > 6000) {
      usedFallbackSplit = true;
      const chunked: ChapterContent[] = [];
      let bucket: string[] = [];
      let bucketLen = 0;
      const TARGET_CHARS = 4000;
      for (const p of allParas) {
        bucket.push(p);
        bucketLen += p.length;
        if (bucketLen >= TARGET_CHARS) {
          chunked.push({
            index: chunked.length,
            title: `第 ${chunked.length + 1} 节`,
            volume: currentVolume,
            paragraphs: bucket,
            wordCount: countChars(bucket),
          });
          bucket = [];
          bucketLen = 0;
        }
      }
      if (bucket.length > 0) {
        chunked.push({
          index: chunked.length,
          title: `第 ${chunked.length + 1} 节`,
          volume: currentVolume,
          paragraphs: bucket,
          wordCount: countChars(bucket),
        });
      }
      return {
        chapters: chunked,
        author,
        description,
        volumeCount: volumeSet.size,
        usedFallbackSplit,
      };
    }
  }

  if (chapters.length === 0) {
    const fallbackParas = normalizedLines
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !TXT_WATERMARK_RE.test(l));
    return {
      chapters: [
        {
          index: 0,
          title: '全文',
          paragraphs: fallbackParas,
          wordCount: countChars(fallbackParas),
        },
      ],
      author,
      description,
      volumeCount: 0,
      usedFallbackSplit: false,
    };
  }

  // 若未出现过章节标题但只有一段，重命名为「全文」
  if (!hasSeenChapter && chapters.length === 1 && chapters[0].title === '序言') {
    chapters[0].title = '全文';
  }

  return {
    chapters,
    author,
    description,
    volumeCount: volumeSet.size,
    usedFallbackSplit,
  };
}

async function importEpubFile(file: File): Promise<BookRecord> {
  const buf = await file.arrayBuffer();
  let title = stripExt(file.name);
  let author = '未知作者';
  let description = '';
  let coverDataUrl: string | undefined;
  let chapters: ChapterContent[] = [];

  try {
    const zip = await JSZip.loadAsync(buf);
    const containerXml = await zip.file('META-INF/container.xml')?.async('text');
    const opfPath = containerXml?.match(/full-path="([^"]+)"/)?.[1];
    if (opfPath) {
      const opfText = await zip.file(opfPath)?.async('text');
      if (opfText) {
        const doc = new DOMParser().parseFromString(opfText, 'application/xml');
        title = doc.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() || title;
        author = doc.getElementsByTagNameNS('*', 'creator')[0]?.textContent?.trim() || author;
        description = doc.getElementsByTagNameNS('*', 'description')[0]?.textContent?.trim() || '';

        const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
        const manifest = new Map<string, string>();
        let coverHref: string | undefined;
        let coverIdMeta: string | undefined;
        for (const meta of Array.from(doc.getElementsByTagNameNS('*', 'meta'))) {
          if ((meta.getAttribute('name') || '').toLowerCase() === 'cover') {
            coverIdMeta = meta.getAttribute('content') || undefined;
          }
        }
        for (const item of Array.from(doc.getElementsByTagNameNS('*', 'item'))) {
          const id = item.getAttribute('id') || '';
          const href = item.getAttribute('href') || '';
          const props = item.getAttribute('properties') || '';
          const mt = item.getAttribute('media-type') || '';
          if (id && href) manifest.set(id, href);
          if (!coverHref && mt.startsWith('image/') && (props.includes('cover-image') || (coverIdMeta && id === coverIdMeta) || /cover/i.test(id + href))) {
            coverHref = href;
          }
        }
        if (coverHref) {
          const coverEntry = zip.file(`${opfDir}${decodeURIComponent(coverHref)}`);
          if (coverEntry) {
            const cu8 = await coverEntry.async('uint8array');
            const cMime = mimeFromImageName(coverHref);
            coverDataUrl = await makeThumbnailDataUrl(new Blob([cu8 as BlobPart], { type: cMime }));
          }
        }

        const spineRefs = Array.from(doc.getElementsByTagNameNS('*', 'itemref'))
          .map((r) => r.getAttribute('idref') || '')
          .filter(Boolean);

        for (const idref of spineRefs) {
          const href = manifest.get(idref);
          if (!href) continue;
          const entry = zip.file(`${opfDir}${decodeURIComponent(href)}`);
          if (!entry) continue;
          const xhtml = await entry.async('text');
          const xdoc = new DOMParser().parseFromString(xhtml, 'text/html');
          const heading = xdoc.querySelector('h1, h2, title')?.textContent?.trim() || `第 ${chapters.length + 1} 章`;
          const paras = Array.from(xdoc.querySelectorAll('p'))
            .map((p) => p.textContent?.trim() || '')
            .filter(Boolean);
          if (paras.length > 0) {
            chapters.push({
              index: chapters.length,
              title: heading,
              paragraphs: paras,
              wordCount: countChars(paras),
            });
          }
        }
      }
    }
  } catch {
    // 即使简易预解析失败，仍保留原 epubBlob 交由 foliate-js 引擎完整打开
  }

  const now = Date.now();
  return {
    id: `imp-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title,
    author,
    description,
    coverDataUrl,
    origin: 'imported-epub',
    sourceFileName: file.name,
    fileSize: buf.byteLength,
    chapters,
    epubBlob: new Blob([buf], { type: 'application/epub+zip' }),
    totalWords: chapters.reduce((acc, c) => acc + c.wordCount, 0),
    createdAt: now,
    updatedAt: now,
    bookmarks: [],
    annotations: [],
    importSummary: `EPUB · ${chapters.length} 章`,
  };
}

export function extractFb2Metadata(xmlText: string, fallbackTitle: string): {
  title: string;
  author: string;
  description: string;
} {
  let title = fallbackTitle;
  let author = '本地导入';
  let description = '';
  try {
    const titleMatch = xmlText.match(/<book-title[^>]*>([\s\S]*?)<\/book-title>/i);
    if (titleMatch?.[1]?.trim()) {
      title = titleMatch[1].replace(/<[^>]+>/g, '').trim();
    }
    const authorMatch = xmlText.match(/<author[^>]*>([\s\S]*?)<\/author>/i);
    if (authorMatch?.[1]) {
      const fn = authorMatch[1].match(/<first-name[^>]*>([\s\S]*?)<\/first-name>/i)?.[1]?.trim() || '';
      const ln = authorMatch[1].match(/<last-name[^>]*>([\s\S]*?)<\/last-name>/i)?.[1]?.trim() || '';
      const combined = [fn, ln].filter(Boolean).join(' ').trim();
      if (combined) author = combined;
    }
    const annMatch = xmlText.match(/<annotation[^>]*>([\s\S]*?)<\/annotation>/i);
    if (annMatch?.[1]) {
      description = annMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
    }
  } catch {
    // 忽略损坏的 FB2 元数据
  }
  return { title, author, description };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => {
      const code = Number(d);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function stripXmlTags(raw: string): string {
  return decodeXmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractFb2Chapters(xmlText: string, fallbackTitle: string): ChapterContent[] {
  const bodyMatch = xmlText.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyXml = bodyMatch ? bodyMatch[1] : xmlText;
  const sections: ChapterContent[] = [];

  // 逐段提取叶子 <section>（兼容嵌套卷/章）
  const sectionRe = /<section\b[^>]*>([\s\S]*?)<\/section>/gi;
  let match: RegExpExecArray | null;
  while ((match = sectionRe.exec(bodyXml)) !== null) {
    const inner = match[1];
    const titleBlock = inner.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const titleText = titleBlock
      ? stripXmlTags(titleBlock[1])
      : `第 ${sections.length + 1} 节`;
    const withoutTitle = titleBlock ? inner.replace(titleBlock[0], '') : inner;
    const paragraphs: string[] = [];
    const pRe = /<(?:p|subtitle|v|text-author)\b[^>]*>([\s\S]*?)<\/(?:p|subtitle|v|text-author)>/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(withoutTitle)) !== null) {
      const text = stripXmlTags(pm[1]);
      if (text) paragraphs.push(text);
    }
    if (paragraphs.length > 0) {
      sections.push({
        index: sections.length,
        title: titleText || `第 ${sections.length + 1} 节`,
        paragraphs,
        wordCount: countChars(paragraphs),
      });
    }
  }

  if (sections.length === 0) {
    const paragraphs: string[] = [];
    const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(bodyXml)) !== null) {
      const text = stripXmlTags(pm[1]);
      if (text) paragraphs.push(text);
    }
    if (paragraphs.length > 0) {
      sections.push({
        index: 0,
        title: fallbackTitle,
        paragraphs,
        wordCount: countChars(paragraphs),
      });
    }
  }
  return sections;
}

function extractFb2CoverDataUrl(xmlText: string): string | undefined {
  const binMatch = xmlText.match(
    /<binary\b[^>]*content-type\s*=\s*["'](image\/[^"']+)["'][^>]*>([\s\S]*?)<\/binary>/i
  );
  if (!binMatch) return undefined;
  const mime = binMatch[1].trim();
  const b64 = binMatch[2].replace(/\s+/g, '');
  if (!b64 || b64.length > 4 * 1024 * 1024) return undefined;
  return `data:${mime};base64,${b64}`;
}

async function extractMobiChaptersViaFoliate(file: File): Promise<{
  title?: string;
  author?: string;
  description?: string;
  coverDataUrl?: string;
  chapters: ChapterContent[];
} | null> {
  if (typeof DOMParser === 'undefined') return null;
  try {
    const { makeBook } = (await import('foliate-js/view.js')) as unknown as {
      makeBook: (f: File) => Promise<{
        metadata?: { title?: string | Record<string, string>; author?: unknown; description?: string };
        toc?: Array<{ label?: string; href?: string }>;
        sections?: Array<{ createDocument?: () => Promise<Document> }>;
        getCover?: () => Promise<Blob | null>;
        destroy?: () => void;
      }>;
    };
    const fBook = await makeBook(file);
    try {
      const meta = fBook.metadata || {};
      const title =
        typeof meta.title === 'string'
          ? meta.title.trim()
          : meta.title && typeof meta.title === 'object'
            ? String(Object.values(meta.title)[0] || '').trim()
            : undefined;
      let author: string | undefined;
      if (typeof meta.author === 'string') {
        author = meta.author.trim();
      } else if (Array.isArray(meta.author)) {
        author = meta.author
          .map((a) => (typeof a === 'string' ? a : (a as { name?: string })?.name || ''))
          .filter(Boolean)
          .join(' / ');
      } else if (meta.author && typeof meta.author === 'object' && 'name' in meta.author) {
        author = String((meta.author as { name?: string }).name || '').trim();
      }
      const description = typeof meta.description === 'string'
        ? stripXmlTags(meta.description).slice(0, 400)
        : undefined;

      let coverDataUrl: string | undefined;
      try {
        const covBlob = await fBook.getCover?.();
        if (covBlob && covBlob.size > 0) {
          coverDataUrl = await makeThumbnailDataUrl(covBlob);
        }
      } catch {
        // 封面提取失败忽略
      }

      const chapters: ChapterContent[] = [];
      const sections = fBook.sections || [];
      const tocLabels = (fBook.toc || []).map((t) => (t.label || '').trim()).filter(Boolean);
      const maxSections = Math.min(sections.length, 2500);
      for (let i = 0; i < maxSections; i++) {
        const sec = sections[i];
        if (!sec?.createDocument) continue;
        try {
          const doc = await sec.createDocument();
          const body = doc?.body || doc?.documentElement;
          if (!body) continue;
          const headingEl = body.querySelector('h1, h2, h3, h4, title');
          const heading = headingEl?.textContent?.replace(/\s+/g, ' ').trim();
          const blocks = Array.from(body.querySelectorAll('p, div, li, blockquote, pre'));
          const paragraphs: string[] = [];
          if (blocks.length > 0) {
            for (const el of blocks) {
              if (el.tagName === 'DIV' && el.querySelector('p, div, h1, h2, h3')) continue;
              const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
              if (txt && txt !== heading) paragraphs.push(txt);
            }
          }
          if (paragraphs.length === 0) {
            const rawLines = (body.textContent || '')
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
            paragraphs.push(...rawLines);
          }
          if (paragraphs.length > 0) {
            chapters.push({
              index: chapters.length,
              title: heading || tocLabels[chapters.length] || `第 ${chapters.length + 1} 节`,
              paragraphs,
              wordCount: countChars(paragraphs),
            });
          }
        } catch {
          // 跳过异常节
        }
      }

      return { title, author, description, coverDataUrl, chapters };
    } finally {
      try {
        fBook.destroy?.();
      } catch {
        // ignore
      }
    }
  } catch {
    return null;
  }
}

async function importFoliateBinaryFile(file: File): Promise<BookRecord> {
  const lower = file.name.toLowerCase();
  const isFb2 = lower.endsWith('.fb2');
  const buf = await file.arrayBuffer();
  const formatLabel = detectBookFormatLabel(file.name);
  let title = stripExt(file.name);
  let author = '本地导入';
  let description = `导入自 ${file.name}（${formatLabel}）`;
  let coverDataUrl: string | undefined;
  let chapters: ChapterContent[] = [];

  if (isFb2) {
    const { text } = decodeTextBuffer(buf);
    const meta = extractFb2Metadata(text, title);
    title = meta.title;
    author = meta.author;
    if (meta.description) description = meta.description;
    coverDataUrl = extractFb2CoverDataUrl(text);
    chapters = extractFb2Chapters(text, title);
  } else {
    const extracted = await extractMobiChaptersViaFoliate(file);
    if (extracted) {
      if (extracted.title) title = extracted.title;
      if (extracted.author) author = extracted.author;
      if (extracted.description) description = extracted.description;
      if (extracted.coverDataUrl) coverDataUrl = extracted.coverDataUrl;
      if (extracted.chapters.length > 0) chapters = extracted.chapters;
    }
  }

  const totalWords = chapters.reduce((acc, ch) => acc + ch.wordCount, 0);
  const now = Date.now();
  const mime = isFb2 ? 'application/x-fictionbook+xml' : 'application/x-mobipocket-ebook';
  return {
    id: `imp-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title,
    author,
    description,
    coverDataUrl,
    origin: isFb2 ? 'imported-fb2' : 'imported-mobi',
    sourceFileName: file.name,
    fileSize: buf.byteLength,
    chapters,
    chapterCount: chapters.length,
    latestChapterTitle: chapters[chapters.length - 1]?.title,
    payloadHydrated: true,
    epubBlob: new Blob([buf], { type: mime }),
    totalWords,
    createdAt: now,
    updatedAt: now,
    bookmarks: [],
    annotations: [],
    importSummary:
      chapters.length > 0
        ? `${formatLabel} · ${chapters.length} 章 · ${(totalWords / 10000).toFixed(1)} 万字`
        : `${formatLabel} · ${(buf.byteLength / 1024).toFixed(0)} KB`,
  };
}

export async function importLocalFilesFromFile(
  file: File,
  opts?: { txtPreset?: TxtSplitPreset }
): Promise<BookRecord[]> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.zip')) {
    const buf = await file.arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    const innerBooks: Array<{ name: string; entry: JSZip.JSZipObject }> = [];
    let hasComicImages = false;
    zip.forEach((relPath, entry) => {
      if (entry.dir) return;
      const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const l = norm.toLowerCase();
      if (l.includes('__macosx/') || norm.split('/').some((seg) => seg.startsWith('.'))) return;
      if (INNER_ARCHIVE_BOOK_EXT_RE.test(l)) {
        innerBooks.push({ name: norm.split('/').pop() || norm, entry });
      } else if (COMIC_IMG_EXT_RE.test(l)) {
        hasComicImages = true;
      }
    });
    if (innerBooks.length > 0 && !hasComicImages) {
      const results: BookRecord[] = [];
      for (const item of innerBooks.sort((a, b) => naturalCollator.compare(a.name, b.name))) {
        const u8 = await item.entry.async('uint8array');
        const innerFile = new File([u8 as BlobPart], item.name);
        results.push(await importLocalFile(innerFile, opts));
      }
      return results;
    }
    return [await importComicArchive(file)];
  }
  return [await importLocalFile(file, opts)];
}

export async function importLocalFile(
  file: File,
  opts?: { txtPreset?: TxtSplitPreset }
): Promise<BookRecord> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.cbz') || lower.endsWith('.zip')) {
    return importComicArchive(file);
  }
  if (lower.endsWith('.epub')) {
    return importEpubFile(file);
  }
  if (FOLIATE_BINARY_EXT_RE.test(lower)) {
    return importFoliateBinaryFile(file);
  }

  const buf = await file.arrayBuffer();
  const { text: rawText, encoding } = decodeTextBuffer(buf);
  const now = Date.now();

  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    const doc = new DOMParser().parseFromString(rawText, 'text/html');
    const title = doc.querySelector('title, h1')?.textContent?.trim() || stripExt(file.name);
    const articles = Array.from(doc.querySelectorAll('article'));
    const chapters: ChapterContent[] =
      articles.length > 0
        ? articles.map((art, i) => {
            const h = art.querySelector('h1, h2, h3')?.textContent?.trim() || `第 ${i + 1} 章`;
            const paras = Array.from(art.querySelectorAll('p'))
              .map((p) => p.textContent?.trim() || '')
              .filter(Boolean);
            return {
              index: i,
              title: h,
              paragraphs: paras,
              wordCount: countChars(paras),
            };
          })
        : parseTxtWithVolumes(doc.body?.textContent || rawText, opts?.txtPreset).chapters;

    return {
      id: `imp-${now}-${Math.random().toString(36).slice(2, 8)}`,
      title,
      author: '本地导入',
      description: `导入自 ${file.name}`,
      origin: 'imported-html',
      sourceFileName: file.name,
      fileSize: buf.byteLength,
      chapters,
      totalWords: chapters.reduce((acc, c) => acc + c.wordCount, 0),
      createdAt: now,
      updatedAt: now,
      bookmarks: [],
      annotations: [],
      importSummary: `${encoding} · ${chapters.length} 章`,
    };
  }

  const parsed = parseTxtWithVolumes(rawText, opts?.txtPreset);
  const volPart = parsed.volumeCount > 0 ? `精分 ${parsed.volumeCount} 卷 ` : parsed.usedFallbackSplit ? '智能切分 ' : '';
  const unit = parsed.usedFallbackSplit ? '节' : '章';
  const summary = `${encoding} · ${volPart}${parsed.chapters.length} ${unit}`;

  return {
    id: `imp-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title: stripExt(file.name),
    author: parsed.author,
    description: parsed.description || `导入自 ${file.name}（${summary}）`,
    origin: lower.endsWith('.md') ? 'imported-md' : 'imported-txt',
    sourceFileName: file.name,
    fileSize: buf.byteLength,
    chapters: parsed.chapters,
    totalWords: parsed.chapters.reduce((acc, c) => acc + c.wordCount, 0),
    createdAt: now,
    updatedAt: now,
    bookmarks: [],
    annotations: [],
    importSummary: summary,
  };
}
