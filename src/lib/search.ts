import rawSearchRules from '../../rules/search-rules.json';
import { fetchHtml } from './fetcher';
import { loadCustomRules } from './rules';
import type {
  AggregatedSearchBook,
  EncodingOption,
  SearchBookSourceHit,
  SearchRuleConfig,
  SourceKind,
} from '../types';

export type CompactSearchRule = [
  ruleId: string,
  name: string,
  kind: SourceKind,
  baseUrl: string,
  searchUrl: string,
  bookList: string,
  nameSel: string,
  authorSel?: string,
  bookUrlSel?: string,
  coverSel?: string,
  introSel?: string,
  lastChapterSel?: string,
];

export interface SearchableSource extends SearchRuleConfig {
  ruleId: string;
  ruleName: string;
  kind: SourceKind;
  isCustom?: boolean;
}

export interface BuiltSearchRequest {
  url: string;
  method: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  encoding: EncodingOption;
  referer: string;
  headers?: Record<string, string>;
  skipCookies?: boolean;
}

const BUILTIN_SEARCH_SOURCES: SearchableSource[] = (
  rawSearchRules as unknown as CompactSearchRule[]
)
  .filter((t) => Array.isArray(t) && t.length >= 9 && t[8])
  .map((t) => ({
    ruleId: t[0],
    ruleName: t[1],
    kind: t[2] === 'comic' ? 'comic' : 'novel',
    baseUrl: t[3],
    searchUrl: t[4],
    bookList: t[5],
    name: t[6],
    author: t[7] || undefined,
    bookUrl: t[8]!,
    coverUrl: t[9] || undefined,
    intro: t[10] || undefined,
    lastChapter: t[11] || undefined,
  }));

export function getSearchableSources(filter: 'all' | SourceKind = 'all'): SearchableSource[] {
  const customSources: SearchableSource[] = [];
  const seenIds = new Set<string>();

  // 用户自定义/新导入带 search 配置的书源优先排在最前
  for (const r of loadCustomRules()) {
    if (!r.enabled || !r.search || !r.search.searchUrl || !r.search.bookList || !r.search.bookUrl) {
      continue;
    }
    const kind: SourceKind = r.kind === 'comic' ? 'comic' : 'novel';
    if (filter !== 'all' && kind !== filter) continue;
    seenIds.add(r.id);
    customSources.push({
      ruleId: r.id,
      ruleName: r.name,
      kind,
      isCustom: true,
      ...r.search,
    });
  }

  const builtins = BUILTIN_SEARCH_SOURCES.filter(
    (s) => !seenIds.has(s.ruleId) && (filter === 'all' || s.kind === filter)
  );
  return [...customSources, ...builtins];
}

export function getSearchableCount(): { all: number; novel: number; comic: number } {
  const all = getSearchableSources('all');
  let novel = 0;
  let comic = 0;
  for (const s of all) {
    if (s.kind === 'comic') comic++;
    else novel++;
  }
  return { all: all.length, novel, comic };
}

function parseLooseJsonOptions(raw: string): Record<string, any> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    // 兼容阅读常见单引号、尾逗号与换行 JSON
    try {
      const normalized = trimmed
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, inner: string) =>
          `"${inner.replace(/"/g, '\\"')}"`
        );
      return JSON.parse(normalized);
    } catch {
      const out: Record<string, any> = {};
      const methodM = trimmed.match(/["']?method["']?\s*:\s*["'](post|get)["']/i);
      if (methodM) out.method = methodM[1].toUpperCase();
      const bodyM = trimmed.match(/["']?body["']?\s*:\s*["']([^"']+)["']/i);
      if (bodyM) out.body = bodyM[1];
      const csM = trimmed.match(/["']?charset["']?\s*:\s*["']([^"']+)["']/i);
      if (csM) out.charset = csM[1];
      return out;
    }
  }
}

function resolveSearchUrlWithPlaceholder(rawUrl: string, baseUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  // 防止 new URL 把 {{gbk:...}} 编码成 %7B%7Bgbk:...%7D%7D
  const safeToken = '__INKFORGE_GBK_TOKEN__';
  const placeholders: string[] = [];
  const masked = trimmed.replace(/\{\{gbk:[\s\S]*?\}\}/g, (m) => {
    placeholders.push(m);
    return `${safeToken}${placeholders.length - 1}__`;
  });
  let resolved = masked;
  try {
    resolved = new URL(masked, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
  } catch {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    resolved = `${cleanBase}/${masked.replace(/^\/+/, '')}`;
  }
  return resolved.replace(new RegExp(`${safeToken}(\\d+)__`, 'g'), (_, i: string) => placeholders[Number(i)] || '');
}

/**
 * 忠实解析《阅读 (Legado)》searchUrl 模板
 * 支持：cookie.removeCookie 剥离、<p1,p2> 分页条件、,{method,body,charset}、{{key}}/{{page}} 及 GBK 占位符
 */
export function buildLegadoSearchRequest(
  baseUrl: string,
  searchUrlTemplate: string,
  keyword: string,
  page = 1
): BuiltSearchRequest {
  const skipCookies = /\{\{cookie\.removeCookie\(/i.test(searchUrlTemplate);
  let raw = searchUrlTemplate
    .trim()
    .replace(/^\{\{cookie\.removeCookie\([^}]*\)\}\}\s*/i, '')
    .trim();

  // 分离 URL 主体与 ,{options}
  let urlPart = raw;
  let optPart = '';
  const optIdx = raw.search(/,\s*\{/);
  if (optIdx >= 0) {
    urlPart = raw.slice(0, optIdx).trim();
    optPart = raw.slice(optIdx + 1).trim();
  }

  const opts = optPart ? parseLooseJsonOptions(optPart) : {};
  const method: 'GET' | 'POST' =
    typeof opts.method === 'string' && opts.method.trim().toUpperCase() === 'POST'
      ? 'POST'
      : 'GET';
  const charsetRaw = String(opts.charset || '').trim().toLowerCase();
  const useGbk = /gb(k|2312|18030)|cp936/i.test(charsetRaw);
  const encodedKey = useGbk ? `{{gbk:${keyword}}}` : encodeURIComponent(keyword);

  // 处理 Legado <第1页内容,第2页及以上内容> 分页语法
  const applyPageTemplate = (tpl: string) =>
    tpl
      .replace(/<([^>,]*),([^>]*)>/g, (_, p1: string, p2: string) => (page <= 1 ? p1 : p2))
      .replace(/\{\{?key\}?\}/gi, encodedKey)
      .replace(/\{\{?page\}?\}/gi, String(page));

  const finalUrl = resolveSearchUrlWithPlaceholder(applyPageTemplate(urlPart), baseUrl);

  let body: string | undefined;
  let contentType: string | undefined;
  if (method === 'POST' && opts.body !== undefined) {
    body =
      typeof opts.body === 'string'
        ? applyPageTemplate(opts.body)
        : JSON.stringify(opts.body);
    contentType =
      typeof opts.headers === 'object' && opts.headers?.['Content-Type']
        ? String(opts.headers['Content-Type'])
        : body.trim().startsWith('{')
          ? 'application/json; charset=utf-8'
          : 'application/x-www-form-urlencoded';
  }

  let headers: Record<string, string> | undefined;
  if (opts.headers && typeof opts.headers === 'object') {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers as Record<string, unknown>)) {
      if (typeof v === 'string' && k.trim()) {
        cleanHeaders[k.trim()] = v;
      }
    }
    if (Object.keys(cleanHeaders).length > 0) {
      headers = cleanHeaders;
    }
  }

  return {
    url: finalUrl,
    method,
    body,
    contentType,
    encoding: useGbk ? 'gb18030' : 'auto',
    referer: baseUrl,
    headers,
    skipCookies,
  };
}

function parseSegSelectorAndIndex(rawSeg: string): { css: string; index?: number } {
  let s = rawSeg.trim().replace(/^@?css:/i, '').trim();
  if (!s) return { css: '' };

  let index: number | undefined;
  // [0] / [-1]
  const bracketIdx = s.match(/\[(-?\d+)\]\s*$/);
  if (bracketIdx) {
    index = parseInt(bracketIdx[1], 10);
    s = s.slice(0, bracketIdx.index).trim();
  }
  // class.foo bar -> .foo.bar
  if (/^class\./i.test(s)) {
    const rest = s.slice(6).trim();
    const dotIdx = rest.match(/\.(-?\d+)$/);
    if (dotIdx && index === undefined) {
      index = parseInt(dotIdx[1], 10);
      const cls = rest.slice(0, dotIdx.index).trim().split(/\s+/).filter(Boolean);
      return { css: cls.map((c) => `.${c.replace(/^\.+/, '')}`).join(''), index };
    }
    const cls = rest.split(/\s+/).filter(Boolean);
    return { css: cls.map((c) => `.${c.replace(/^\.+/, '')}`).join(''), index };
  }
  // id.foo -> #foo
  if (/^id\./i.test(s)) {
    const rest = s.slice(3).trim();
    const dotIdx = rest.match(/\.(-?\d+)$/);
    if (dotIdx && index === undefined) {
      index = parseInt(dotIdx[1], 10);
      const id = rest.slice(0, dotIdx.index).trim();
      return { css: id ? `#${id.replace(/^#+/, '')}` : '', index };
    }
    return { css: rest ? `#${rest.replace(/^#+/, '')}` : '', index };
  }
  // tag.a.0 / a.1 / div.-1
  const tailNum = s.match(/^(.+?)\.(-?\d+)$/);
  if (tailNum && !/\.\d+$/.test(tailNum[1])) {
    if (index === undefined) index = parseInt(tailNum[2], 10);
    s = tailNum[1].trim();
  }
  if (/^tag\./i.test(s)) {
    s = s.slice(4).trim();
  }
  return { css: s, index };
}

function queryLegadoElements(root: Element | Document, expr: string): Element[] {
  const cleaned = expr.split('##')[0].trim().replace(/^@?css:/i, '').trim();
  if (!cleaned) return [];
  const branches = cleaned.split(/\|\|/);
  for (const branch of branches) {
    const segs = branch
      .trim()
      .split('@')
      .map((p) => p.trim())
      .filter(
        (p) =>
          p &&
          !/^(text|html|textNodes|ownText|all|href|src|title|alt|content|value|data-[\w-]+)$/i.test(p)
      );
    if (segs.length === 0) continue;

    let current: Element[] = [root as Element];
    let failed = false;
    for (const seg of segs) {
      const { css, index } = parseSegSelectorAndIndex(seg);
      if (!css) continue;
      const next: Element[] = [];
      for (const node of current) {
        try {
          const found = Array.from(node.querySelectorAll(css));
          if (index !== undefined) {
            const realIdx = index < 0 ? found.length + index : index;
            if (realIdx >= 0 && realIdx < found.length) {
              next.push(found[realIdx]);
            }
          } else {
            next.push(...found);
          }
        } catch {
          failed = true;
          break;
        }
      }
      if (failed) break;
      current = next;
      if (current.length === 0) break;
    }
    if (!failed && current.length > 0 && current[0] !== (root as Element)) {
      return current;
    }
  }
  return [];
}

function extractLegadoField(root: Element, ruleStr?: string): string {
  if (!ruleStr || !ruleStr.trim()) return '';
  const branches = ruleStr.split(/\|\|/);
  for (const branch of branches) {
    const hashParts = branch.split('##');
    const expr = hashParts[0].trim();
    const regexPat = hashParts[1]?.trim();
    const replacement = hashParts[2] ?? '';
    if (!expr) continue;

    const segs = expr
      .split('@')
      .map((p) => p.trim())
      .filter(Boolean);
    if (segs.length === 0) continue;

    const last = segs[segs.length - 1];
    let attrMode = 'text';
    let elemSegs = segs;
    if (/^(text|html|textNodes|ownText|all|href|src|title|alt|content|value|data-[\w-]+)$/i.test(last)) {
      attrMode = last.toLowerCase();
      elemSegs = segs.slice(0, -1);
    }

    let targets: Element[] = [root];
    if (elemSegs.length > 0) {
      let failed = false;
      for (const seg of elemSegs) {
        const { css, index } = parseSegSelectorAndIndex(seg);
        if (!css) continue;
        const next: Element[] = [];
        for (const node of targets) {
          try {
            const found = Array.from(node.querySelectorAll(css));
            if (index !== undefined) {
              const realIdx = index < 0 ? found.length + index : index;
              if (realIdx >= 0 && realIdx < found.length) next.push(found[realIdx]);
            } else {
              next.push(...found);
            }
          } catch {
            failed = true;
            break;
          }
        }
        if (failed) {
          targets = [];
          break;
        }
        targets = next;
        if (targets.length === 0) break;
      }
    }

    if (targets.length === 0) continue;
    const el = targets[0];
    let value = '';
    if (attrMode === 'href' || attrMode === 'src' || attrMode === 'title' || attrMode === 'alt' || attrMode === 'content' || attrMode === 'value' || attrMode.startsWith('data-')) {
      value =
        el.getAttribute(attrMode) ||
        (attrMode === 'src' ? el.getAttribute('data-original') || el.getAttribute('data-src') : '') ||
        '';
    } else if (attrMode === 'owntext') {
      value = Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent || '')
        .join(' ');
    } else {
      value = el.textContent || '';
    }
    value = value.replace(/\s+/g, ' ').trim();

    if (value && regexPat) {
      try {
        value = value.replace(new RegExp(regexPat, 'gi'), replacement).replace(/\s+/g, ' ').trim();
      } catch {
        // 忽略无效正则
      }
    }
    if (value) return value;
  }
  return '';
}

function resolveAbsUrl(raw: string, baseUrl: string): string {
  const t = raw.trim();
  if (!t || t.startsWith('javascript:') || t === '#') return '';
  try {
    return new URL(t, baseUrl).toString();
  } catch {
    return '';
  }
}

export function parseLegadoSearchHtml(
  html: string,
  baseUrl: string,
  source: Pick<
    SearchableSource,
    'ruleId' | 'ruleName' | 'kind' | 'bookList' | 'name' | 'author' | 'bookUrl' | 'coverUrl' | 'intro' | 'lastChapter'
  >
): SearchBookSourceHit[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const items = queryLegadoElements(doc, source.bookList);
  const hits: SearchBookSourceHit[] = [];
  const seenUrls = new Set<string>();

  for (const el of items.slice(0, 30)) {
    const rawName = extractLegadoField(el, source.name);
    const rawBookUrl = extractLegadoField(el, source.bookUrl);
    if (!rawName || !rawBookUrl) continue;
    const bookUrl = resolveAbsUrl(rawBookUrl, baseUrl);
    if (!bookUrl || seenUrls.has(bookUrl)) continue;
    seenUrls.add(bookUrl);

    const rawAuthor = extractLegadoField(el, source.author)
      .replace(/^(作\s*者|著|author)\s*[:：]?\s*/i, '')
      .trim();
    const rawCover = extractLegadoField(el, source.coverUrl);
    const coverUrl = rawCover ? resolveAbsUrl(rawCover, baseUrl) || undefined : undefined;
    const intro = extractLegadoField(el, source.intro).slice(0, 140) || undefined;
    const lastChapter = extractLegadoField(el, source.lastChapter).slice(0, 80) || undefined;

    hits.push({
      ruleId: source.ruleId,
      ruleName: source.ruleName,
      kind: source.kind,
      bookUrl,
      name: rawName.replace(/^《|》$/g, '').trim(),
      author: rawAuthor || '佚名',
      coverUrl,
      intro,
      lastChapter,
    });
  }

  return hits;
}

function normKeyPart(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s《》「」『』（）()\[\]【】·\-_—:：]/g, '');
}

export function aggregateSearchHits(
  hits: SearchBookSourceHit[],
  keyword: string
): AggregatedSearchBook[] {
  const map = new Map<string, AggregatedSearchBook>();
  const normKw = normKeyPart(keyword);

  for (const hit of hits) {
    const nName = normKeyPart(hit.name);
    const nAuthor = hit.author && hit.author !== '佚名' ? normKeyPart(hit.author) : '';
    const key = `${hit.kind}:${nName}:${nAuthor}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        name: hit.name,
        author: hit.author || '佚名',
        kind: hit.kind,
        coverUrl: hit.coverUrl,
        intro: hit.intro,
        lastChapter: hit.lastChapter,
        sources: [hit],
      });
    } else {
      const dup = existing.sources.some(
        (s) => s.ruleId === hit.ruleId && s.bookUrl === hit.bookUrl
      );
      if (!dup) existing.sources.push(hit);
      if (!existing.coverUrl && hit.coverUrl) existing.coverUrl = hit.coverUrl;
      if ((!existing.intro || existing.intro.length < 15) && hit.intro) existing.intro = hit.intro;
      if (!existing.lastChapter && hit.lastChapter) existing.lastChapter = hit.lastChapter;
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const aExact = normKeyPart(a.name) === normKw ? 1 : 0;
    const bExact = normKeyPart(b.name) === normKw ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;

    const aContains = normKeyPart(a.name).includes(normKw) ? 1 : 0;
    const bContains = normKeyPart(b.name).includes(normKw) ? 1 : 0;
    if (aContains !== bContains) return bContains - aContains;

    const sDiff = b.sources.length - a.sources.length;
    if (sDiff !== 0) return sDiff;

    return (b.coverUrl ? 1 : 0) - (a.coverUrl ? 1 : 0);
  });
}

export async function searchBooksAcrossSources(
  keyword: string,
  options: {
    filter?: 'all' | SourceKind;
    offset?: number;
    batchSize?: number;
    concurrency?: number;
    delayMs?: number;
    getConcurrency?: () => number;
    getDelayMs?: () => number;
    timeoutMs?: number;
    initialHits?: SearchBookSourceHit[];
    signal?: AbortSignal;
    isPaused?: () => boolean;
    sourcesOverride?: SearchableSource[];
    onUpdate?: (
      books: AggregatedSearchBook[],
      allHits: SearchBookSourceHit[],
      done: number,
      total: number,
      hitSources: number,
      hitsChanged: boolean
    ) => void;
  } = {}
): Promise<{
  books: AggregatedSearchBook[];
  hits: SearchBookSourceHit[];
  searchedCount: number;
  totalAvailable: number;
  nextOffset: number;
  hasMore: boolean;
}> {
  const {
    filter = 'all',
    offset = 0,
    batchSize,
    concurrency = 8,
    delayMs = 0,
    getConcurrency,
    getDelayMs,
    timeoutMs = 8000,
    initialHits = [],
    signal,
    isPaused,
    sourcesOverride,
    onUpdate,
  } = options;

  const trimmedKw = keyword.trim();
  const sources = sourcesOverride ?? getSearchableSources(filter);
  const fullRemaining = batchSize === undefined || !Number.isFinite(batchSize) || batchSize <= 0;
  const batch = fullRemaining
    ? sources.slice(offset)
    : sources.slice(offset, offset + batchSize);
  const allHits: SearchBookSourceHit[] = [...initialHits];
  let cachedBooks: AggregatedSearchBook[] = aggregateSearchHits(allHits, trimmedKw);
  let done = 0;
  let cursor = 0;
  const hitSourceIds = new Set<string>(initialHits.map((h) => h.ruleId));

  const resolveDesiredWorkers = () => {
    const raw = getConcurrency ? getConcurrency() : concurrency;
    const num = Number.isFinite(raw) ? Math.round(raw) : concurrency;
    return Math.max(1, Math.min(16, num, batch.length));
  };
  const resolveDelayMs = () => {
    const raw = getDelayMs ? getDelayMs() : delayMs;
    const num = Number.isFinite(raw) ? Math.round(raw) : delayMs;
    return Math.max(0, Math.min(2000, num));
  };

  const waitWhilePaused = async () => {
    while (isPaused?.() && !signal?.aborted) {
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  const sleepDynamic = async () => {
    const started = Date.now();
    while (!signal?.aborted && !isPaused?.()) {
      const target = resolveDelayMs();
      const remain = target - (Date.now() - started);
      if (remain <= 0) return;
      await new Promise((r) => setTimeout(r, Math.min(80, remain)));
    }
  };

  if (batch.length > 0 && trimmedKw) {
    let activeWorkers = 0;
    let resolveDone: (() => void) | null = null;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const checkFinish = () => {
      if (activeWorkers === 0 && (signal?.aborted || cursor >= batch.length)) {
        resolveDone?.();
      }
    };

    const ensureWorkers = () => {
      if (signal?.aborted || cursor >= batch.length) {
        checkFinish();
        return;
      }
      const desired = resolveDesiredWorkers();
      while (activeWorkers < desired && cursor < batch.length && !signal?.aborted) {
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

            const idx = cursor++;
            if (idx >= batch.length) return;
            const source = batch[idx];
            let hitsChanged = false;

            try {
              const req = buildLegadoSearchRequest(source.baseUrl, source.searchUrl, trimmedKw, 1);
              const resp = await fetchHtml(req.url, {
                encoding: req.encoding,
                referer: req.referer,
                method: req.method,
                body: req.body,
                contentType: req.contentType,
                headers: req.headers,
                skipCookies: req.skipCookies,
                retries: 0,
                timeoutMs,
                signal,
              });
              const parsed = parseLegadoSearchHtml(resp.html, resp.finalUrl || source.baseUrl, source);
              if (parsed.length > 0) {
                allHits.push(...parsed);
                hitSourceIds.add(source.ruleId);
                cachedBooks = aggregateSearchHits(allHits, trimmedKw);
                hitsChanged = true;
              }
            } catch {
              // 单个书源失败静默跳过，避免中断并发聚合
            } finally {
              done++;
              onUpdate?.(cachedBooks, allHits, done, batch.length, hitSourceIds.size, hitsChanged);
            }

            if (resolveDelayMs() > 0 && cursor < batch.length && !signal?.aborted) {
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

    const scaleTimer = setInterval(ensureWorkers, 250);
    try {
      ensureWorkers();
      await donePromise;
    } finally {
      clearInterval(scaleTimer);
    }
  }

  const nextOffset = offset + done;
  return {
    books: cachedBooks,
    hits: allHits,
    searchedCount: done,
    totalAvailable: sources.length,
    nextOffset,
    hasMore: nextOffset < sources.length,
  };
}
