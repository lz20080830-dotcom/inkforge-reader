import type { SiteRule } from '../types';

const DEFAULT_REMOVE_SELECTORS = [
  '.read_btn',
  '.word_read > h3',
  'script',
  'style',
  'noscript',
  'iframe',
  'ins',
  '.ads',
  '.ad',
  '.ad-box',
  '.bottem',
  '.bottem1',
  '.bottem2',
  '.page_chapter',
  '.prenext',
  '.readinline',
];

const DEFAULT_NOISE_PATTERNS = [
  '请记住本书首发域名',
  '天才一秒记住',
  '手机版阅读网址',
  '本章未完[，,。\\s]*请点击下一页',
  '点击下一页继续阅读',
  '上一章.*(章节目录|目录).*下一章',
  '上一页.*(章节目录|目录|书签).*下一(页|章)',
  '(上一章|上一页).*(保存书签|加入书签).*(下一章|下一页)',
  '^[\\s\\S]{0,60}[（(]第\\s*\\d+\\s*页[）)]\\s*$',
  '^[\\s\\S]{0,60}[（(]\\s*\\d+\\s*/\\s*\\d+\\s*[）)]\\s*$',
  '请收藏本站',
  '\\(本章完\\)',
  '（本章完）',
];

const DEFAULT_CATALOG_TITLE_SELECTORS = [
  "meta[property='og:novel:book_name']",
  "meta[property='og:title']",
  '.detail-box .info h1',
  '#info h1',
  'h1',
];

const DEFAULT_CATALOG_AUTHOR_SELECTORS = [
  "meta[property='og:novel:author']",
  '.detail-box .info .fix p',
  '#info p',
  '.author',
];

const DEFAULT_CATALOG_DESC_SELECTORS = [
  "meta[property='og:description']",
  '.detail-box .desc',
  '#intro',
  '.intro',
];

const DEFAULT_CATALOG_COVER_SELECTORS = [
  "meta[property='og:image']",
  '.detail-box .imgbox img',
  '#fmimg img',
];

const DEFAULT_TOC_NEXT_SELECTORS = [
  'a.btn-mulu',
  '.page_num a.y',
  'a.next',
  '.pagination a',
  'a',
];

const DEFAULT_CONTENT_NEXT_SELECTORS = [
  '.read_btn a',
  '#next_url',
  '#pb_next',
  'a.next',
  '.page_chapter a',
  'a',
];

const DEFAULT_CHAPTER_TITLE_SELECTORS = ['.word_read h3', '.bookname h1', '.chapter-title', 'h1'];
const DEFAULT_CHAPTER_LINK_FALLBACKS = ['#list dd a', '.section-list li a'];
const DEFAULT_CONTENT_FALLBACKS = ['.word_read', '#content', '#chaptercontent'];
const DEFAULT_COMIC_IMAGE_SELECTORS = [
  '.comicpage img',
  '#cp_img img',
  '.comic-contain img',
  '.reading-content img',
  '#comic_pic img',
  '.comic_chapter_content img',
  '.chapter-content img',
  '.mh_comicpic img',
  '.comic-img img',
  'article img',
  'main img',
];
const DEFAULT_COMIC_IMAGE_ATTRS = [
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

export type CompactCommunityRule = [
  id: string,
  name: string,
  hostPattern: string,
  chapterLinks: string[],
  contentSels: string[],
  titleSels?: string[],
  authorSels?: string[],
  descSels?: string[],
  coverSels?: string[],
  tocNext?: string[],
  contentNext?: string[],
  extraNoise?: string[],
];

function dedupe(arr: string[]): string[] {
  return Array.from(new Set(arr.filter(Boolean)));
}

/** 剥离正文选择器末尾多余的 p / > p，防止 querySelector 只提取首段 */
export function normalizeContentSelector(sel: string): string {
  const s = sel.trim();
  const stripped = s.replace(/\s*(?:>\s*)?p$/i, '').trim();
  return stripped || s;
}

export function expandCompactRule(tuple: CompactCommunityRule): SiteRule {
  const [
    id,
    name,
    hostPattern,
    chapterLinks,
    contentSels,
    titleSels,
    authorSels,
    descSels,
    coverSels,
    tocNext,
    contentNext,
    extraNoise,
  ] = tuple;

  const cleanedContentSels = dedupe(
    (contentSels || []).map(normalizeContentSelector).filter(Boolean)
  );

  return {
    id,
    name,
    enabled: true,
    priority: 70,
    hostPatterns: [hostPattern],
    encoding: 'auto',
    catalog: {
      titleSelectors: dedupe([...(titleSels || []), ...DEFAULT_CATALOG_TITLE_SELECTORS]),
      authorSelectors: dedupe([...(authorSels || []), ...DEFAULT_CATALOG_AUTHOR_SELECTORS]),
      descriptionSelectors: dedupe([...(descSels || []), ...DEFAULT_CATALOG_DESC_SELECTORS]),
      coverSelectors: dedupe([...(coverSels || []), ...DEFAULT_CATALOG_COVER_SELECTORS]),
      chapterLinkSelectors: dedupe([...(chapterLinks || []), ...DEFAULT_CHAPTER_LINK_FALLBACKS]),
      skipLatestSectionBeforeSecondDt: true,
      nextPageSelectors: dedupe([...(tocNext || []), ...DEFAULT_TOC_NEXT_SELECTORS]),
      nextPageTextPattern: '(^\\s*(下一页|下页|next|›|»)\\s*$|查看更多章节)',
    },
    chapter: {
      titleSelectors: DEFAULT_CHAPTER_TITLE_SELECTORS,
      contentSelectors: dedupe([...cleanedContentSels, ...DEFAULT_CONTENT_FALLBACKS]),
      removeSelectors: DEFAULT_REMOVE_SELECTORS,
      nextPageSelectors: dedupe([...(contentNext || []), ...DEFAULT_CONTENT_NEXT_SELECTORS]),
      nextPageTextPattern: '(下一页|下页|下一节|继续阅读|next\\s*page)',
      noiseLinePatterns: dedupe([...(extraNoise || []), ...DEFAULT_NOISE_PATTERNS]),
    },
  };
}

function isValidCssSelector(sel: string): boolean {
  const s = sel.trim();
  if (!s || s.length > 160) return false;
  if (/[{}<>`]|@js|\$\./i.test(s)) return false;
  if (typeof document !== 'undefined') {
    try {
      document.createDocumentFragment().querySelector(s);
      return true;
    } catch {
      return false;
    }
  }
  // 非浏览器环境基础语法校验
  return /^[a-zA-Z0-9\s.#\[\]='":\-_*>+~,()^$|\\]+$/.test(s);
}

function escapeRegexHost(host: string): string {
  return host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractHostPattern(sourceUrl: string): { host: string; pattern: string } | null {
  const trimmed = String(sourceUrl || '').trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  // 去掉 Legado 末尾附带的 ,{"headers":...} 或 #备注
  candidate = candidate.split(',')[0].split('#')[0].trim();
  try {
    const u = new URL(candidate);
    const hostname = u.hostname.toLowerCase();
    if (!hostname || !hostname.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
      return null;
    }
    const bare = hostname.replace(/^(www|m|wap|api)\./i, '');
    return { host: bare, pattern: escapeRegexHost(bare) };
  } catch {
    return null;
  }
}

function isScriptOrJsonOnlyRule(raw: unknown): boolean {
  if (typeof raw !== 'string') return true;
  const s = raw.trim();
  if (!s) return true;
  if (/^(@js:|<js>|@json:|@xpath:|@regex:|:)/i.test(s)) return true;
  if (/^\$/.test(s) && !s.includes('@')) return true;
  if (/java\.(ajax|get|put|base64|createSymmetricCrypto)/i.test(s)) return true;
  return false;
}

function convertSingleLegadoSegment(seg: string): string | null {
  let s = seg.trim();
  if (!s) return null;
  if (/^(text|html|textNodes|ownText|href|src|content|all|value|alt|title|data-[\w-]+)$/i.test(s)) {
    return null;
  }
  if (/^(text|html|ownText)\./i.test(s)) return null;
  if (/^children$/i.test(s)) return null;

  // 去除 Legado 索引下标 (.0, .-1, !0, [0:3])
  s = s.replace(/!\-?\d+(?::\-?\d+)*/g, '');
  s = s.replace(/\[\-?\d+(?::\-?\d+)*(?:,\-?\d+)*\]/g, '');
  s = s.replace(/\.\-?\d+$/g, '');

  // class.foo bar -> .foo.bar
  if (/^class\./i.test(s)) {
    const cls = s.slice(6).trim().split(/\s+/).filter(Boolean);
    return cls.length > 0 ? cls.map((c) => `.${c.replace(/^\.+/, '')}`).join('') : null;
  }
  // id.foo -> #foo
  if (/^id\./i.test(s)) {
    const id = s.slice(3).trim().split(/\s+/)[0];
    return id ? `#${id.replace(/^#+/, '')}` : null;
  }
  // tag.div -> div
  if (/^tag\./i.test(s)) {
    const tag = s.slice(4).trim().split(/\s+/)[0];
    return tag || null;
  }
  // @css: 或 css:
  s = s.replace(/^@?css:/i, '').trim();
  if (!s) return null;
  // 去掉 .0 类似的中间索引如 li.0
  s = s.replace(/(\b[a-z0-9_-]+)\.\-?\d+(?=\s|$|>)/gi, '$1');
  if (s.includes('@') || s.includes('{{') || s.includes('}}')) return null;
  return s;
}

export function legadoToCssSelectors(ruleStr?: string): string[] {
  if (!ruleStr || typeof ruleStr !== 'string') return [];
  if (isScriptOrJsonOnlyRule(ruleStr)) return [];

  const mainPart = ruleStr
    .replace(/<js>[\s\S]*?<\/js>/gi, '')
    .split(/@js:/i)[0]
    .trim();
  if (!mainPart) return [];

  const out: string[] = [];
  const seen = new Set<string>();
  const branches = mainPart.split(/\|\||&&/);
  for (const branch of branches) {
    const cleaned = branch.split('##')[0].trim();
    if (!cleaned || /^(@json:|@xpath:|\$)/i.test(cleaned)) continue;

    // 处理 @ 串联层级，如 #list@tag.dd@tag.a@href
    const parts = cleaned.split('@').map(convertSingleLegadoSegment).filter((x): x is string => Boolean(x));
    if (parts.length === 0) continue;
    const selector = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!seen.has(selector) && isValidCssSelector(selector)) {
      seen.add(selector);
      out.push(selector);
    }
  }
  return out;
}

function extractNoiseFromReplaceRegex(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed || /@js:|<js>/i.test(trimmed)) return [];
  const parts = trimmed.split('##');
  if (parts.length < 2) return [];
  const pattern = parts[1].trim();
  if (!pattern || pattern.length < 3 || pattern.length > 120) return [];
  try {
    new RegExp(pattern, 'i');
    return [pattern];
  } catch {
    return [];
  }
}

function isNativeSiteRule(raw: unknown): raw is SiteRule {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  return Boolean(
    typeof r.id === 'string' &&
      r.id.trim() &&
      typeof r.name === 'string' &&
      r.name.trim() &&
      r.catalog &&
      typeof r.catalog === 'object' &&
      r.chapter &&
      typeof r.chapter === 'object' &&
      Array.isArray(r.hostPatterns)
  );
}

function simpleHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function convertLegadoRule(raw: unknown): SiteRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, any>;
  if (!s.bookSourceUrl || !s.ruleToc || !s.ruleContent) return null;
  // 支持小说文本源（0 = 文本）与漫画源（2 = 图片）
  const sourceTypeNum = s.bookSourceType === undefined ? 0 : Number(s.bookSourceType);
  if (sourceTypeNum !== 0 && sourceTypeNum !== 2) return null;
  const isComic = sourceTypeNum === 2;
  if (s.enabled === false) return null;

  const hostInfo = extractHostPattern(s.bookSourceUrl);
  if (!hostInfo) return null;

  const toc = s.ruleToc || {};
  const content = s.ruleContent || {};
  const info = s.ruleBookInfo || {};

  // 过滤纯动态脚本/JSON 接口源
  if (isScriptOrJsonOnlyRule(content.content) || isScriptOrJsonOnlyRule(toc.chapterList)) {
    return null;
  }

  const rawChapterLinks = legadoToCssSelectors(toc.chapterList);
  const rawContentParsed = legadoToCssSelectors(content.content);
  const rawContentSels = isComic
    ? dedupe(rawContentParsed)
    : dedupe(rawContentParsed.map(normalizeContentSelector));
  if (rawChapterLinks.length === 0 || rawContentSels.length === 0) {
    return null;
  }

  const comicImageSels = isComic
    ? dedupe([
        ...rawContentSels.map((sel) => (/\bimg\b/i.test(sel) ? sel : `${sel} img`)),
        ...DEFAULT_COMIC_IMAGE_SELECTORS,
      ])
    : undefined;

  // 若 chapterList 选择的是 li/dd 容器而非 a，则自动追加 a 兜底
  const chapterLinkSelectors = rawChapterLinks.map((sel) =>
    /\ba\b\s*$/i.test(sel) ? sel : `${sel} a`
  );
  // 同时保留原始选择器
  for (const orig of rawChapterLinks) {
    if (!chapterLinkSelectors.includes(orig)) chapterLinkSelectors.push(orig);
  }

  const titleSelectors = [
    ...legadoToCssSelectors(info.name),
    ...DEFAULT_CATALOG_TITLE_SELECTORS,
  ];
  const authorSelectors = [
    ...legadoToCssSelectors(info.author),
    ...DEFAULT_CATALOG_AUTHOR_SELECTORS,
  ];
  const descriptionSelectors = [
    ...legadoToCssSelectors(info.intro),
    ...DEFAULT_CATALOG_DESC_SELECTORS,
  ];
  const coverSelectors = [
    ...legadoToCssSelectors(info.coverUrl),
    ...DEFAULT_CATALOG_COVER_SELECTORS,
  ];
  const tocNextSelectors = [
    ...legadoToCssSelectors(toc.nextTocUrl),
    ...DEFAULT_TOC_NEXT_SELECTORS,
  ];
  const contentNextSelectors = [
    ...legadoToCssSelectors(content.nextContentUrl),
    ...DEFAULT_CONTENT_NEXT_SELECTORS,
  ];

  const noiseLines = dedupe([
    ...extractNoiseFromReplaceRegex(content.replaceRegex),
    ...DEFAULT_NOISE_PATTERNS,
  ]);

  const rawName = String(s.bookSourceName || hostInfo.host)
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 60);

  // 一并提取可用的阅读 searchUrl + ruleSearch 搜索配置
  let searchCfg: SiteRule['search'] | undefined;
  const rs = s.ruleSearch;
  if (typeof s.searchUrl === 'string' && rs && typeof rs === 'object') {
    const cleanedSearchUrl = s.searchUrl
      .trim()
      .replace(/^\{\{cookie\.removeCookie\([^}]*\)\}\}\s*/i, '')
      .trim();
    const bl = typeof rs.bookList === 'string' ? rs.bookList.trim() : '';
    const nm = typeof rs.name === 'string' ? rs.name.trim() : '';
    const bu = typeof rs.bookUrl === 'string' ? rs.bookUrl.trim() : '';
    const hasScript = (val: string) => /@js:|<js>|@json:|@xpath:|java\.|\$\./i.test(val);
    if (
      cleanedSearchUrl &&
      cleanedSearchUrl !== '#' &&
      /\{\{?key\}?\}/i.test(cleanedSearchUrl) &&
      bl &&
      nm &&
      bu &&
      !hasScript(`${cleanedSearchUrl}\n${bl}\n${nm}\n${bu}`)
    ) {
      let baseOrigin = `https://${hostInfo.host}`;
      try {
        const rawBase = String(s.bookSourceUrl).split(',')[0].split('#')[0].trim();
        const u = new URL(/^https?:\/\//i.test(rawBase) ? rawBase : `https://${rawBase}`);
        baseOrigin = u.origin;
      } catch {
        // 保留默认 https origin
      }
      const opt = (v: unknown) => (typeof v === 'string' && v.trim() && !hasScript(v) ? v.trim() : undefined);
      searchCfg = {
        baseUrl: baseOrigin,
        searchUrl: cleanedSearchUrl,
        bookList: bl,
        name: nm,
        author: opt(rs.author),
        bookUrl: bu,
        coverUrl: opt(rs.coverUrl),
        intro: opt(rs.intro),
        lastChapter: opt(rs.lastChapter),
      };
    }
  }

  return {
    id: `${isComic ? 'comic' : 'legado'}-${simpleHash(hostInfo.host)}`,
    name: rawName || hostInfo.host,
    kind: isComic ? 'comic' : 'novel',
    enabled: true,
    priority: isComic ? 75 : 70,
    hostPatterns: [hostInfo.pattern],
    encoding: 'auto',
    ...(searchCfg ? { search: searchCfg } : {}),
    catalog: {
      titleSelectors: dedupe(titleSelectors),
      authorSelectors: dedupe(authorSelectors),
      descriptionSelectors: dedupe(descriptionSelectors),
      coverSelectors: dedupe(coverSelectors),
      chapterLinkSelectors: dedupe([...chapterLinkSelectors, ...DEFAULT_CHAPTER_LINK_FALLBACKS]),
      skipLatestSectionBeforeSecondDt: !isComic,
      nextPageSelectors: dedupe(tocNextSelectors),
      nextPageTextPattern: '(^\\s*(下一页|下页|next|›|»)\\s*$|查看更多章节)',
    },
    chapter: {
      titleSelectors: DEFAULT_CHAPTER_TITLE_SELECTORS,
      contentSelectors: dedupe([
        ...rawContentSels,
        ...(isComic ? ['.comicpage', '#cp_img', '.comic-contain', 'article', 'main'] : DEFAULT_CONTENT_FALLBACKS),
      ]),
      ...(isComic
        ? {
            imageSelectors: comicImageSels,
            imageAttrCandidates: DEFAULT_COMIC_IMAGE_ATTRS,
          }
        : {}),
      removeSelectors: DEFAULT_REMOVE_SELECTORS,
      nextPageSelectors: dedupe(contentNextSelectors),
      nextPageTextPattern: '(下一页|下页|下一节|继续阅读|next\\s*page)',
      noiseLinePatterns: isComic ? [] : noiseLines,
    },
  };
}

export function parseImportedRules(input: unknown): {
  rules: SiteRule[];
  skipped: number;
  format: 'inkforge' | 'legado' | 'mixed';
} {
  const arr = Array.isArray(input) ? input : input ? [input] : [];
  const rules: SiteRule[] = [];
  const seenIds = new Set<string>();
  let skipped = 0;
  let nativeCount = 0;
  let legadoCount = 0;

  for (const item of arr) {
    if (isNativeSiteRule(item)) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        rules.push(item);
        nativeCount++;
      }
      continue;
    }
    const converted = convertLegadoRule(item);
    if (converted) {
      if (!seenIds.has(converted.id)) {
        seenIds.add(converted.id);
        rules.push(converted);
        legadoCount++;
      }
    } else {
      skipped++;
    }
  }

  const format =
    nativeCount > 0 && legadoCount > 0 ? 'mixed' : legadoCount > 0 ? 'legado' : 'inkforge';
  return { rules, skipped, format };
}
