import type { CatalogResult, ChapterRef, SiteRule } from '../types';

export interface ParsedChapterPage {
  title: string;
  paragraphs: string[];
  nextPageUrl?: string;
}

export interface ParsedComicChapterPage {
  title: string;
  imageUrls: string[];
  nextPageUrl?: string;
  appOnlyPlaceholder?: boolean;
}

function resolveUrl(href: string | null | undefined, baseUrl: string): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('javascript:') || trimmed.startsWith('#') || trimmed.startsWith('mailto:')) {
    return undefined;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return undefined;
  }
}

function getSelectorText(doc: Document, selectors: string[]): string {
  for (const sel of selectors) {
    try {
      const el = doc.querySelector(sel);
      if (!el) continue;
      if (el.tagName.toLowerCase() === 'meta') {
        const content = el.getAttribute('content')?.trim();
        if (content) return content;
      } else {
        const text = el.textContent?.replace(/\s+/g, ' ').trim();
        if (text) return text;
      }
    } catch {
      // 忽略无效选择器
    }
  }
  return '';
}

function cleanAuthor(raw: string): string {
  if (!raw) return '佚名';
  const normalized = raw.replace(/\s+/g, ' ').trim();
  const match = normalized.match(/作\s*者\s*[:：]\s*([^|｜\n/\\,，]+)/);
  if (match) return match[1].trim();
  return normalized.replace(/^(作者|著|author)\s*[:：]?\s*/i, '').trim() || '佚名';
}

function cleanBookTitle(raw: string): string {
  if (!raw) return '未命名作品';
  return raw
    .replace(/\s+/g, ' ')
    .replace(/[_｜|—-]\s*(最新章节|全文阅读|无弹窗|免费阅读|txt下载|目录).*$/i, '')
    .trim() || '未命名作品';
}

function isNavNoiseText(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 80) return true;
  return /^(首页|主页|返回|目录|书架|排行榜|分类|全本|完本|搜索|登录|注册|上一页|下一页|上一章|下一章|尾页|末页|最新章节|全部章节|阅读记录|加入书架|投推荐票)$/.test(t);
}

function extractChaptersBySelectors(
  doc: Document,
  baseUrl: string,
  selectors: string[],
  skipBeforeSecondDt?: boolean,
  minCount = 3
): ChapterRef[] {
  for (const sel of selectors) {
    let nodes: Element[] = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel));
    } catch {
      continue;
    }
    if (nodes.length < minCount) continue;

    // 针对笔趣阁经典 <dl><dt>最新章节</dt>...<dt>正文</dt><dd>第一章</dd></dl> 跳过前部重复项
    if (skipBeforeSecondDt) {
      const parentDl = nodes[0].closest('dl');
      if (parentDl) {
        const dts = Array.from(parentDl.querySelectorAll(':scope > dt'));
        if (dts.length >= 2) {
          const secondDt = dts[1];
          const afterNodes: Element[] = [];
          let passed = false;
          for (const child of Array.from(parentDl.children)) {
            if (child === secondDt) {
              passed = true;
              continue;
            }
            if (passed) {
              afterNodes.push(...Array.from(child.querySelectorAll('a')));
            }
          }
          if (afterNodes.length >= minCount) {
            nodes = afterNodes;
          }
        }
      }
    }

    const seen = new Set<string>();
    const chapters: ChapterRef[] = [];
    for (const node of nodes) {
      const link = node.tagName.toLowerCase() === 'a' ? node : node.querySelector('a');
      if (!link) continue;
      const absUrl = resolveUrl(link.getAttribute('href'), baseUrl);
      const text = link.textContent?.replace(/\s+/g, ' ').trim() || '';
      if (!absUrl || isNavNoiseText(text)) continue;
      if (seen.has(absUrl)) continue;
      seen.add(absUrl);
      chapters.push({ title: text, url: absUrl, index: chapters.length });
    }
    if (chapters.length >= minCount) return chapters;
  }
  return [];
}

function extractChaptersHeuristically(doc: Document, baseUrl: string): ChapterRef[] {
  const candidates = Array.from(doc.querySelectorAll('dl, ul, ol, div, section'));
  let bestList: ChapterRef[] = [];
  let bestScore = 0;

  let baseOrigin = '';
  try {
    baseOrigin = new URL(baseUrl).origin;
  } catch {
    baseOrigin = '';
  }

  for (const el of candidates) {
    // 跳过包含过多嵌套块的大容器，倾向于精确目录容器
    const directLinks = Array.from(el.querySelectorAll('a'));
    if (directLinks.length < 5 || directLinks.length > 6000) continue;

    const seen = new Set<string>();
    const list: ChapterRef[] = [];
    let chapterTitleHits = 0;

    for (const a of directLinks) {
      const absUrl = resolveUrl(a.getAttribute('href'), baseUrl);
      const text = a.textContent?.replace(/\s+/g, ' ').trim() || '';
      if (!absUrl || isNavNoiseText(text)) continue;
      if (baseOrigin && !absUrl.startsWith(baseOrigin)) continue;
      if (seen.has(absUrl)) continue;
      seen.add(absUrl);
      if (/第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章回节卷集话]/.test(text)) {
        chapterTitleHits++;
      }
      list.push({ title: text, url: absUrl, index: list.length });
    }

    if (list.length < 5) continue;
    const density = list.length / Math.max(1, el.querySelectorAll('*').length);
    const score = list.length + chapterTitleHits * 3 + density * 20;
    if (score > bestScore) {
      bestScore = score;
      bestList = list;
    }
  }

  return bestList;
}

interface ChapterPageCompareResult {
  relation: 'none' | 'prev_or_same' | 'next';
  isExactNext: boolean;
  nextPage: number;
  isSubPagePrefix?: boolean;
}

function escapeRegExpLocal(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compareSameChapterPage(baseObj: URL, nextObj: URL): ChapterPageCompareResult {
  const none: ChapterPageCompareResult = { relation: 'none', isExactNext: false, nextPage: 0 };
  const stripExt = (p: string) => p.replace(/(\.[a-z0-9]+)?$/i, '');
  const baseNoExt = stripExt(baseObj.pathname);
  const nextNoExt = stripExt(nextObj.pathname);

  // 情况 A：查询参数 ?page=N / ?p=N
  const basePageParam = baseObj.searchParams.get('page') || baseObj.searchParams.get('p');
  const nextPageParam = nextObj.searchParams.get('page') || nextObj.searchParams.get('p');
  const baseHasQueryPage = Boolean(basePageParam && /^\d+$/.test(basePageParam));
  const nextHasQueryPage = Boolean(nextPageParam && /^\d+$/.test(nextPageParam));
  if (baseHasQueryPage || nextHasQueryPage) {
    const cleanQuery = (sp: URLSearchParams) => {
      const cp = new URLSearchParams(sp);
      cp.delete('page');
      cp.delete('p');
      return cp.toString();
    };
    if (baseNoExt === nextNoExt && cleanQuery(baseObj.searchParams) === cleanQuery(nextObj.searchParams)) {
      const basePage = baseHasQueryPage ? parseInt(basePageParam!, 10) : 0;
      const nextPage = nextHasQueryPage ? parseInt(nextPageParam!, 10) : 0;
      if (nextPage > basePage) {
        return {
          relation: 'next',
          isExactNext: nextPage === basePage + 1 || (basePage === 0 && nextPage === 2),
          nextPage,
        };
      }
      return { relation: 'prev_or_same', isExactNext: false, nextPage };
    }
  }

  // 情况 A2：直接同章路径加分页后缀（如 0_0.html -> 0_0_2.html、123.html -> 123_2.html）
  const nextPrefixMatch = nextNoExt.match(new RegExp(`^${escapeRegExpLocal(baseNoExt)}[_-]p?(\\d{1,3})$`, 'i'));
  if (nextPrefixMatch) {
    const p = parseInt(nextPrefixMatch[1], 10);
    if (Number.isFinite(p) && p >= 1 && p <= 99) {
      return { relation: 'next', isExactNext: p === 1 || p === 2, nextPage: p, isSubPagePrefix: true };
    }
  }
  const basePrefixMatch = baseNoExt.match(new RegExp(`^${escapeRegExpLocal(nextNoExt)}[_-]p?(\\d{1,3})$`, 'i'));
  if (basePrefixMatch) {
    const p = parseInt(basePrefixMatch[1], 10);
    if (Number.isFinite(p) && p >= 1 && p <= 99) {
      return { relation: 'prev_or_same', isExactNext: false, nextPage: 0, isSubPagePrefix: true };
    }
  }

  // 情况 B：末段文件名内部 [_-]p?(\d+) 后缀（绝不跨 '/' 拆解章号）
  const splitSuffix = (noExt: string): { stem: string; page: number; hasSuffix: boolean } => {
    const m = noExt.match(/^(.*?\/[^/]+?)[_-]p?(\d{1,3})$/i);
    if (m) {
      const page = parseInt(m[2], 10);
      if (Number.isFinite(page) && page >= 1 && page <= 99) {
        return { stem: m[1], page, hasSuffix: true };
      }
    }
    return { stem: noExt, page: 0, hasSuffix: false };
  };
  const baseS = splitSuffix(baseNoExt);
  const nextS = splitSuffix(nextNoExt);
  if (baseS.stem === nextS.stem && (baseS.hasSuffix || nextS.hasSuffix)) {
    if (nextS.page > baseS.page) {
      return {
        relation: 'next',
        isExactNext: nextS.page === baseS.page + 1 || (baseS.page === 0 && nextS.page === 2),
        nextPage: nextS.page,
      };
    }
    return { relation: 'prev_or_same', isExactNext: false, nextPage: nextS.page };
  }

  // 情况 B2：斜杠扁平化跨页（如 /pp/85092/25564581.html <-> /pp/85092_25564581_1.html）
  const baseSlashMatch = baseNoExt.match(/^(.*)\/([^/]+)\/([^/]+)$/);
  if (baseSlashMatch && nextS.hasSuffix) {
    const flatBase = `${baseSlashMatch[1]}/${baseSlashMatch[2]}_${baseSlashMatch[3]}`;
    if (nextS.stem === flatBase) {
      return {
        relation: 'next',
        isExactNext: nextS.page === 1 || nextS.page === 2,
        nextPage: nextS.page,
      };
    }
  }
  const nextSlashMatch = nextNoExt.match(/^(.*)\/([^/]+)\/([^/]+)$/);
  if (nextSlashMatch && baseS.hasSuffix) {
    const flatNext = `${nextSlashMatch[1]}/${nextSlashMatch[2]}_${nextSlashMatch[3]}`;
    if (baseS.stem === flatNext) {
      return { relation: 'prev_or_same', isExactNext: false, nextPage: 0 };
    }
  }

  // 情况 C：子路径分页 .../ch/2.html（仅在上下文前缀匹配时识别，避免误拆 /wx_12/123.html）
  // C1：nextNoExt === baseNoExt + '/' + n (1 <= n <= 99)
  if (nextNoExt.startsWith(`${baseNoExt}/`)) {
    const tail = nextNoExt.slice(baseNoExt.length + 1);
    if (/^\d{1,2}$/.test(tail)) {
      const n = parseInt(tail, 10);
      if (n >= 1 && n <= 99) {
        return { relation: 'next', isExactNext: n === 1 || n === 2, nextPage: n };
      }
    }
  }
  // C2：baseNoExt 为三段及以上路径 prefix/n1 (1 <= n1 <= 99)
  const subPathMatch = baseNoExt.match(/^(\/.+\/[^/]+)\/(\d{1,2})$/);
  if (subPathMatch) {
    const prefix = subPathMatch[1];
    const n1 = parseInt(subPathMatch[2], 10);
    if (n1 >= 1 && n1 <= 99) {
      if (nextNoExt === prefix) {
        return { relation: 'prev_or_same', isExactNext: false, nextPage: 0 };
      }
      if (nextNoExt.startsWith(`${prefix}/`)) {
        const tail = nextNoExt.slice(prefix.length + 1);
        if (/^\d{1,2}$/.test(tail)) {
          const n2 = parseInt(tail, 10);
          if (n2 > n1) {
            return { relation: 'next', isExactNext: n2 === n1 + 1, nextPage: n2 };
          }
          return { relation: 'prev_or_same', isExactNext: false, nextPage: n2 };
        }
      }
    }
  }

  return none;
}

function findNextPageUrl(
  doc: Document,
  baseUrl: string,
  selectors: string[],
  textPattern: string,
  mode: 'catalog' | 'chapter',
  knownChapterUrls?: Set<string>
): string | undefined {
  let regex: RegExp;
  try {
    regex = new RegExp(textPattern, 'i');
  } catch {
    regex = /(下一页|下页|next)/i;
  }

  const baseObj = new URL(baseUrl);
  if (mode === 'chapter') {
    return findChapterNextPageUrl(doc, baseObj, selectors, regex, knownChapterUrls);
  }

  const candidateLinks: Element[] = [];
  for (const sel of selectors) {
    try {
      candidateLinks.push(...Array.from(doc.querySelectorAll(sel)));
    } catch {
      // 忽略无效选择器
    }
  }

  const seen = new Set<Element>();
  for (const el of candidateLinks) {
    if (seen.has(el)) continue;
    seen.add(el);
    const text = el.textContent?.replace(/\s+/g, ' ').trim() || '';
    const rel = el.getAttribute('rel') || '';
    const aria = el.getAttribute('aria-label') || '';
    const isNextMatch = regex.test(text) || /next/i.test(rel) || regex.test(aria);
    if (!isNextMatch) continue;

    const absUrl = resolveUrl(el.getAttribute('href'), baseUrl);
    if (!absUrl || absUrl === baseUrl) continue;

    let nextObj: URL;
    try {
      nextObj = new URL(absUrl);
    } catch {
      continue;
    }
    if (nextObj.origin !== baseObj.origin) continue;
    if (nextObj.pathname === baseObj.pathname && nextObj.search === baseObj.search) continue;
    if (/下一章|上一页|上页|末页|尾页/.test(text)) continue;

    return absUrl;
  }
  return undefined;
}

function findChapterNextPageUrl(
  doc: Document,
  baseObj: URL,
  selectors: string[],
  regex: RegExp,
  knownChapterUrls?: Set<string>
): string | undefined {
  const baseUrl = baseObj.toString();
  const normalizedKnown = new Set<string>();
  if (knownChapterUrls) {
    for (const u of knownChapterUrls) {
      normalizedKnown.add(u);
      try {
        const obj = new URL(u);
        obj.hash = '';
        normalizedKnown.add(obj.toString());
      } catch {
        // 忽略非法 URL
      }
    }
  }

  const isExcludedUrl = (absUrl: string, nextObj: URL): boolean => {
    if (absUrl === baseUrl) return true;
    if (nextObj.origin !== baseObj.origin) return true;
    if (nextObj.pathname === baseObj.pathname && nextObj.search === baseObj.search) return true;
    const noHash = new URL(absUrl);
    noHash.hash = '';
    if (normalizedKnown.has(absUrl) || normalizedKnown.has(noHash.toString())) return true;
    return false;
  };

  const isPrevOrNavText = (text: string): boolean => {
    return /上一页|上一章|上一话|上页|上章|上话|目录|返回|首页|书架/.test(text);
  };
  const isNextEpisodeText = (text: string): boolean => {
    return /(?:下一章|下章|下一话|下话)/.test(text) && !/(?:下一页|下页)/.test(text);
  };

  const allAnchors = Array.from(doc.querySelectorAll('a[href]'));
  const sameStemHigher: Array<{ absUrl: string; page: number }> = [];

  // 优先级 1：同章 URL 精确递增（即使按钮文字写成纯数字“2”也能命中；明确写着“下一话/下一章”时仅允许真子页前缀）
  for (const el of allAnchors) {
    const text = el.textContent?.replace(/\s+/g, ' ').trim() || '';
    if (isPrevOrNavText(text)) continue;
    const absUrl = resolveUrl(el.getAttribute('href'), baseUrl);
    if (!absUrl) continue;
    let nextObj: URL;
    try {
      nextObj = new URL(absUrl);
    } catch {
      continue;
    }
    if (isExcludedUrl(absUrl, nextObj)) continue;
    const cmp = compareSameChapterPage(baseObj, nextObj);
    if (cmp.relation === 'next') {
      if (isNextEpisodeText(text) && !cmp.isSubPagePrefix) continue;
      if (cmp.isExactNext) {
        return absUrl;
      }
      sameStemHigher.push({ absUrl, page: cmp.nextPage });
    }
  }

  // 优先级 2：按规则选择器匹配明确的“下一页”按钮文本
  const candidateLinks: Element[] = [];
  for (const sel of selectors) {
    try {
      candidateLinks.push(...Array.from(doc.querySelectorAll(sel)));
    } catch {
      // 忽略无效选择器
    }
  }
  const seenEl = new Set<Element>();
  for (const el of candidateLinks) {
    if (seenEl.has(el)) continue;
    seenEl.add(el);
    const text = el.textContent?.replace(/\s+/g, ' ').trim() || '';
    const rel = el.getAttribute('rel') || '';
    const aria = el.getAttribute('aria-label') || '';
    const isNextMatch = regex.test(text) || /next/i.test(rel) || regex.test(aria);
    if (!isNextMatch) continue;
    if (/下一章|下章|下一话|下话|上一页|上一章|上一话|上页|上章|上话|目录|尾页/.test(text) && !/下一页|下页/.test(text)) {
      continue;
    }
    const absUrl = resolveUrl(el.getAttribute('href'), baseUrl);
    if (!absUrl) continue;
    let nextObj: URL;
    try {
      nextObj = new URL(absUrl);
    } catch {
      continue;
    }
    if (isExcludedUrl(absUrl, nextObj)) continue;
    const cmp = compareSameChapterPage(baseObj, nextObj);
    if (cmp.relation === 'prev_or_same') continue;
    return absUrl;
  }

  // 优先级 3：同章 URL 任意递增页码中取最小值
  if (sameStemHigher.length > 0) {
    sameStemHigher.sort((a, b) => a.page - b.page);
    return sameStemHigher[0].absUrl;
  }

  // 优先级 4：扫描内联 <script> 中动态写入的同章下一页路径
  const scriptUrlRe = /['"]((?:https?:\/\/[^'"\s]+|\/[^'"\s]+|\.?\.?\/?[^'"\s]*\.(?:html?|php|aspx?|jsp)(?:\?[^'"\s]*)?))['"]/gi;
  for (const sc of Array.from(doc.querySelectorAll('script'))) {
    const code = sc.textContent || '';
    if (!code) continue;
    let m: RegExpExecArray | null;
    scriptUrlRe.lastIndex = 0;
    while ((m = scriptUrlRe.exec(code)) !== null) {
      const candidate = m[1];
      if (/^\/+$/.test(candidate) || candidate.includes('javascript:')) continue;
      const absUrl = resolveUrl(candidate, baseUrl);
      if (!absUrl) continue;
      let nextObj: URL;
      try {
        nextObj = new URL(absUrl);
      } catch {
        continue;
      }
      if (isExcludedUrl(absUrl, nextObj)) continue;
      const cmp = compareSameChapterPage(baseObj, nextObj);
      if (cmp.relation === 'next' && cmp.isExactNext) {
        return absUrl;
      }
    }
  }

  return undefined;
}

export function parseCatalogPage(
  html: string,
  baseUrl: string,
  rule: SiteRule,
  detectedEncoding: string
): CatalogResult {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const rawTitle = getSelectorText(doc, rule.catalog.titleSelectors) || doc.title || '';
  const title = cleanBookTitle(rawTitle);
  const rawAuthor = getSelectorText(doc, rule.catalog.authorSelectors);
  const author = cleanAuthor(rawAuthor);
  const description = getSelectorText(doc, rule.catalog.descriptionSelectors)
    .replace(/\s{2,}/g, ' ')
    .trim();

  let coverUrl: string | undefined;
  for (const sel of rule.catalog.coverSelectors) {
    try {
      const el = doc.querySelector(sel);
      if (!el) continue;
      const raw =
        el.tagName.toLowerCase() === 'meta'
          ? el.getAttribute('content')
          : el.getAttribute('data-original') || el.getAttribute('data-src') || el.getAttribute('src');
      const resolved = resolveUrl(raw, baseUrl);
      if (resolved) {
        coverUrl = resolved;
        break;
      }
    } catch {
      // 忽略无效选择器
    }
  }

  const minChapters = rule.kind === 'comic' ? 1 : 3;
  let chapters = extractChaptersBySelectors(
    doc,
    baseUrl,
    rule.catalog.chapterLinkSelectors,
    rule.catalog.skipLatestSectionBeforeSecondDt,
    minChapters
  );
  if (chapters.length < minChapters) {
    chapters = extractChaptersHeuristically(doc, baseUrl);
  }

  const nextPageUrl = findNextPageUrl(
    doc,
    baseUrl,
    rule.catalog.nextPageSelectors,
    rule.catalog.nextPageTextPattern,
    'catalog'
  );

  return {
    url: baseUrl,
    title,
    author,
    description,
    coverUrl,
    chapters,
    nextPageUrl,
    ruleId: rule.id,
    ruleName: rule.name,
    detectedEncoding,
  };
}

function buildNoiseRegexes(patterns: string[]): RegExp[] {
  const list: RegExp[] = [];
  for (const p of patterns) {
    try {
      list.push(new RegExp(p, 'i'));
    } catch {
      // 忽略无效正则
    }
  }
  return list;
}

function extractLinesFromContainer(container: Element): string[] {
  const clone = container.cloneNode(true) as Element;
  // 把 <br> 和块级元素转换为换行符
  for (const br of Array.from(clone.querySelectorAll('br'))) {
    br.replaceWith('\n');
  }
  const blockTags = 'p, div, h1, h2, h3, h4, li, blockquote, tr';
  for (const blk of Array.from(clone.querySelectorAll(blockTags))) {
    blk.prepend('\n');
    blk.append('\n');
  }
  const text = (clone.textContent || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\u3000+/g, ' ')
    .replace(/\r\n?/g, '\n');

  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function decodeBase64Utf8(b64: string): string | null {
  try {
    const cleaned = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = cleaned + '='.repeat((4 - (cleaned.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
}

function expandInlineContentScripts(container: Element, doc: Document): void {
  const b64CallRe = /(?:qsbs\.bb|atob|base64_decode|Base64\.decode)\(\s*(['"])([A-Za-z0-9+/=_\-\s]{8,})\1\s*\)/gi;
  const docWriteHtmlRe = /document\.writeln?\(\s*(['"])([\s\S]*?)\1\s*\)/gi;

  const scripts = Array.from(container.querySelectorAll('script'));
  for (const sc of scripts) {
    const code = sc.textContent || '';
    if (!code) continue;

    const fragments: string[] = [];

    // 1. 优先解码 Base64 正文函数调用（如 ppzw8.com 的 document.writeln(qsbs.bb('...'))）
    let m: RegExpExecArray | null;
    b64CallRe.lastIndex = 0;
    while ((m = b64CallRe.exec(code)) !== null) {
      const decoded = decodeBase64Utf8(m[2]);
      if (decoded && decoded.trim()) {
        fragments.push(decoded);
      }
    }

    // 2. 若未命中 Base64，再检查直接 document.write('...') 写入的 HTML 片段
    if (fragments.length === 0) {
      docWriteHtmlRe.lastIndex = 0;
      while ((m = docWriteHtmlRe.exec(code)) !== null) {
        const rawStr = m[2].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, '\n');
        if (rawStr.length >= 8 && (/[\u4e00-\u9fa5]/.test(rawStr) || /<(?:p|br|div)\b/i.test(rawStr))) {
          fragments.push(rawStr);
        }
      }
    }

    if (fragments.length === 0) continue;

    const wrapper = doc.createElement('div');
    wrapper.innerHTML = fragments.join('\n');
    const frag = doc.createDocumentFragment();
    while (wrapper.firstChild) {
      frag.appendChild(wrapper.firstChild);
    }
    sc.replaceWith(frag);
  }
}

function hasEncodedContentScripts(el: Element): boolean {
  const html = el.innerHTML || '';
  if (html.length < 200) return false;
  if (/qsbs\.bb\s*\(/i.test(html)) return true;
  const dwMatches = html.match(/document\.writeln?\s*\(/gi);
  return Boolean(dwMatches && dwMatches.length >= 2);
}

function findBestContentContainer(doc: Document, selectors: string[]): Element | null {
  for (const sel of selectors) {
    try {
      const el = doc.querySelector(sel);
      if (!el) continue;
      if ((el.textContent?.trim().length || 0) >= 60 || hasEncodedContentScripts(el)) {
        return el;
      }
    } catch {
      // 忽略无效选择器
    }
  }

  // 启发式回退：找中文正文最长、链接密度最低的块元素
  let bestEl: Element | null = null;
  let bestScore = 0;
  for (const el of Array.from(doc.querySelectorAll('article, main, div, section'))) {
    if (el.children.length > 400) continue;
    const textLen = (el.textContent || '').trim().length;
    if (textLen < 100) continue;
    const linkTextLen = Array.from(el.querySelectorAll('a')).reduce(
      (sum, a) => sum + (a.textContent || '').trim().length,
      0
    );
    const linkRatio = linkTextLen / Math.max(1, textLen);
    if (linkRatio > 0.35) continue;
    const cnCount = ((el.textContent || '').match(/[\u4e00-\u9fa5]/g) || []).length;
    const score = cnCount * (1 - linkRatio) - el.querySelectorAll('a').length * 10;
    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }
  return bestEl;
}

function chineseNumToInt(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const digits: Record<string, number> = {
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  // 纯数字汉字串，例如“一零五” -> 105
  if ([...s].every((ch) => ch in digits)) {
    const numStr = [...s].map((ch) => digits[ch]).join('');
    return parseInt(numStr, 10);
  }
  let total = 0;
  let num = 0;
  for (const ch of s) {
    if (ch in digits) {
      num = digits[ch];
    } else if (ch in units) {
      const unit = units[ch];
      if (unit === 10000) {
        total = (total + num) * unit;
        num = 0;
      } else {
        total += (num === 0 ? 1 : num) * unit;
        num = 0;
      }
    } else {
      return null;
    }
  }
  return total + num;
}

export function extractChapterOrderKey(title: string): { num: number; sub: number } | null {
  const trimmed = title.trim();
  if (!trimmed) return null;
  let num: number | null = null;
  let rest = trimmed;

  const mainMatch = trimmed.match(/第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回节卷集话幕篇]/);
  if (mainMatch) {
    num = chineseNumToInt(mainMatch[1]);
    rest = trimmed.slice((mainMatch.index || 0) + mainMatch[0].length);
  } else {
    const prefixMatch = trimmed.match(/^\s*(\d{1,5})\s*[.、:：\-—)）\s]/);
    if (prefixMatch) {
      num = parseInt(prefixMatch[1], 10);
      rest = trimmed.slice(prefixMatch[0].length);
    } else {
      const enMatch = trimmed.match(/^\s*(?:chapter|ch\.?|episode|ep\.?)\s*(\d{1,5})\b/i);
      if (enMatch) {
        num = parseInt(enMatch[1], 10);
        rest = trimmed.slice(enMatch[0].length);
      }
    }
  }

  if (num === null || !Number.isFinite(num)) return null;

  let sub = 0;
  const subBracketMatch = rest.match(/[（(]\s*(上|中|下|[0-9零〇一二两三四五六七八九十百]+)\s*[）)]\s*$/);
  const subTailMatch = rest.match(/(?:\s+|[-—_])?(上|中|下|[0-9]+|[一二两三四五六七八九十]+)\s*$/);
  const subToken = subBracketMatch?.[1] || subTailMatch?.[1];
  if (subToken) {
    if (subToken === '上') sub = 1;
    else if (subToken === '中') sub = 2;
    else if (subToken === '下') sub = 3;
    else {
      const parsedSub = chineseNumToInt(subToken);
      if (parsedSub !== null && parsedSub > 0 && parsedSub < 1000) {
        sub = parsedSub;
      }
    }
  }

  return { num, sub };
}

function extractChapterNumber(title: string): number | null {
  return extractChapterOrderKey(title)?.num ?? null;
}

export function sortChaptersByNumber<T extends { title: string; index: number }>(
  chapters: T[]
): { chapters: T[]; sortedCount: number; changed: boolean } {
  if (chapters.length <= 1) {
    return { chapters, sortedCount: 0, changed: false };
  }

  const prefaceRe = /^\s*(楔子|序章|序言|前言|引子|简介|作品相关|人物设定)/;
  const extraRe = /(番外|后记|尾声|完本感言|大结局)/;

  const preface: T[] = [];
  const numbered: Array<{ item: T; key: { num: number; sub: number }; origPos: number }> = [];
  const middleOther: T[] = [];
  const extras: T[] = [];

  chapters.forEach((item, origPos) => {
    const key = extractChapterOrderKey(item.title);
    if (key !== null) {
      numbered.push({ item, key, origPos });
    } else if (prefaceRe.test(item.title)) {
      preface.push(item);
    } else if (extraRe.test(item.title)) {
      extras.push(item);
    } else {
      middleOther.push(item);
    }
  });

  if (numbered.length === 0) {
    return { chapters, sortedCount: 0, changed: false };
  }

  numbered.sort((a, b) => {
    if (a.key.num !== b.key.num) return a.key.num - b.key.num;
    if (a.key.sub !== b.key.sub) return a.key.sub - b.key.sub;
    return a.origPos - b.origPos;
  });

  const merged = [
    ...preface,
    ...numbered.map((n) => n.item),
    ...middleOther,
    ...extras,
  ];

  let changed = false;
  for (let i = 0; i < merged.length; i++) {
    if (merged[i] !== chapters[i]) {
      changed = true;
      break;
    }
  }

  const reindexed = merged.map((item, idx) => ({ ...item, index: idx }));
  return { chapters: reindexed, sortedCount: numbered.length, changed };
}

export function normalizeChapterOrder(chapters: ChapterRef[]): { chapters: ChapterRef[]; reversed: boolean } {
  if (chapters.length < 3) {
    return { chapters, reversed: false };
  }
  const nums: Array<{ idx: number; num: number }> = [];
  for (let i = 0; i < Math.min(chapters.length, 40); i++) {
    const n = extractChapterNumber(chapters[i].title);
    if (n !== null && n > 0) nums.push({ idx: i, num: n });
  }
  if (nums.length < 3) {
    return { chapters, reversed: false };
  }
  let descCount = 0;
  let totalPairs = 0;
  for (let i = 1; i < nums.length; i++) {
    const diff = nums[i].num - nums[i - 1].num;
    if (diff === 0) continue;
    totalPairs++;
    if (diff < 0) descCount++;
  }
  if (totalPairs >= 2 && descCount / totalPairs > 0.65) {
    const flipped = [...chapters].reverse().map((c, idx) => ({ ...c, index: idx }));
    return { chapters: flipped, reversed: true };
  }
  return { chapters, reversed: false };
}

function normalizeTitleForCompare(raw: string): string {
  const cnMap: Record<string, string> = {
    一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10',
  };
  return raw
    .replace(/[（(]\s*第\s*\d+\s*页\s*[）)]/g, '')
    .replace(/[（(]\s*\d+\s*\/\s*\d+\s*[）)]/g, '')
    .replace(/[（()）\[\]【】《》:：\-—_\s.,，。!！?？]/g, '')
    .replace(/[一二两三四五六七八九十]/g, (c) => cnMap[c] || c)
    .toLowerCase();
}

export function parseChapterPage(
  html: string,
  baseUrl: string,
  rule: SiteRule,
  knownChapterUrls?: Set<string>
): ParsedChapterPage {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const title = getSelectorText(doc, rule.chapter.titleSelectors)
    .replace(/\s+/g, ' ')
    .trim();

  // 先识别正文“下一页”链接（在删除导航标签之前）
  const nextPageUrl = findNextPageUrl(
    doc,
    baseUrl,
    rule.chapter.nextPageSelectors,
    rule.chapter.nextPageTextPattern,
    'chapter',
    knownChapterUrls
  );

  const container = findBestContentContainer(doc, rule.chapter.contentSelectors);
  if (!container) {
    return { title, paragraphs: [], nextPageUrl };
  }

  // 先还原容器内 Base64/document.write 正文脚本，再删除剩余广告/脚本/导航节点
  expandInlineContentScripts(container, doc);

  // 删除广告/脚本/导航节点
  for (const sel of rule.chapter.removeSelectors) {
    try {
      for (const bad of Array.from(container.querySelectorAll(sel))) {
        bad.remove();
      }
    } catch {
      // 忽略无效选择器
    }
  }

  const noiseRegexes = buildNoiseRegexes(rule.chapter.noiseLinePatterns);
  const rawLines = extractLinesFromContainer(container);
  const normTitle = title ? normalizeTitleForCompare(title) : '';

  const paragraphs = rawLines.filter((line, idx) => {
    if (line.length < 1) return false;
    // 跳过重复的章节标题（特别是正文前几行，可能带全半角括号或中文/阿拉伯数字差异、或（第N页）/（1/3））
    if (title && line === title) return false;
    if (normTitle && idx < 3) {
      const normLine = normalizeTitleForCompare(line);
      if (normLine === normTitle) return false;
      if (/(?:第\s*\d+\s*页|[（(]\s*\d+\s*\/\s*\d+\s*[）)])/.test(line) && normLine.startsWith(normTitle)) {
        return false;
      }
    }
    return !noiseRegexes.some((re) => re.test(line));
  });

  return { title, paragraphs, nextPageUrl };
}

const COMIC_IMG_NOISE_RE =
  /(?:logo|icon|avatar|favicon|qrcode|wechat|weixin|alipay|loading|blank|spacer|placeholder|pixel|1x1|banner|ad[_-]|\/ads?\/|badge|emoji)/i;

const COMIC_APP_PLACEHOLDER_PATTERNS: RegExp[] = [
  /\/scomic\/meishaonianbangjiashijian-aojianyixi2\/0\/2-df6a\/1\.jpg/i,
  /(?:download[_-]?app|app[_-]?only|use[_-]?app|app[_-]?qrcode|qr[_-]?code)[^/]*\.(?:jpg|jpeg|png|webp)/i,
];

export function isComicAppPlaceholderUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  return COMIC_APP_PLACEHOLDER_PATTERNS.some((re) => re.test(rawUrl));
}

const COMIC_DEFAULT_ATTRS = [
  'data-original',
  'data-src',
  'data-lazy-src',
  'data-echo',
  'data-url',
  'data-img',
  'original',
  'file',
  'src',
];

function isValidComicImgUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:')) {
    // 跳过常见 1x1 占位 gif / 极短 data url
    if (/^data:image\/gif/i.test(trimmed) && trimmed.length < 200) return false;
    return false;
  }
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (COMIC_IMG_NOISE_RE.test(trimmed)) return false;
  return true;
}

function extractUrlFromImgElement(img: Element, attrs: string[], baseUrl: string): string | undefined {
  for (const attr of attrs) {
    const raw = img.getAttribute(attr)?.trim();
    if (!raw) continue;
    // 支持 srcset 取首项
    const candidate = attr === 'srcset' ? raw.split(',')[0].trim().split(/\s+/)[0] : raw;
    if (!candidate || /^data:/i.test(candidate)) continue;
    const resolved = resolveUrl(candidate, baseUrl);
    if (resolved && isValidComicImgUrl(resolved)) {
      return resolved;
    }
  }
  return undefined;
}

function extractComicUrlsFromScripts(doc: Document, baseUrl: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const urlRe = /["'`]((?:https?:)?\/\/[^"'`\s<>]+\.(?:jpg|jpeg|png|webp|avif)(?:\?[^"'`\s<>]*)?)["'`]/gi;
  const relRe = /["'`](\/[^"'`\s<>]+\.(?:jpg|jpeg|png|webp|avif)(?:\?[^"'`\s<>]*)?)["'`]/gi;

  for (const script of Array.from(doc.querySelectorAll('script'))) {
    const text = script.textContent || '';
    if (text.length < 20) continue;
    let m: RegExpExecArray | null;
    urlRe.lastIndex = 0;
    while ((m = urlRe.exec(text)) !== null) {
      const candidate = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
      const resolved = resolveUrl(candidate.replace(/\\\//g, '/'), baseUrl);
      if (resolved && isValidComicImgUrl(resolved) && !seen.has(resolved)) {
        seen.add(resolved);
        out.push(resolved);
      }
    }
    if (out.length === 0) {
      relRe.lastIndex = 0;
      while ((m = relRe.exec(text)) !== null) {
        const resolved = resolveUrl(m[1].replace(/\\\//g, '/'), baseUrl);
        if (resolved && isValidComicImgUrl(resolved) && !seen.has(resolved)) {
          seen.add(resolved);
          out.push(resolved);
        }
      }
    }
  }
  return out;
}

export function parseComicChapterPage(
  html: string,
  baseUrl: string,
  rule: SiteRule,
  knownChapterUrls?: Set<string>
): ParsedComicChapterPage {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const title = getSelectorText(doc, rule.chapter.titleSelectors)
    .replace(/\s+/g, ' ')
    .trim();

  const nextPageUrl = findNextPageUrl(
    doc,
    baseUrl,
    rule.chapter.nextPageSelectors,
    rule.chapter.nextPageTextPattern,
    'chapter',
    knownChapterUrls
  );

  // 移除明显非正文区域，减少 Logo/二维码干扰
  for (const sel of rule.chapter.removeSelectors) {
    try {
      for (const bad of Array.from(doc.querySelectorAll(sel))) {
        if (bad.tagName.toLowerCase() === 'script') continue; // 保留 script 供后续回退扫描
        bad.remove();
      }
    } catch {
      // 忽略无效选择器
    }
  }

  const attrs =
    rule.chapter.imageAttrCandidates && rule.chapter.imageAttrCandidates.length > 0
      ? rule.chapter.imageAttrCandidates
      : COMIC_DEFAULT_ATTRS;

  const seen = new Set<string>();
  const imageUrls: string[] = [];
  let foundAppPlaceholder = false;
  const pushImg = (u?: string) => {
    if (!u) return;
    if (isComicAppPlaceholderUrl(u)) {
      foundAppPlaceholder = true;
      return;
    }
    if (seen.has(u)) return;
    seen.add(u);
    imageUrls.push(u);
  };

  // 1. 优先按 imageSelectors / contentSelectors 查找 <img> 与 <amp-img>
  const selectors = Array.from(
    new Set([...(rule.chapter.imageSelectors || []), ...(rule.chapter.contentSelectors || [])])
  );
  for (const sel of selectors) {
    let nodes: Element[] = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel));
    } catch {
      continue;
    }
    if (nodes.length === 0) continue;
    const before = imageUrls.length;
    const hadPlaceholderBefore = foundAppPlaceholder;
    for (const node of nodes) {
      const tag = node.tagName.toLowerCase();
      if (tag === 'img' || tag === 'amp-img') {
        pushImg(extractUrlFromImgElement(node, attrs, baseUrl));
      } else {
        for (const img of Array.from(node.querySelectorAll('img, amp-img'))) {
          pushImg(extractUrlFromImgElement(img, attrs, baseUrl));
        }
      }
    }
    if (imageUrls.length > before) break;
    if (foundAppPlaceholder && !hadPlaceholderBefore) break;
  }

  // 2. 若有效 DOM 图片少于 2 张且未判定为 APP 占位图，尝试从 <script> 内安全扫描图片数组 URL
  if (imageUrls.length < 2 && !foundAppPlaceholder) {
    for (const u of extractComicUrlsFromScripts(doc, baseUrl)) {
      pushImg(u);
    }
  }

  // 3. 若仍为空且未判定为 APP 占位图，回退扫描页面内所有剩余 <img> / <amp-img>（剔除推荐区与封面）
  if (imageUrls.length === 0 && !foundAppPlaceholder) {
    for (const img of Array.from(doc.querySelectorAll('img, amp-img'))) {
      if (img.closest('header, footer, nav, .logo, .ad, .ads, .qrcode, .recommend, .guess-like, .comics-card')) {
        continue;
      }
      const u = extractUrlFromImgElement(img, attrs, baseUrl);
      if (u && /\/cover\//i.test(u)) continue;
      pushImg(u);
    }
  }

  if (imageUrls.length === 0 && foundAppPlaceholder) {
    return { title, imageUrls: [], nextPageUrl, appOnlyPlaceholder: true };
  }

  return { title, imageUrls, nextPageUrl };
}
