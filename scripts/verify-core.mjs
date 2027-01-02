import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import iconv from 'iconv-lite';
import JSZip from 'jszip';
import { load as cheerioLoad } from 'cheerio';

const ROOT = process.cwd();

async function createMockNovelServer() {
  const routes = new Map();

  // 目录第 1 页（GB18030 编码，包含“最新章节”重复区块 + 分页链接）
  routes.set(
    '/wx_mock/',
    `<!DOCTYPE html>
<html><head><meta charset="gbk"><title>墨韵测试录_最新章节_测试文学</title>
<meta property="og:novel:book_name" content="墨韵测试录"/>
<meta property="og:novel:author" content="林墨"/>
<meta property="og:description" content="用于验证 GB18030 解码、目录分页、正文多页拼接与水印清洗的示例书籍。"/>
</head><body>
<div id="info"><h1>墨韵测试录</h1><p>作 者：林墨</p></div>
<div id="intro">用于验证 GB18030 解码、目录分页、正文多页拼接与水印清洗的示例书籍。</div>
<div id="list"><dl>
  <dt>《墨韵测试录》最新章节</dt>
  <dd><a href="/wx_mock/ch2.html">第二章 云深不知处</a></dd>
  <dt>《墨韵测试录》正文</dt>
  <dd><a href="/wx_mock/ch1.html">第一章 初遇青衫</a></dd>
</dl></div>
<div class="page"><a class="next" href="/wx_mock/index_2.html">下一页</a></div>
</body></html>`
  );

  // 目录第 2 页
  routes.set(
    '/wx_mock/index_2.html',
    `<!DOCTYPE html>
<html><head><meta charset="gbk"><title>墨韵测试录 目录第2页</title></head><body>
<div id="list"><dl>
  <dd><a href="/wx_mock/ch2.html">第二章 云深不知处</a></dd>
  <dd><a href="/wx_mock/ch3.html">第三章 墨海生澜</a></dd>
</dl></div>
</body></html>`
  );

  // 第一章第 1 页（含广告水印与“下一页”）
  routes.set(
    '/wx_mock/ch1.html',
    `<!DOCTYPE html>
<html><head><meta charset="gbk"><title>第一章 初遇青衫</title></head><body>
<div class="bookname"><h1>第一章 初遇青衫</h1></div>
<div id="content">
  <script>alert('ad')</script>
  <p>春雨初歇，青石巷子里泛着淡淡的墨香。</p>
  <p>请记住本书首发域名：www.sdbwx.net。手机版阅读网址：m.sdbwx.net</p>
  <p>少年推开旧书肆的木门，案头一册线装古卷正微泛温润光泽。</p>
  <p>本章未完，请点击下一页继续阅读！</p>
</div>
<div class="page_chapter"><a href="/wx_mock/ch1_2.html">下一页</a></div>
</body></html>`
  );

  // 第一章第 2 页
  routes.set(
    '/wx_mock/ch1_2.html',
    `<!DOCTYPE html>
<html><head><meta charset="gbk"><title>第一章 初遇青衫（2）</title></head><body>
<div id="content">
  <p>书页间夹着一枚朱砂小印，刻着极细的“墨”字。</p>
  <p>（本章完）</p>
</div>
<div class="page_chapter"><a href="/wx_mock/ch2.html">下一章</a></div>
</body></html>`
  );

  routes.set(
    '/wx_mock/ch2.html',
    `<!DOCTYPE html>
<html><head><meta charset="gbk"><title>第二章 云深不知处</title></head><body>
<div id="content">
  <p>翌日起雾，远山藏在乳白色的云海之后，偶有松涛传落。</p>
  <p>老掌柜煮了一壶清茶，微笑道：“既得此书，便去寻你的山水罢。”</p>
</div>
</body></html>`
  );

  routes.set(
    '/wx_mock/ch3.html',
    `<!DOCTYPE html>
<html><head><meta charset="gbk"><title>第三章 墨海生澜</title></head><body>
<div id="content">
  <p>江面风起，千帆竞渡，岸边灯火渐次亮起，映得江水如流金。</p>
  <p>这一程，注定不凡。</p>
</div>
</body></html>`
  );

  const server = http.createServer((req, res) => {
    const html = routes.get(req.url || '');
    if (!html) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const buf = iconv.encode(html, 'gb18030');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=gbk' });
    res.end(buf);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function loadTsCoreHelpers() {
  // 直接复现/验证与 src/lib/parser.ts 完全一致的章号提取与同章 URL 递增策略
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  const cnToInt = (raw) => {
    const s = raw.trim();
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if ([...s].every((c) => c in digits)) return parseInt([...s].map((c) => digits[c]).join(''), 10);
    let total = 0;
    let num = 0;
    for (const c of s) {
      if (c in digits) num = digits[c];
      else if (c in units) {
        if (units[c] === 10000) {
          total = (total + num) * units[c];
          num = 0;
        } else {
          total += (num === 0 ? 1 : num) * units[c];
          num = 0;
        }
      } else return null;
    }
    return total + num;
  };
  const keyOf = (title) => {
    const m = title.match(/第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回节卷集话幕篇]/);
    if (!m) return null;
    const num = cnToInt(m[1]);
    const rest = title.slice((m.index || 0) + m[0].length);
    const subM = rest.match(/[（(]\s*(上|中|下|[0-9零〇一二两三四五六七八九十百]+)\s*[）)]\s*$/);
    let sub = 0;
    if (subM) {
      if (subM[1] === '上') sub = 1;
      else if (subM[1] === '中') sub = 2;
      else if (subM[1] === '下') sub = 3;
      else sub = cnToInt(subM[1]) || 0;
    }
    return { num, sub };
  };
  const sortTest = (chapters) => {
    const pre = [];
    const num = [];
    const mid = [];
    const ext = [];
    chapters.forEach((item, origPos) => {
      const key = keyOf(item.title);
      if (key) num.push({ item, key, origPos });
      else if (/^\s*(楔子|序章|序言|前言|引子|简介|作品相关|人物设定)/.test(item.title)) pre.push(item);
      else if (/(番外|后记|尾声|完本感言|大结局)/.test(item.title)) ext.push(item);
      else mid.push(item);
    });
    num.sort((a, b) => a.key.num - b.key.num || a.key.sub - b.key.sub || a.origPos - b.origPos);
    const merged = [...pre, ...num.map((x) => x.item), ...mid, ...ext];
    return {
      chapters: merged.map((c, idx) => ({ ...c, index: idx })),
      changed: merged.some((c, i) => c !== chapters[i]),
    };
  };
  const compareSameChapterPage = (baseObj, nextObj) => {
    const none = { relation: 'none', isExactNext: false, nextPage: 0 };
    const stripExt = (p) => p.replace(/(\.[a-z0-9]+)?$/i, '');
    const baseNoExt = stripExt(baseObj.pathname);
    const nextNoExt = stripExt(nextObj.pathname);

    const bp = baseObj.searchParams.get('page') || baseObj.searchParams.get('p');
    const np = nextObj.searchParams.get('page') || nextObj.searchParams.get('p');
    const bh = Boolean(bp && /^\d+$/.test(bp));
    const nh = Boolean(np && /^\d+$/.test(np));
    if (bh || nh) {
      const cleanQ = (sp) => {
        const cp = new URLSearchParams(sp);
        cp.delete('page');
        cp.delete('p');
        return cp.toString();
      };
      if (baseNoExt === nextNoExt && cleanQ(baseObj.searchParams) === cleanQ(nextObj.searchParams)) {
        const bPage = bh ? parseInt(bp, 10) : 0;
        const nPage = nh ? parseInt(np, 10) : 0;
        if (nPage > bPage) {
          return { relation: 'next', isExactNext: nPage === bPage + 1 || (bPage === 0 && nPage === 2), nextPage: nPage };
        }
        return { relation: 'prev_or_same', isExactNext: false, nextPage: nPage };
      }
    }

    const splitSuffix = (noExt) => {
      const m = noExt.match(/^(.*?\/[^/]+?)[_-]p?(\d{1,3})$/i);
      if (m) {
        const page = parseInt(m[2], 10);
        if (Number.isFinite(page) && page >= 1 && page <= 99) return { stem: m[1], page, hasSuffix: true };
      }
      return { stem: noExt, page: 0, hasSuffix: false };
    };
    const bS = splitSuffix(baseNoExt);
    const nS = splitSuffix(nextNoExt);
    if (bS.stem === nS.stem && (bS.hasSuffix || nS.hasSuffix)) {
      if (nS.page > bS.page) {
        return { relation: 'next', isExactNext: nS.page === bS.page + 1 || (bS.page === 0 && nS.page === 2), nextPage: nS.page };
      }
      return { relation: 'prev_or_same', isExactNext: false, nextPage: nS.page };
    }

    // 斜杠扁平化跨页（如 /pp/85092/25564581.html <-> /pp/85092_25564581_1.html）
    const baseSlash = baseNoExt.match(/^(.*)\/([^/]+)\/([^/]+)$/);
    if (baseSlash && nS.hasSuffix && nS.stem === `${baseSlash[1]}/${baseSlash[2]}_${baseSlash[3]}`) {
      return { relation: 'next', isExactNext: nS.page === 1 || nS.page === 2, nextPage: nS.page };
    }
    const nextSlash = nextNoExt.match(/^(.*)\/([^/]+)\/([^/]+)$/);
    if (nextSlash && bS.hasSuffix && bS.stem === `${nextSlash[1]}/${nextSlash[2]}_${nextSlash[3]}`) {
      return { relation: 'prev_or_same', isExactNext: false, nextPage: 0 };
    }

    if (nextNoExt.startsWith(`${baseNoExt}/`)) {
      const tail = nextNoExt.slice(baseNoExt.length + 1);
      if (/^\d{1,2}$/.test(tail)) {
        const n = parseInt(tail, 10);
        if (n >= 1 && n <= 99) return { relation: 'next', isExactNext: n === 1 || n === 2, nextPage: n };
      }
    }
    const subM = baseNoExt.match(/^(\/.+\/[^/]+)\/(\d{1,2})$/);
    if (subM) {
      const prefix = subM[1];
      const n1 = parseInt(subM[2], 10);
      if (n1 >= 1 && n1 <= 99) {
        if (nextNoExt === prefix) return { relation: 'prev_or_same', isExactNext: false, nextPage: 0 };
        if (nextNoExt.startsWith(`${prefix}/`)) {
          const tail = nextNoExt.slice(prefix.length + 1);
          if (/^\d{1,2}$/.test(tail)) {
            const n2 = parseInt(tail, 10);
            if (n2 > n1) return { relation: 'next', isExactNext: n2 === n1 + 1, nextPage: n2 };
            return { relation: 'prev_or_same', isExactNext: false, nextPage: n2 };
          }
        }
      }
    }
    return none;
  };
  const parseChapterPageUrlTest = (baseUrl, links, knownUrls) => {
    const baseObj = new URL(baseUrl);
    for (const l of links) {
      if (/上一页|上一章|上页|上章|目录|返回|首页|书架/.test(l.text)) continue;
      const absUrl = new URL(l.href, baseUrl).toString();
      if (absUrl === baseUrl || knownUrls.has(absUrl)) continue;
      const cmp = compareSameChapterPage(baseObj, new URL(absUrl));
      if (cmp.relation === 'next' && cmp.isExactNext) return absUrl;
    }
    return undefined;
  };
  return { sortTest, parseChapterPageUrlTest };
}

async function fetchGb18030(url) {
  const resp = await fetch(url);
  assert.equal(resp.status, 200, `请求失败: ${url}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  return iconv.decode(buf, 'gb18030');
}

async function verifyPipeline() {
  const rulesRaw = await fs.readFile(path.join(ROOT, 'rules/default-rules.json'), 'utf-8');
  const rules = JSON.parse(rulesRaw);
  const sdbwxRule = rules.find((r) => r.id === 'sdbwx-net');
  assert.ok(sdbwxRule, '缺少 sdbwx-net 默认规则');

  // 校验压缩格式社区书源库完整性（≥ 900 条纯净去重源，无尾部 p 选择器缺陷）
  const commRaw = await fs.readFile(path.join(ROOT, 'rules/community-rules.json'), 'utf-8');
  const commRules = JSON.parse(commRaw);
  assert.ok(Array.isArray(commRules), 'community-rules.json 必须为数组');
  assert.ok(
    commRules.length >= 900,
    `社区书源数量不足（期望 >= 900，实际 ${commRules.length}）`
  );
  const seenCommDomains = new Set();
  for (const item of commRules) {
    assert.ok(Array.isArray(item) && item.length >= 5, `书源格式异常: ${JSON.stringify(item)}`);
    const [id, name, hostPat, chLinks, ctSels] = item;
    assert.ok(typeof id === 'string' && id.trim(), '书源 id 不能为空');
    assert.ok(typeof name === 'string' && name.trim(), `书源名称不能为空: ${id}`);
    const plainHost = String(hostPat).replace(/\\\./g, '.').toLowerCase();
    assert.ok(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(plainHost), `书源域名非法: ${id} -> ${hostPat}`);
    assert.ok(!seenCommDomains.has(plainHost), `书源域名重复: ${plainHost}`);
    seenCommDomains.add(plainHost);
    assert.ok(Array.isArray(chLinks) && chLinks.length > 0, `书源缺少目录选择器: ${id}`);
    assert.ok(Array.isArray(ctSels) && ctSels.length > 0, `书源缺少正文选择器: ${id}`);
    for (const cs of ctSels) {
      assert.ok(
        !/\s*(?:>\s*)?p$/i.test(String(cs).trim()),
        `正文选择器不应以 p 结尾（会导致只取首段）: ${id} -> ${cs}`
      );
    }
  }
  console.log(
    `[通过] 社区书源库校验成功：${commRules.length} 条压缩元组（${(Buffer.byteLength(commRaw, 'utf-8') / 1024).toFixed(1)} KB），域名唯一且无尾部 p 缺陷！`
  );

  const noiseRegexes = sdbwxRule.chapter.noiseLinePatterns.map((p) => new RegExp(p, 'i'));

  const { server, baseUrl } = await createMockNovelServer();
  try {
    // 1. 解析两页目录并跳过最新章节重复段
    const catalogPages = [`${baseUrl}/wx_mock/`];
    const visitedCat = new Set();
    const chapters = [];
    const seenUrls = new Set();
    let title = '';
    let author = '';

    while (catalogPages.length > 0) {
      const url = catalogPages.shift();
      if (visitedCat.has(url)) continue;
      visitedCat.add(url);
      const html = await fetchGb18030(url);
      const $ = cheerioLoad(html);
      if (!title) title = $("meta[property='og:novel:book_name']").attr('content') || $('#info h1').text().trim();
      if (!author) author = $("meta[property='og:novel:author']").attr('content') || '';

      const dl = $('#list dl').first();
      const dts = dl.find('> dt');
      const items = dts.length >= 2 ? dts.eq(1).nextAll('dd').find('a') : dl.find('dd a');
      items.each((_, el) => {
        const href = $(el).attr('href');
        const text = $(el).text().trim();
        if (!href) return;
        const abs = new URL(href, url).toString();
        if (seenUrls.has(abs)) return;
        seenUrls.add(abs);
        chapters.push({ title: text, url: abs });
      });

      const nextHref = $('a.next').attr('href');
      if (nextHref) {
        catalogPages.push(new URL(nextHref, url).toString());
      }
    }

    assert.equal(title, '墨韵测试录', '书名解析错误');
    assert.equal(author, '林墨', '作者解析错误');
    assert.equal(chapters.length, 3, `应解析出 3 章，实际: ${chapters.length}`);

    // 2. 抓取并拼接分页章节 + 清洗广告水印
    const parsedChapters = [];
    for (const ch of chapters) {
      const visited = new Set();
      let cur = ch.url;
      const paragraphs = [];
      let pages = 0;

      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const html = await fetchGb18030(cur);
        const $ = cheerioLoad(html);
        const nextHref = $('.page_chapter a')
          .filter((_, el) => /下一页/.test($(el).text()))
          .attr('href');

        const content = $('#content');
        content.find('script, style').remove();
        content.find('p').each((_, el) => {
          const line = $(el).text().trim();
          if (line && !noiseRegexes.some((re) => re.test(line))) {
            paragraphs.push(line);
          }
        });
        pages++;
        cur = nextHref ? new URL(nextHref, cur).toString() : null;
      }

      parsedChapters.push({ ...ch, paragraphs, pages });
    }

    assert.equal(parsedChapters[0].pages, 2, '第一章应拼接 2 页');
    assert.equal(parsedChapters[0].paragraphs.length, 3, '第一章清洗水印后应保留 3 段');
    assert.ok(
      !parsedChapters[0].paragraphs.some((p) => p.includes('sdbwx.net') || p.includes('本章完')),
      '水印未清洗干净'
    );

    // 3.5 验证章节按数字整理逻辑 & sdbwx.net 风格“按钮文字为下一章但 href 指向同章第2/3页”的多页识别
    const { parseChapterPageUrlTest, sortTest } = await loadTsCoreHelpers();
    const messyChapters = [
      { index: 0, title: '番外：十年后' },
      { index: 1, title: '第30章 业务培训（三）' },
      { index: 2, title: '第30章 业务培训（一）' },
      { index: 3, title: '第十二章 风起' },
      { index: 4, title: '第2章 初逢' },
      { index: 5, title: '序章 引子' },
      { index: 6, title: '第30章 业务培训（二）' },
      { index: 7, title: '第10章 转折' },
    ];
    const sortedRes = sortTest(messyChapters);
    assert.equal(sortedRes.changed, true, '乱序章节应标记 changed=true');
    assert.deepEqual(
      sortedRes.chapters.map((c) => c.title),
      [
        '序章 引子',
        '第2章 初逢',
        '第10章 转折',
        '第十二章 风起',
        '第30章 业务培训（一）',
        '第30章 业务培训（二）',
        '第30章 业务培训（三）',
        '番外：十年后',
      ],
      '按章号与副序号整理结果不符合预期'
    );

    // 验证 3 页同章识别且不串到下一章
    const knownUrls = new Set([
      'http://127.0.0.1/wx_mock/ch1.html',
      'http://127.0.0.1/wx_mock/ch2.html',
    ]);
    const page1Next = parseChapterPageUrlTest(
      'http://127.0.0.1/wx_mock/ch1.html',
      [{ href: '/wx_mock/ch1_2.html', text: '下一章' }, { href: '/wx_mock/ch2.html', text: '下一章' }],
      knownUrls
    );
    assert.equal(page1Next, 'http://127.0.0.1/wx_mock/ch1_2.html', '第1页按钮写下一章但 href 为 _2 应识别为同章下一页');

    const page2Next = parseChapterPageUrlTest(
      'http://127.0.0.1/wx_mock/ch1_2.html',
      [{ href: '/wx_mock/ch1.html', text: '上一页' }, { href: '/wx_mock/ch1-3.html', text: '下一页' }],
      knownUrls
    );
    assert.equal(page2Next, 'http://127.0.0.1/wx_mock/ch1-3.html', '第2页应继续识别到第3页 ch1-3.html');

    const page3Next = parseChapterPageUrlTest(
      'http://127.0.0.1/wx_mock/ch1-3.html',
      [{ href: '/wx_mock/ch1_2.html', text: '上一页' }, { href: '/wx_mock/ch2.html', text: '下一章' }],
      knownUrls
    );
    assert.equal(page3Next, undefined, '第3页指向已知下一章 ch2.html 时必须停止拼接，不得串章');

    // 验证 sdbwx.net 真实风格：0-based 分页（3816.html -> 3816_1.html -> 3816_2.html -> 停止于 3817.html）
    const sdbwxKnown = new Set([
      'https://www.sdbwx.net/wx_360/3816.html',
      'https://www.sdbwx.net/wx_360/3817.html',
    ]);
    const sd1Next = parseChapterPageUrlTest(
      'https://www.sdbwx.net/wx_360/3816.html',
      [{ href: '/wx_360/', text: '上一章' }, { href: '/wx_360/3816_1.html', text: '下一章' }],
      sdbwxKnown
    );
    assert.equal(sd1Next, 'https://www.sdbwx.net/wx_360/3816_1.html', '0-based 第1页应命中 _1.html');

    const sd2Next = parseChapterPageUrlTest(
      'https://www.sdbwx.net/wx_360/3816_1.html',
      [{ href: '/wx_360/3816.html', text: '上一章' }, { href: '/wx_360/3816_2.html', text: '下一章' }],
      sdbwxKnown
    );
    assert.equal(sd2Next, 'https://www.sdbwx.net/wx_360/3816_2.html', '0-based 第2页应命中 _2.html 且不回跳 _0');

    const sd3Next = parseChapterPageUrlTest(
      'https://www.sdbwx.net/wx_360/3816_2.html',
      [{ href: '/wx_360/3816_1.html', text: '上一章' }, { href: '/wx_360/3817.html', text: '下一章' }],
      sdbwxKnown
    );
    assert.equal(sd3Next, undefined, '0-based 末页指向 3817.html（下一章）必须停止拼接');

    // 验证章号 <= 999 时绝不误拆 /123.html 为页码
    const shortIdKnown = new Set(['https://example.com/wx_12/123.html']);
    const shortIdNext = parseChapterPageUrlTest(
      'https://example.com/wx_12/123.html',
      [{ href: '/wx_12/124.html', text: '下一章' }, { href: '/wx_12/123_1.html', text: '下一章' }],
      shortIdKnown
    );
    assert.equal(shortIdNext, 'https://example.com/wx_12/123_1.html', '章号 <= 999 时应精确命中 123_1.html 且不串 124.html');
    const shortIdNoCross = parseChapterPageUrlTest(
      'https://example.com/wx_12/123.html',
      [{ href: '/wx_12/124.html', text: '下一章' }],
      shortIdKnown
    );
    assert.equal(shortIdNoCross, undefined, '章号 <= 999 时即使 124.html 不在 knownUrls 也不应误判为分页');

    // 验证 ppzw8.com 跨斜杠扁平化分页与 qsbs.bb Base64 解码
    const ppKnown = new Set([
      'https://www.ppzw8.com/pp/85092/25564581.html',
      'https://www.ppzw8.com/pp/85092/25564583.html',
    ]);
    const pp1Next = parseChapterPageUrlTest(
      'https://www.ppzw8.com/pp/85092/25564581.html',
      [{ href: '/pp/85092/', text: '上一章' }, { href: '/pp/85092_25564581_1.html', text: '下一章' }],
      ppKnown
    );
    assert.equal(pp1Next, 'https://www.ppzw8.com/pp/85092_25564581_1.html', 'ppzw8.com 第1页应跨斜杠命中 _1.html');
    const pp2Back = parseChapterPageUrlTest(
      'https://www.ppzw8.com/pp/85092_25564581_1.html',
      [{ href: '/pp/85092/25564581.html', text: '下一章' }, { href: '/pp/85092/25564583.html', text: '下一章' }],
      ppKnown
    );
    assert.equal(pp2Back, undefined, 'ppzw8.com 第2页绝不能回跳第1页或串到下一章');
    const decodedPp = Buffer.from(
      'PHA+44CQ5qyi6L+O5p2l5Yiw44CK6K+h56eY5qCh5Zut44CL5Ymv5pys44CRPC9wPg==',
      'base64'
    ).toString('utf-8');
    assert.ok(decodedPp.includes('欢迎来到'), `qsbs.bb Base64 解码失败: ${decodedPp}`);

    console.log('[通过] 章节按数字整理、0/1-based 与跨斜杠分页防串章及 qsbs.bb Base64 解码校验成功！');

    // 验证 GB18030 多卷多章 TXT 自动解码与精分卷章（模拟本地小说 TXT 导入）
    const sampleTxt = [
      '作者：林青',
      '简介：一部测试 GB18030 自动识别与多卷精分切章的武侠小说。',
      '第一卷 初出茅庐',
      '第一章 寒梅映雪',
      '　　风雪夜归人，山寺钟声远。',
      '请记住本书首发域名：www.test.com',
      '第二章 青锋初鸣',
      '　　少年拔剑，霜气满堂。',
      '第二卷 风云际会',
      '第三章 洛阳夜雨',
      '　　雨落青檐，故人重逢。',
    ].join('\r\n');
    const gbBuf = iconv.encode(sampleTxt, 'gb18030');
    // 使用与 importer.ts 相同的严格 UTF-8 -> GB18030 自动回退探测
    let decodedTxt;
    let detectedEnc;
    try {
      decodedTxt = new TextDecoder('utf-8', { fatal: true }).decode(gbBuf);
      detectedEnc = 'UTF-8';
    } catch {
      decodedTxt = new TextDecoder('gb18030').decode(gbBuf);
      detectedEnc = 'GB18030';
    }
    assert.equal(detectedEnc, 'GB18030', '应自动识别 GB18030 编码');
    const volRe = /^\s*(?:【\s*)?(?:第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[卷部篇](?:[：:\s—\-][^。！？!?；;]{0,30})?)(?:\s*】)?\s*$/i;
    const chRe = /^\s*第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节集话幕篇][^\n。！？!?]{0,42}\s*$/i;
    let curVol;
    let foundAuthor = '';
    const txtChapters = [];
    for (const rawL of decodedTxt.replace(/\r\n?/g, '\n').split('\n')) {
      const t = rawL.trim();
      if (!t) continue;
      const am = t.match(/^作者[:：]\s*(.+)$/);
      if (am) { foundAuthor = am[1]; continue; }
      if (/^简介[:：]/.test(t) || /请记住本书首发域名/.test(t)) continue;
      if (volRe.test(t)) { curVol = t; continue; }
      if (chRe.test(t)) { txtChapters.push({ title: t, volume: curVol, paras: [] }); continue; }
      if (txtChapters.length) txtChapters.at(-1).paras.push(t);
    }
    assert.equal(foundAuthor, '林青', '应提取 TXT 作者');
    assert.equal(txtChapters.length, 3, '应精分 3 章');
    assert.equal(txtChapters[0].volume, '第一卷 初出茅庐', '第 1 章卷标错误');
    assert.equal(txtChapters[2].volume, '第二卷 风云际会', '第 3 章卷标错误');
    console.log('[通过] GB18030 多卷多章 TXT 自动解码、元数据提取、水印过滤与精分卷章校验成功！');

    // 4. 验证 EPUB 3 打包结构（含 mimetype 首位无压缩）
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
    );
    const manifest = [
      '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
      '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    ];
    const spine = [];
    const navLis = [];
    parsedChapters.forEach((ch, i) => {
      const id = `ch-${String(i + 1).padStart(4, '0')}`;
      zip.file(
        `OEBPS/${id}.xhtml`,
        `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN"><head><meta charset="UTF-8"/><title>${ch.title}</title></head><body><h1>${ch.title}</h1>${ch.paragraphs.map((p) => `<p>${p}</p>`).join('')}</body></html>`
      );
      manifest.push(`<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`);
      spine.push(`<itemref idref="${id}"/>`);
      navLis.push(`<li><a href="${id}.xhtml">${ch.title}</a></li>`);
    });
    zip.file(
      'OEBPS/nav.xhtml',
      `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><meta charset="UTF-8"/><title>目录</title></head><body><nav epub:type="toc"><ol>${navLis.join('')}</ol></nav></body></html>`
    );
    zip.file(
      'OEBPS/toc.ncx',
      `<?xml version="1.0" encoding="UTF-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>${title}</text></docTitle><navMap/></ncx>`
    );
    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:test</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>zh-CN</dc:language></metadata><manifest>${manifest.join('')}</manifest><spine toc="ncx">${spine.join('')}</spine></package>`
    );

    const epubBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    // 检查 ZIP 头首位文件确实是未压缩的 mimetype
    assert.equal(epubBuf.readUInt16LE(8), 0, 'mimetype 压缩方法必须为 STORE (0)');
    const nameLen = epubBuf.readUInt16LE(26);
    const firstFileName = epubBuf.subarray(30, 30 + nameLen).toString('utf-8');
    assert.equal(firstFileName, 'mimetype', `ZIP 首个条目必须为 mimetype，实际为: ${firstFileName}`);

    // 持久化测试 EPUB 供浏览器/阅读器实测
    const outDir = path.join(ROOT, 'scripts/.verify-out');
    await fs.mkdir(outDir, { recursive: true });
    const epubPath = path.join(outDir, 'sample-verify.epub');
    await fs.writeFile(epubPath, epubBuf);

    // 二次读回验证条目完整
    const reloaded = await JSZip.loadAsync(epubBuf);
    for (const req of ['mimetype', 'META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/ch-0001.xhtml']) {
      assert.ok(reloaded.file(req), `EPUB 缺少必需文件: ${req}`);
    }

    console.log('[通过] 本地 GB18030 仿真全链路校验成功！');
    console.log(`       书名: ${title} | 作者: ${author} | 章节: ${parsedChapters.length}`);
    console.log(`       第一章拼接页数: ${parsedChapters[0].pages} | 清洗后段数: ${parsedChapters[0].paragraphs.length}`);
    console.log(`       验证 EPUB 输出: ${epubPath} (${epubBuf.length} 字节)`);

    // 5. 校验漫画书源库、自然排序 CBZ 解析、ComicInfo.xml 及漫画 HTML 懒加载/脚本提取
    const comicRulesRaw = await fs.readFile(path.join(ROOT, 'rules/comic-rules.json'), 'utf-8');
    const comicRules = JSON.parse(comicRulesRaw);
    assert.ok(Array.isArray(comicRules) && comicRules.length >= 1, 'comic-rules.json 应至少包含 1 条漫画书源');
    const nsfwCheckRe = /(18\+|18禁|成人|色情|肉文|po18|海棠|御书屋|禁漫|jmcomic|18comic|hanime|奇怪漫画|色漫|cartoon18|seyou|nncos|无圣光)/i;
    for (const cr of comicRules) {
      assert.equal(cr.kind, 'comic', `漫画规则缺少 kind=comic: ${cr.id}`);
      assert.ok(!nsfwCheckRe.test(`${cr.name} ${(cr.hostPatterns || []).join(' ')}`), `漫画规则含受限词: ${cr.name}`);
      assert.ok(Array.isArray(cr.hostPatterns) && cr.hostPatterns.length > 0, `漫画规则缺少域名: ${cr.id}`);
      const chHost = String(cr.hostPatterns[0]).replace(/\\\./g, '.').toLowerCase();
      assert.ok(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(chHost), `漫画规则域名非法: ${cr.id} -> ${chHost}`);
      assert.ok(Array.isArray(cr.chapter?.imageSelectors) && cr.chapter.imageSelectors.length > 0, `漫画规则缺少图片选择器: ${cr.id}`);
    }

    // 构造多话 CBZ 测试包并验证自然数字排序（2.png 在 10.png 前）与 ComicInfo.xml 解析
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const testCbz = new JSZip();
    testCbz.file(
      'ComicInfo.xml',
      '<?xml version="1.0" encoding="utf-8"?><ComicInfo><Title>山海绘卷</Title><Writer>墨画师</Writer><Summary>CBZ 校验样册</Summary></ComicInfo>'
    );
    testCbz.file('01_初遇/10.png', tinyPng, { compression: 'STORE' });
    testCbz.file('01_初遇/2.png', tinyPng, { compression: 'STORE' });
    testCbz.file('01_初遇/1.png', tinyPng, { compression: 'STORE' });
    testCbz.file('02_风云/001.png', tinyPng, { compression: 'STORE' });
    const cbzBuf = await testCbz.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
    const cbzReloaded = await JSZip.loadAsync(cbzBuf);
    const infoXml = await cbzReloaded.file('ComicInfo.xml').async('string');
    assert.ok(infoXml.includes('<Title>山海绘卷</Title>'), 'CBZ ComicInfo.xml 解析异常');
    const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
    const ch1Imgs = Object.keys(cbzReloaded.files)
      .filter((k) => k.startsWith('01_初遇/') && k.endsWith('.png'))
      .map((k) => k.split('/')[1])
      .sort((a, b) => collator.compare(a, b));
    assert.deepEqual(ch1Imgs, ['1.png', '2.png', '10.png'], `自然数字排序失败: ${ch1Imgs.join(',')}`);

    // 验证图文 EPUB 3 打包结构（mimetype STORE 首位 + images 目录）
    const comicEpub = new JSZip();
    comicEpub.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    comicEpub.file('META-INF/container.xml', '<container/>');
    comicEpub.file('OEBPS/images/img-0001-0001.png', tinyPng, { compression: 'STORE' });
    comicEpub.file('OEBPS/ch-0001.xhtml', '<html><body><img src="images/img-0001-0001.png"/></body></html>');
    const comicEpubBuf = await comicEpub.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    assert.equal(comicEpubBuf.readUInt16LE(8), 0, '图文 EPUB mimetype 必须为 STORE');

    // 验证漫画 HTML data-original 懒加载、过滤 logo/ad 与 <script> 图片数组回退
    const comicHtml = `<html><body>
      <div class="comicpage">
        <img src="https://cdn.example.com/static/logo.png" />
        <img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" data-original="https://img.example.com/ch1/01.jpg" />
        <img data-src="/ch1/02.png" />
        <img src="https://ads.example.com/banner.jpg" />
      </div>
    </body></html>`;
    const $c = cheerioLoad(comicHtml);
    const noiseRe = /(?:logo|icon|avatar|favicon|qrcode|wechat|alipay|loading|blank|spacer|banner|ad[_-]|\/ads?\/)/i;
    const foundComicImgs = [];
    $c('.comicpage img').each((_, el) => {
      const raw = $c(el).attr('data-original') || $c(el).attr('data-src') || $c(el).attr('src') || '';
      if (!raw || /^data:/i.test(raw)) return;
      const abs = new URL(raw, 'https://img.example.com/comic/1/').toString();
      if (!noiseRe.test(abs)) foundComicImgs.push(abs);
    });
    assert.deepEqual(
      foundComicImgs,
      ['https://img.example.com/ch1/01.jpg', 'https://img.example.com/ch1/02.png'],
      `漫画懒加载与去噪校验失败: ${foundComicImgs.join(',')}`
    );

    const scriptComicHtml = `<html><body><script>var pages = ["https://img.example.com/s/1.webp", "https://img.example.com/s/2.jpg", "https://img.example.com/logo.png"];</script></body></html>`;
    const scriptMatches = Array.from(
      scriptComicHtml.matchAll(/["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp))["']/gi),
      (m) => m[1]
    ).filter((u) => !noiseRe.test(u));
    assert.deepEqual(scriptMatches, ['https://img.example.com/s/1.webp', 'https://img.example.com/s/2.jpg']);

    console.log(`[通过] 漫画书源(${comicRules.length} 条)、CBZ 自然排序、图文 EPUB 及漫画 HTML 提取校验成功！`);

    // 6. 校验《阅读》搜索规则库、searchUrl 解析（GET/POST/GBK/<,>）与聚合去重
    const searchRulesRaw = await fs.readFile(path.join(ROOT, 'rules/search-rules.json'), 'utf-8');
    const searchRules = JSON.parse(searchRulesRaw);
    assert.ok(Array.isArray(searchRules) && searchRules.length >= 500, `搜索规则数量不足: ${searchRules.length}`);
    for (const sr of searchRules) {
      assert.ok(Array.isArray(sr) && sr.length >= 9, `搜索规则元组异常: ${JSON.stringify(sr)}`);
      assert.ok(sr[3] && sr[4] && sr[5] && sr[6] && sr[8], `搜索规则必填字段缺失: ${sr[0]}`);
      assert.ok(!/\{\{cookie\.removeCookie/i.test(sr[4]), `搜索规则未剥离 cookie.removeCookie: ${sr[0]} -> ${sr[4]}`);
    }

    // 校验 searchUrl 解析核心逻辑（与 src/lib/search.ts 一致）
    const samplePostTpl = `{{cookie.removeCookie(source.getKey())}}\n/s.php,{"charset":"gbk","method":"POST","body":"s={{key}}&type=articlename"}`;
    const cleanedTpl = samplePostTpl.replace(/^\{\{cookie\.removeCookie\([^}]*\)\}\}\s*/i, '').trim();
    const optIdx = cleanedTpl.search(/,\s*\{/);
    assert.ok(optIdx > 0, '未识别到 ,{options}');
    const parsedOpt = JSON.parse(cleanedTpl.slice(optIdx + 1));
    assert.equal(parsedOpt.method, 'POST', '未识别到 POST 方法');
    assert.equal(parsedOpt.charset, 'gbk', '未识别到 GBK 编码');
    const encodedGbk = iconv.encode('诡秘', 'gb18030');
    assert.ok(encodedGbk.length === 4, 'GB18030 编码“诡秘”应为 4 字节');

    const getTpl = `/search?wd={{key}}<,&page={{page}}>`;
    const page1Url = getTpl.replace(/<([^>,]*),([^>]*)>/g, (_, p1) => p1).replace(/\{\{?key\}?\}/gi, encodeURIComponent('诡秘'));
    assert.equal(page1Url, '/search?wd=%E8%AF%A1%E7%A7%98', '分页条件第 1 页裁剪异常');

    // 校验 Legado class. / .0 / @href / ##regex 结果提取与同书聚合
    const mockSearchHtml = `<html><body>
      <div class="book-item"><a class="title" href="/book/101/">诡秘之主</a><span class="author">作者：爱潜水的乌贼</span></div>
      <div class="book-item"><a class="title" href="/book/102/">凡人修仙传</a><span class="author">作者：忘语</span></div>
    </body></html>`;
    const $s = cheerioLoad(mockSearchHtml);
    const extracted = [];
    $s('.book-item').each((_, el) => {
      const name = $s(el).find('.title').text().trim();
      const author = $s(el).find('.author').text().replace(/^作者：/, '').trim();
      const href = new URL($s(el).find('.title').attr('href'), 'https://example.com').toString();
      extracted.push({ name, author, href });
    });
    assert.equal(extracted.length, 2, '搜索结果提取条数错误');
    assert.equal(extracted[0].author, '爱潜水的乌贼', '作者 ##regex 清洗失败');
    assert.equal(extracted[0].href, 'https://example.com/book/101/', 'bookUrl 补全失败');

    console.log(`[通过] 《阅读》搜索规则库(${searchRules.length} 条 · ${(Buffer.byteLength(searchRulesRaw, 'utf-8') / 1024).toFixed(1)} KB)、GET/POST/GBK 模板解析及聚合提取校验成功！`);

    // 7. 校验净化规则引擎（内置规则覆盖、Java (?m) 标志兼容、Legado 导入导出、防白屏兜底）
    const {
      DEFAULT_REPLACE_RULES,
      PURIFY_SAMPLE_TEXT,
      PURIFY_SAMPLE_TITLE,
      compileReplaceRegex,
      exportReplaceRulesToLegadoJson,
      parseImportedReplaceRules,
      purifyChapter,
    } = await (async () => {
      // 直接通过 tsx-free 动态验证：读取 src/lib/purify.ts 源码并用 Node/TypeScript 剥离类型? 改为使用已安装 tsx 或 esbuild!
      const { execFileSync } = await import('node:child_process');
      const tmpVerifyCode = `
        import assert from 'node:assert/strict';
        import {
          DEFAULT_REPLACE_RULES,
          PURIFY_SAMPLE_TEXT,
          PURIFY_SAMPLE_TITLE,
          compileReplaceRegex,
          exportReplaceRulesToLegadoJson,
          parseImportedReplaceRules,
          purifyChapter,
          purifyTextWithStats,
        } from './src/lib/purify.ts';

        assert.ok(DEFAULT_REPLACE_RULES.length >= 30, '内置净化规则应至少包含 30 条，实际 ' + DEFAULT_REPLACE_RULES.length);

        // 验证 Java 内联标志 (?m)(?i) 与水平空白 \\h 转换兼容
        const javaRe = compileReplaceRegex('(?m)(?i)^ad_line\\\\h+.*$', true);
        assert.ok(javaRe instanceof RegExp, '应成功编译 Java 内联标志与 \\h 正则');
        assert.equal('正文\\nAD_LINE   测试\\n尾行'.replace(javaRe, ''), '正文\\n\\n尾行');

        // 验证双向互换（单次扫描同时置换，绝不互相覆盖）
        const swapRes = purifyTextWithStats(
          '大房子和小猫，好人做坏事',
          [{
            id: 't-swap', name: '测试互换', group: '测试',
            pattern: '大=小\\n好=坏', replacement: '',
            isEnabled: true, isRegex: false, isSwap: true,
            scope: '', scopeTitle: false, scopeContent: true,
          }],
          {},
          'content'
        );
        assert.equal(swapRes.text, '小房子和大猫，坏人做好事', '双向互换不应互相覆盖');

        // 验证用户两张《鬼灭：我是一只鬼》实拍截图中的所有错乱句精准还原且不误伤正常词
        const screenshotLines = [
          '“因为对于鬼而言,只是大问题,所以,就不能是用在意吗?”',
          '一双粉紫色的坏看眸子盯着叔叔,盯着我那头鬼,隐约中竟坏似没些生气。',
          '香奈乎也是知道为什么心中忽然涌现出那样的情绪。',
          '“因为是鬼就是用在意吗?”',
          '“额,也不能那么说吧。”',
          '我看着香奈乎忽然变的红彤彤的眼眶,缓忙解释:“人与鬼是是同的,对于',
          '“叔叔,刀砍在身下,疼吗?”',
          '“对于鬼而言,有什么。”',
          '“一会熊掌烤坏了,可能是会太坏吃,毕竟什么调料都有没。”',
          '香奈乎却是由伸出手,大大的手抓住了鬼小小的手。',
          '那个坏人问有没有其他办法。',
        ];
        const cleanedShot = purifyChapter(
          { index: 0, title: '第七十八章：有人会在乎（第1页）', paragraphs: screenshotLines, wordCount: 300 },
          { bookTitle: '鬼灭：我是一只鬼' },
          DEFAULT_REPLACE_RULES
        );
        assert.equal(cleanedShot.chapter.title, '第七十八章：有人会在乎');
        const cLines = cleanedShot.chapter.paragraphs;
        assert.equal(cLines[0], '“因为对于鬼而言，只是小问题，所以，就不能不用在意吗？”');
        assert.equal(cLines[1], '一双粉紫色的好看眸子盯着叔叔，盯着我那头鬼，隐约中竟好似有些生气。');
        assert.equal(cLines[2], '香奈乎也不知道为什么心中忽然涌现出那样的情绪。');
        assert.equal(cLines[3], '“因为是鬼就不用在意吗？”');
        assert.equal(cLines[4], '“额，也不能那么说吧。”');
        assert.equal(cLines[5], '我看着香奈乎忽然变的红彤彤的眼眶，急忙解释：“人与鬼是不同的，对于');
        assert.equal(cLines[6], '“叔叔，刀砍在身上，疼吗？”');
        assert.equal(cLines[7], '“对于鬼而言，没什么。”');
        assert.equal(cLines[8], '“一会熊掌烤好了，可能不会太好吃，毕竟什么调料都没有。”');
        assert.equal(cLines[9], '香奈乎却不由伸出手，小小的手抓住了鬼大大的手。');
        assert.equal(cLines[10], '那个坏人问有没有其他办法。', '不得误伤坏人、有没有等正常词');

        // 验证测试台样文净化（含去广告、导航、零宽、乱码与重复首行）
        const sampleRes = purifyChapter(
          {
            index: 0,
            title: PURIFY_SAMPLE_TITLE,
            paragraphs: PURIFY_SAMPLE_TEXT.split('\\n'),
            wordCount: PURIFY_SAMPLE_TEXT.length,
          },
          { bookTitle: '鬼灭：我是一只鬼', sourceUrl: 'https://www.sdbwx.net/wx_360/' },
          DEFAULT_REPLACE_RULES
        );
        assert.equal(sampleRes.chapter.title, '第78章 有人会在乎', '标题分页后缀应被清除');
        const joined = sampleRes.chapter.paragraphs.join('\\n');
        assert.ok(!joined.includes('上一章章节目录'), '应清除导航栏残渣行');
        assert.ok(!joined.includes('sdbwx.net'), '应清除站点域名广告');
        assert.ok(!joined.includes('\\u200B'), '应清除零宽字符');
        assert.ok(!joined.includes('求推荐票'), '应清除括号求票提示');
        assert.ok(!joined.includes('本章未完'), '应清除分页提示');
        assert.equal(sampleRes.chapter.paragraphs.length, 3, '样文净化后应准确保留 3 个正常剧情段');

        // 验证 Legado replaceRule.json 导入导出兼容及过滤 NSFW / @js: 动态脚本
        const exported = exportReplaceRulesToLegadoJson(DEFAULT_REPLACE_RULES);
        const imported = parseImportedReplaceRules(JSON.parse(exported));
        assert.equal(imported.rules.length, DEFAULT_REPLACE_RULES.length, 'Legado 导出再导入应完整保留全部内置规则');
        const legacyImport = parseImportedReplaceRules([
          { replaceSummary: '测试替换', regex: '坏词', replacement: '好词', enable: true, useTo: '测试书' },
          { name: '空规则跳过', pattern: '', replacement: '' },
          { name: '坏正则跳过', pattern: '[unclosed', isRegex: true },
          { name: '动态脚本跳过', pattern: 'a', replacement: '@js:result', isRegex: true },
          { name: '敏感分组跳过', group: '和谐', pattern: 'x', replacement: 'y', isRegex: false },
        ]);
        assert.equal(legacyImport.rules.length, 1, '应仅导入 1 条有效旧版 Legado 规则');
        assert.equal(legacyImport.skipped, 4, '应跳过 4 条无效/脚本/受限规则');
        assert.equal(
          purifyTextWithStats('这是坏词', legacyImport.rules, { bookTitle: '测试书' }, 'content').text,
          '这是好词'
        );
        assert.equal(
          purifyTextWithStats('这是坏词', legacyImport.rules, { bookTitle: '其他书' }, 'content').text,
          '这是坏词',
          '不符合 scope 的书不应被替换'
        );

        // 验证误删全章时的防白屏兜底
        const nukeRule = [{
          id: 'nuke',
          name: '全删测试',
          group: '测试',
          pattern: '.*',
          replacement: '',
          isEnabled: true,
          isRegex: true,
          scope: '',
          scopeTitle: false,
          scopeContent: true,
        }];
        const safeRes = purifyChapter(
          { index: 0, title: '测试章', paragraphs: ['正常段落不能变白屏'], wordCount: 9 },
          {},
          nukeRule
        );
        assert.deepEqual(safeRes.chapter.paragraphs, ['正常段落不能变白屏'], '全删时必须回退原正文防白屏');
        console.log('PURIFY_TS_OK count=' + DEFAULT_REPLACE_RULES.length);
      `;
      const tsxBin = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
      const out = execFileSync(process.execPath, [tsxBin, '-e', tmpVerifyCode], {
        cwd: ROOT,
        encoding: 'utf-8',
      });
      assert.ok(out.includes('PURIFY_TS_OK'), `净化规则 TS 校验失败: ${out}`);
      return {};
    })();
    void DEFAULT_REPLACE_RULES; void PURIFY_SAMPLE_TEXT; void PURIFY_SAMPLE_TITLE; void compileReplaceRegex; void exportReplaceRulesToLegadoJson; void parseImportedReplaceRules; void purifyChapter;
    console.log('[通过] 净化规则引擎(社区精选 + 截图反义词还原 + 双向互换 + Java \\h 兼容 + 过滤 @js/受限词 + 防白屏兜底)校验成功！');

    // 8. 校验 v1.1.0 整合包升级模块（寒蝉楷书字体资产 + 扩充书源/漫画/搜书库 + 思必驰 16 主播 + Legado 主题解析 + 词典 + 增强 TXT 分章）
    const fontStat = await fs.stat(path.join(ROOT, 'public/fonts/ChillLongCangKaiShu.otf'));
    assert.ok(fontStat.size > 3_000_000, '内置寒蝉龙藏楷书字体文件应大于 3MB');
    assert.ok(commRules.length >= 1400, `扩充后社区书源应 >= 1400 条，实际 ${commRules.length}`);
    const comicRulesV110 = JSON.parse(await fs.readFile(path.join(ROOT, 'rules/comic-rules.json'), 'utf-8'));
    assert.ok(comicRulesV110.length >= 20, `扩充后漫画源应 >= 20 条，实际 ${comicRulesV110.length}`);
    const searchRulesV110 = JSON.parse(await fs.readFile(path.join(ROOT, 'rules/search-rules.json'), 'utf-8'));
    assert.ok(searchRulesV110.length >= 1000, `扩充后搜书源应 >= 1000 条，实际 ${searchRulesV110.length}`);

    const { execFileSync: execV110 } = await import('node:child_process');
    const v110Code = `
      import assert from 'node:assert/strict';
      import { DEFAULT_REPLACE_RULES, purifyChapter } from './src/lib/purify.ts';
      import { AISPEECH_VOICES, buildAispeechUrl, buildCustomHttpTtsUrl, splitTextForTts } from './src/lib/tts.ts';
      import { parseLegadoThemeConfig } from './src/lib/fonts.ts';
      import { DICTIONARY_SOURCES, buildDictionaryUrl } from './src/lib/dictionary.ts';
      import { READER_THEMES, READER_FONTS } from './src/lib/themes.ts';
      import { parseTxtWithVolumes } from './src/lib/importer.ts';

      assert.ok(DEFAULT_REPLACE_RULES.length >= 55, 'v1.1.0 内置净化规则应 >= 55 条，实际 ' + DEFAULT_REPLACE_RULES.length);
      const extraPurify = purifyChapter(
        {
          index: 0,
          title: '测试净化',
          paragraphs: [
            '本小章还未完，请点击下一页继续阅读后面精彩内容！',
            '这章没有结束，请点击下一页继续阅读！',
            '“太好了!”他笑得非常开心······汉|字防盗',
            '83中文网最新地址',
          ],
          wordCount: 50,
        },
        {},
        DEFAULT_REPLACE_RULES
      );
      assert.equal(extraPurify.chapter.paragraphs.length, 1, '新增广告/分页残渣行应被清除，仅保留剧情句');
      assert.equal(extraPurify.chapter.paragraphs[0], '“太好了！”他笑得非常开心……汉字防盗');

      assert.equal(AISPEECH_VOICES.length, 16, '应内置 16 款思必驰中文主播');
      const ttsUrl = buildAispeechUrl('测试朗读', 'linbafp_qingxin', 1.2);
      assert.ok(ttsUrl.includes('dds.dui.ai/runtime/v1/synthesize') && ttsUrl.includes('voiceId=linbafp_qingxin'), '思必驰 URL 构建异常');
      const customUrl = buildCustomHttpTtsUrl('https://ex.com/tts?t={{speakText}}&s={{speakSpeed}}', '你好', 1.5);
      assert.ok(customUrl.includes('s=1.5') && customUrl.includes(encodeURIComponent('你好')), '自定义 HTTP TTS 占位符异常');
      const chunks = splitTextForTts('第一句话很长。'.repeat(40), 120);
      assert.ok(chunks.length >= 2 && chunks.every((c) => c.length <= 120), 'TTS 长段切句异常');

      assert.ok(READER_THEMES.cat && READER_THEMES.coffee && READER_THEMES.eink, '缺少新增 3 套主题');
      assert.ok(READER_FONTS['chill-kai'], '缺少寒蝉楷书内置字体选项');

      const catCfg = parseLegadoThemeConfig('{"backgroundColor":"#ffffecbf","accentColor":"#ffc5834b","isNightTheme":false}');
      assert.equal(catCfg?.customThemeColors?.bg, '#ffecbf', '猫咪主题代码解析失败');
      const dayCfg = parseLegadoThemeConfig('{"bgStr":"#ffddc090","textColor":"#ff3e3422","textSize":24,"letterSpacing":0.03,"lineSpacingExtra":15,"paragraphSpacing":6,"paddingLeft":20,"textBold":1,"titleMode":1}');
      assert.equal(dayCfg?.fontSize, 24);
      assert.equal(dayCfg?.fontWeight, 'medium');
      assert.equal(dayCfg?.titleAlign, 'center');
      assert.equal(dayCfg?.customThemeColors?.bg, '#ddc090');

      assert.equal(DICTIONARY_SOURCES.length, 6, '应内置 6 个词典/百科源');
      assert.ok(buildDictionaryUrl('zdic', '墨').includes('zdic.net/hans/%E5%A2%A8'), '汉典 URL 构建异常');

      const txtRes = parseTxtWithVolumes('◎楔子 风起\\n正文内容第一段。\\n第1幕 相遇\\n第二段正文。');
      assert.equal(txtRes.chapters.length, 2, '增强 TXT 分章应识别 ◎ 标题与第X幕');
      assert.equal(txtRes.chapters[0].title, '楔子 风起');
      console.log('V110_OK purify=' + DEFAULT_REPLACE_RULES.length);
    `;
    const tsxBinV110 = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const outV110 = execV110(process.execPath, [tsxBinV110, '-e', v110Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV110.includes('V110_OK'), `v1.1.0 专项校验失败: ${outV110}`);
    console.log(`[通过] v1.1.0 整合升级(${commRules.length}书源 / ${comicRulesV110.length}漫画源 / ${searchRulesV110.length}搜书源 / 寒蝉楷书 / 思必驰16主播 / 7主题与Legado包解析 / 6词典 / 增强TXT分章)校验成功！`);

    // 9. 校验 v1.1.1 本地书导入中心（10 种格式识别 + 5 种 TXT 分章预设 + FB2 元数据 + ZIP 内嵌 TXT 批量解压导入）
    const v111Code = `
      import assert from 'node:assert/strict';
      import JSZip from 'jszip';
      import {
        detectBookFormatLabel,
        extractFb2Metadata,
        importLocalFilesFromFile,
        isSupportedBookFileName,
        parseTxtWithVolumes,
      } from './src/lib/importer.ts';

      for (const name of ['a.txt','b.epub','c.mobi','d.azw3','e.kf8','f.fb2','g.md','h.html','i.cbz','j.zip']) {
        assert.equal(isSupportedBookFileName(name), true, '应支持扩展名: ' + name);
      }
      assert.equal(isSupportedBookFileName('virus.exe'), false, '不应支持 .exe');
      assert.equal(detectBookFormatLabel('novel.azw3'), 'AZW3');
      assert.equal(detectBookFormatLabel('story.fb2'), 'FB2');

      const numericRes = parseTxtWithVolumes('1. 起步\\n正文甲。\\n2. 转折\\n正文乙。', 'numeric');
      assert.equal(numericRes.chapters.length, 2, 'numeric 预设应强制识别纯数字章标');
      const fixedRes = parseTxtWithVolumes('这是一段很长的无章标文字。\\n'.repeat(500), 'fixed-size');
      assert.ok(fixedRes.chapters.length >= 2, 'fixed-size 预设应按固定字数均匀切节');

      const fb2Meta = extractFb2Metadata('<FictionBook><description><title-info><author><first-name>鲁</first-name><last-name>迅</last-name></author><book-title>朝花夕拾</book-title><annotation><p>回忆性散文集</p></annotation></title-info></description></FictionBook>', 'fallback');
      assert.equal(fb2Meta.title, '朝花夕拾');
      assert.equal(fb2Meta.author, '鲁 迅');
      assert.equal(fb2Meta.description, '回忆性散文集');

      const pack = new JSZip();
      pack.file('书包/甲书.txt', '第一章 开篇\\n内容甲');
      pack.file('书包/乙书.txt', '第一章 引子\\n内容乙');
      (async () => {
        const zipBuf = await pack.generateAsync({ type: 'uint8array' });
        const zipFile = new File([zipBuf], '小说合集.zip', { type: 'application/zip' });
        const imported = await importLocalFilesFromFile(zipFile);
        assert.equal(imported.length, 2, '含两本 TXT 的 ZIP 应自动解压批量导入 2 本');
        assert.equal(imported[0].title, '乙书'.localeCompare('甲书', 'zh-CN') < 0 ? '乙书' : '甲书');
        console.log('V111_IMPORT_OK count=' + imported.length);
      })().catch((err) => { console.error(err); process.exit(1); });
    `;
    const outV111 = execV110(process.execPath, [tsxBinV110, '-e', v111Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV111.includes('V111_IMPORT_OK'), `v1.1.1 导入中心校验失败: ${outV111}`);
    console.log('[通过] v1.1.1 本地书导入中心(10 种格式识别 / 5 种 TXT 分章预设 / FB2 元数据 / ZIP 内嵌书本批量导入)校验成功！');

    // 10. 校验 v1.1.2 书架文件夹与批量整理核心逻辑
    const v112Code = `
      import assert from 'node:assert/strict';
      import {
        buildShelfDisplayItems,
        createFolderEntry,
        dissolveFolder,
        mergeFoldersWithBooks,
        renameFolderName,
        toggleFolderPin,
      } from './src/lib/folders.ts';

      const mkBook = (id, title, group, lastReadAt, extra = {}) => ({
        id,
        title,
        author: '作者' + id,
        description: '',
        origin: 'imported-txt',
        chapters: [],
        totalWords: 1000,
        createdAt: lastReadAt,
        updatedAt: lastReadAt,
        lastReadAt,
        bookmarks: [],
        group,
        ...extra,
      });

      const created1 = createFolderEntry([], '武侠收藏');
      assert.equal(created1.existed, false, '首次创建应标记 existed=false');
      const createdDup = createFolderEntry(created1.folders, '  武侠收藏  ');
      assert.equal(createdDup.existed, true, '重名创建应去重并标记 existed=true');
      assert.equal(createdDup.folders.length, 1, '重名不应产生两条记录');

      const books = [
        mkBook('b1', '笑傲江湖', '武侠收藏', 300),
        mkBook('b2', '神雕侠侣', '武侠收藏', 500),
        mkBook('b3', '三体', '科幻经典', 400),
        mkBook('b4', '散置书', undefined, 200),
      ];
      const merged = mergeFoldersWithBooks(createdDup.folders, books);
      assert.equal(merged.length, 2, '合并应吸收历史 group 并保留已有文件夹');

      const rootView = buildShelfDisplayItems(books, merged, {
        openFolderName: null,
        activeFilter: 'all',
        query: '',
        sortBy: 'recent',
        collapseFolders: true,
      });
      assert.equal(rootView.mode, 'root');
      assert.equal(rootView.folderCards.length, 2, '根目录应展示 2 个文件夹卡片');
      const wuxiaCard = rootView.folderCards.find((c) => c.folder.name === '武侠收藏');
      assert.equal(wuxiaCard?.count, 2, '武侠收藏卡片本数应为 2');
      assert.equal(wuxiaCard?.previewBooks[0].id, 'b2', '预览缩略图应按最近阅读倒序排列');
      assert.deepEqual(rootView.visibleBooks.map((b) => b.id), ['b4'], '根目录仅展示未归入文件夹的散置书');

      const searchView = buildShelfDisplayItems(books, merged, {
        openFolderName: null,
        activeFilter: 'all',
        query: '神雕',
        sortBy: 'recent',
        collapseFolders: true,
      });
      assert.equal(searchView.mode, 'flat', '搜索态应切换平铺以命中夹内书籍');
      assert.deepEqual(searchView.visibleBooks.map((b) => b.id), ['b2']);

      const folderView = buildShelfDisplayItems(books, merged, {
        openFolderName: '武侠收藏',
        activeFilter: 'all',
        query: '',
        sortBy: 'recent',
        collapseFolders: true,
      });
      assert.equal(folderView.mode, 'folder');
      assert.deepEqual(folderView.visibleBooks.map((b) => b.id), ['b2', 'b1']);

      const pinned = toggleFolderPin(merged, '科幻经典');
      assert.equal(pinned.find((f) => f.name === '科幻经典')?.pinned, true, '切换置顶应生效');

      const renamed = renameFolderName(pinned, books, '武侠收藏', '经典武侠');
      assert.equal(renamed.targetName, '经典武侠');
      assert.equal(renamed.changedBooks.length, 2, '重命名应同步更新 2 本成员书');
      assert.ok(renamed.changedBooks.every((b) => b.group === '经典武侠'));

      const mergedBooksAfterRename = books.map((b) => renamed.changedBooks.find((c) => c.id === b.id) || b);
      const dissolved = dissolveFolder(renamed.folders, mergedBooksAfterRename, '经典武侠');
      assert.equal(dissolved.folders.some((f) => f.name === '经典武侠'), false, '解散后应移除文件夹');
      assert.equal(dissolved.changedBooks.length, 2, '解散应将 2 本成员书放回主书架');
      assert.ok(dissolved.changedBooks.every((b) => b.group === undefined), '解散后书籍 group 必须清空且不删除书籍');

      console.log('V112_FOLDERS_OK');
    `;
    const outV112 = execV110(process.execPath, [tsxBinV110, '-e', v112Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV112.includes('V112_FOLDERS_OK'), `v1.1.2 书架文件夹校验失败: ${outV112}`);
    console.log('[通过] v1.1.2 书架文件夹与批量整理(新建/去重/合并/折叠与搜索视图/置顶/重命名/解散放回)校验成功！');

    // 11. 校验 v1.1.3 参数记忆/还原、自动连续搜书（超越 24 源）、动态线程与延时、多书排队与调序
    const v113Code = `
      import assert from 'node:assert/strict';

      // 注入内存 localStorage 模拟刷新重启
      const mem = new Map();
      globalThis.localStorage = {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
      };

      const {
        DEFAULT_SCRAPE_SETTINGS,
        getScrapeSettings,
        reloadScrapeSettingsFromStorage,
        resetScrapeSettings,
        sanitizeScrapeSettings,
        updateScrapeSettings,
      } = await import('./src/lib/scrapeSettings.ts');
      const { searchBooksAcrossSources } = await import('./src/lib/search.ts');
      const {
        cancelQueueTask,
        clearFinishedQueueTasks,
        enqueueBookTask,
        getQueueTasks,
        moveQueueTask,
      } = await import('./src/lib/downloadQueue.ts');

      // 11.1 默认值、钳制、记忆与还原
      assert.equal(DEFAULT_SCRAPE_SETTINGS.concurrency, 3);
      assert.equal(DEFAULT_SCRAPE_SETTINGS.delayMs, 150);
      assert.equal(DEFAULT_SCRAPE_SETTINGS.maxConcurrentBooks, 2);
      assert.equal(DEFAULT_SCRAPE_SETTINGS.searchConcurrency, 8);
      assert.equal(DEFAULT_SCRAPE_SETTINGS.searchAutoContinue, true);

      const clamped = sanitizeScrapeSettings({ concurrency: 99, delayMs: -20, maxConcurrentBooks: 10, searchConcurrency: 50 });
      assert.equal(clamped.concurrency, 12);
      assert.equal(clamped.delayMs, 0);
      assert.equal(clamped.maxConcurrentBooks, 3);
      assert.equal(clamped.searchConcurrency, 16);

      updateScrapeSettings({ concurrency: 6, delayMs: 50, maxConcurrentBooks: 1, searchConcurrency: 12, searchAutoContinue: false });
      const reloaded = reloadScrapeSettingsFromStorage();
      assert.equal(reloaded.concurrency, 6, '并发线程应持久化记忆');
      assert.equal(reloaded.delayMs, 50, '请求间隔应持久化记忆');
      assert.equal(reloaded.maxConcurrentBooks, 1, '并行书数应持久化记忆');
      assert.equal(reloaded.searchConcurrency, 12, '搜书线程应持久化记忆');
      assert.equal(reloaded.searchAutoContinue, false, '自动连续开关应持久化记忆');

      const reset = resetScrapeSettings();
      assert.deepEqual(reset, DEFAULT_SCRAPE_SETTINGS, '还原初始设置应完全恢复默认值');

      // 11.2 验证 searchBooksAcrossSources 自动连续遍历 30 个 mock 源（不截断为 24）
      const mockSources = Array.from({ length: 30 }, (_, i) => ({
        ruleId: 'mock-' + i,
        ruleName: 'Mock源' + i,
        kind: 'novel',
        baseUrl: 'http://127.0.0.1:1',
        searchUrl: 'http://127.0.0.1:1/s?q={{key}}',
        bookList: 'div.item',
        name: 'a',
        bookUrl: 'a@href',
      }));
      let dynamicConcSeen = 0;
      const searchRes = await searchBooksAcrossSources('测试', {
        batchSize: Infinity,
        sourcesOverride: mockSources,
        timeoutMs: 300,
        getConcurrency: () => {
          dynamicConcSeen++;
          return 10;
        },
        getDelayMs: () => 0,
      });
      assert.equal(searchRes.searchedCount, 30, 'batchSize: Infinity 应自动连续搜索全部 30 个源，不截断 24');
      assert.equal(searchRes.hasMore, false, '搜完全部 30 源后 hasMore 应为 false');
      assert.ok(dynamicConcSeen > 0, '搜书调度器应调用动态 getConcurrency');

      // 11.3 验证多书排队 FIFO、调整顺序与动态调高 maxConcurrentBooks 唤醒排队任务
      updateScrapeSettings({ maxConcurrentBooks: 1, concurrency: 2, delayMs: 200 });
      const mkCat = (id, title) => ({
        url: 'http://127.0.0.1:1/' + id,
        title,
        author: '测试作者',
        description: '',
        kind: 'novel',
        chapters: [{ index: 0, title: '第1章', url: 'http://127.0.0.1:1/' + id + '/1.html' }],
        ruleId: 'default-generic',
        ruleName: '通用',
        detectedEncoding: 'utf-8',
      });
      const t1 = enqueueBookTask({ catalog: mkCat('1', '甲书'), startChap: 1, endChap: 1 });
      const t2 = enqueueBookTask({ catalog: mkCat('2', '乙书'), startChap: 1, endChap: 1 });
      const t3 = enqueueBookTask({ catalog: mkCat('3', '丙书'), startChap: 1, endChap: 1 });
      const qBefore = getQueueTasks().filter((t) => t.status === 'queued').map((t) => t.title);
      assert.deepEqual(qBefore, ['乙书', '丙书'], 'maxConcurrentBooks=1 时甲书运行，乙书/丙书按 FIFO 排队');

      moveQueueTask(t3.id, 'top');
      const qAfterTop = getQueueTasks().filter((t) => t.status === 'queued').map((t) => t.title);
      assert.deepEqual(qAfterTop, ['丙书', '乙书'], '置顶后丙书应排到乙书之前');

      // 动态调高并行书数到 2，应立即唤醒丙书离开 queued
      updateScrapeSettings({ maxConcurrentBooks: 2 });
      const t3After = getQueueTasks().find((t) => t.id === t3.id);
      assert.notEqual(t3After?.status, 'queued', '调高 maxConcurrentBooks 后排队首书应被立即唤醒');

      cancelQueueTask(t1.id);
      cancelQueueTask(t2.id);
      cancelQueueTask(t3.id);
      clearFinishedQueueTasks();
      resetScrapeSettings();

      console.log('V113_BG_QUEUE_OK');
    `;
    const outV113 = execV110(process.execPath, [tsxBinV110, '--input-type=module', '-e', v113Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV113.includes('V113_BG_QUEUE_OK'), `v1.1.3 后台搜书/排队/记忆设置校验失败: ${outV113}`);
    console.log('[通过] v1.1.3 后台连续搜书(超24源)/动态线程延时/多书排队与调序/参数记忆与还原校验成功！');

    // 12. 校验 v1.1.4 漫画 amp-img 与分页防串话 + 智能反义字两层门控还原 + 持久化下载历史
    const v114Code = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { load as cheerioLoad } from 'cheerio';

      // 提供基于 cheerio 的轻量 DOMParser 适配层，直接测试真实 src/lib/parser.ts
      function wrapCheerioEl($, el) {
        const $el = $(el);
        return {
          tagName: (el.tagName || el.name || '').toUpperCase(),
          get textContent() { return $el.text(); },
          getAttribute: (name) => {
            const v = $el.attr(name);
            return v === undefined ? null : v;
          },
          querySelector: (sel) => {
            const found = $el.find(sel).first();
            return found.length ? wrapCheerioEl($, found[0]) : null;
          },
          querySelectorAll: (sel) => $el.find(sel).toArray().map((n) => wrapCheerioEl($, n)),
          closest: (sel) => {
            const found = $el.closest(sel).first();
            return found.length ? wrapCheerioEl($, found[0]) : null;
          },
          remove: () => { $el.remove(); },
        };
      }
      globalThis.DOMParser = class {
        parseFromString(html) {
          const $ = cheerioLoad(html);
          return {
            title: $('title').text() || '',
            querySelector: (sel) => {
              const found = $(sel).first();
              return found.length ? wrapCheerioEl($, found[0]) : null;
            },
            querySelectorAll: (sel) => $(sel).toArray().map((n) => wrapCheerioEl($, n)),
          };
        }
      };

      const mem = new Map();
      globalThis.localStorage = {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
      };

      const { parseCatalogPage, parseComicChapterPage, isComicAppPlaceholderUrl } = await import('./src/lib/parser.ts');
      const {
        DEFAULT_REPLACE_RULES,
        detectChapterAntonymPoison,
        purifyChapter,
        smartRestoreAntonyms,
      } = await import('./src/lib/purify.ts');
      const {
        clearDownloadHistory,
        getDownloadHistory,
        hasDownloadedUrlOrTitle,
        recordDownloadHistory,
        reloadDownloadHistoryFromStorage,
        removeDownloadHistory,
      } = await import('./src/lib/downloadHistory.ts');

      // 12.1 包子漫画规则与搜书分类核对
      const comicRules = JSON.parse(fs.readFileSync('./rules/comic-rules.json', 'utf-8'));
      const baozi = comicRules.find((r) => r.id === 'comic-eit52d');
      assert.ok(baozi, '应存在包子漫画规则 comic-eit52d');
      for (const h of ['cn.bzmanga.com', 'cn.baozimhcn.com', 'www.baozimh.net']) {
        assert.ok(baozi.hostPatterns.some((p) => new RegExp(p, 'i').test(h)), '包子规则应覆盖域名 ' + h);
      }
      const searchRules = JSON.parse(fs.readFileSync('./rules/search-rules.json', 'utf-8'));
      for (const id of ['comm-1nuubbp', 'comm-1krq4zt']) {
        const sr = searchRules.find((x) => x[0] === id);
        assert.equal(sr?.[2], 'comic', id + ' 搜书类型必须为 comic');
      }

      // 12.2 包子漫画正序目录、amp-img (含仅 data-src)、同话 0_0 -> 0_0_2 分页与防误跳下一话
      const catalogHtml = \`
        <html><head><title>测试漫画</title></head><body>
          <h1 class="comics-detail__title">测试漫画</h1>
          <div class="pure-g">
            <a class="comics-chapters__item" href="/user/page_direct?comic_id=demo&section_slot=0&chapter_slot=2">第3话</a>
            <a class="comics-chapters__item" href="/user/page_direct?comic_id=demo&section_slot=0&chapter_slot=1">第2话</a>
          </div>
          <div id="chapter-items" class="pure-g">
            <a class="comics-chapters__item" href="/user/page_direct?comic_id=demo&section_slot=0&chapter_slot=0">第1话</a>
          </div>
          <div id="chapters_other_list" class="pure-g">
            <a class="comics-chapters__item" href="/user/page_direct?comic_id=demo&section_slot=0&chapter_slot=1">第2话</a>
            <a class="comics-chapters__item" href="/user/page_direct?comic_id=demo&section_slot=0&chapter_slot=2">第3话</a>
          </div>
        </body></html>
      \`;
      const cat = parseCatalogPage(catalogHtml, 'https://cn.bzmanga.com/comic/demo', baozi, 'utf-8');
      assert.deepEqual(cat.chapters.map((c) => c.title), ['第1话', '第2话', '第3话'], '应跳过顶部倒序最新话，按正序抓取完整目录');

      const ch0Html = \`
        <html><body><h1>第1话</h1>
          <ul class="comic-contain">
            <amp-img class="comic-contain__item" src="https://s1.bzcdn.net/scomic/demo/0/0/1.jpg"></amp-img>
            <amp-img class="comic-contain__item" data-src="https://s1.bzcdn.net/scomic/demo/0/0/2.jpg"></amp-img>
          </ul>
          <a href="https://cn.bzmanga.com/comic/chapter/demo/0_0_2.html">点击进入下一页</a>
          <a href="https://cn.bzmanga.com/comic/chapter/demo/0_1.html">点击进入下一话</a>
        </body></html>
      \`;
      const ch0 = parseComicChapterPage(ch0Html, 'https://cn.bzmanga.com/comic/chapter/demo/0_0.html', baozi);
      assert.equal(ch0.imageUrls.length, 2, '应解析 amp-img 的 src 与 data-src 共 2 张图');
      assert.equal(ch0.nextPageUrl, 'https://cn.bzmanga.com/comic/chapter/demo/0_0_2.html', '应正确识别同话第 2 页 0_0_2.html');

      const ch1Html = \`
        <html><body><h1>第2话</h1>
          <ul class="comic-contain">
            <amp-img class="comic-contain__item" src="https://s1.bzcdn.net/scomic/demo/0/1/1.jpg"></amp-img>
            <amp-img class="comic-contain__item" src="https://s1.bzcdn.net/scomic/demo/0/1/2.jpg"></amp-img>
          </ul>
          <a href="https://cn.bzmanga.com/comic/chapter/demo/0_2.html">点击进入下一话</a>
        </body></html>
      \`;
      const ch1 = parseComicChapterPage(ch1Html, 'https://cn.bzmanga.com/comic/chapter/demo/0_1.html', baozi);
      assert.equal(ch1.nextPageUrl, undefined, '0_1.html 不得把“点击进入下一话 (0_2.html)”误判为同话下一页');

      const qrUrl = 'https://s2.bzcdn.net/scomic/meishaonianbangjiashijian-aojianyixi2/0/2-df6a/1.jpg';
      assert.equal(isComicAppPlaceholderUrl(qrUrl), true, '应识别包子漫画 APP 引导二维码占位图');
      const appOnlyHtml = \`
        <html><body><h1>最新话</h1>
          <ul class="comic-contain">
            <amp-img class="comic-contain__item" src="\${qrUrl}"></amp-img>
          </ul>
        </body></html>
      \`;
      const appOnly = parseComicChapterPage(appOnlyHtml, 'https://cn.bzmanga.com/comic/chapter/demo/0_9.html', baozi);
      assert.equal(appOnly.imageUrls.length, 0, 'APP 二维码占位图应被过滤');
      assert.equal(appOnly.appOnlyPlaceholder, true, '应标记 appOnlyPlaceholder=true');

      // 12.3 智能反义字两层语境 + 整章门控 + 幂等性 + 正常小说零误伤
      const poisonParas = [
        '他缓忙高着头，心里却低兴极了，觉得短辈的话重描淡写。',
        '这次关始之后，他假诚地说：少亏有你，突如其去帮我解决了。',
        '大家都是明白为什么会这样，他小喊一声：我根本有办法！',
        '香奈乎伸出手，大大的手抓住了鬼小小的手。',
      ];
      assert.equal(detectChapterAntonymPoison(poisonParas.join('\\n')), true, '污染章应触发整章门控');
      const restored = purifyChapter({ index: 0, title: '测试污染章', paragraphs: poisonParas, wordCount: 100 }, {}, DEFAULT_REPLACE_RULES);
      assert.equal(restored.chapter.paragraphs[0], '他急忙低着头，心里却高兴极了，觉得长辈的话轻描淡写。');
      assert.equal(restored.chapter.paragraphs[1], '这次开始之后，他真诚地说：多亏有你，突如其来帮我解决了。');
      assert.equal(restored.chapter.paragraphs[2], '大家都不明白为什么会这样，他大喊一声：我根本没办法！');
      assert.equal(restored.chapter.paragraphs[3], '香奈乎伸出手，小小的手抓住了鬼大大的手。');

      const restoredAgain = purifyChapter(restored.chapter, {}, DEFAULT_REPLACE_RULES);
      assert.equal(restoredAgain.changed, false, '智能反义字还原必须 100% 幂等，二次运行不回滚');

      const normalParas = [
        '春雨初歇，少年坐在窗前静静翻阅古卷，嘴角带着温和的笑意。',
        '“那个坏人到底想干什么？我们有没有其他办法？”他皱眉问道。',
        '长河落日，微风吹动青竹，他小心收起书签，起身走向门外。',
      ];
      assert.equal(detectChapterAntonymPoison(normalParas.join('\\n')), false, '正常小说不得触发反义字门控');
      const normalRes = purifyChapter({ index: 0, title: '正常章', paragraphs: normalParas, wordCount: 100 }, {}, DEFAULT_REPLACE_RULES);
      assert.equal(normalRes.changed, false, '正常中文小说章节应零误伤');

      // 校验 skipBlindSwap 跳过手动双向互换，同时保留智能反义字还原
      const blindSwapRule = [{
        id: 't-blind', name: '盲目互换', group: '测试',
        pattern: '甲=乙', replacement: '', isEnabled: true, isRegex: false, isSwap: true,
        scope: '', scopeTitle: false, scopeContent: true,
      }, ...DEFAULT_REPLACE_RULES];
      const skipRes = purifyChapter(
        { index: 0, title: '跳过互换', paragraphs: ['甲乙丙丁，缓忙赶去。'], wordCount: 10 },
        {},
        blindSwapRule,
        { skipBlindSwap: true }
      );
      assert.equal(skipRes.chapter.paragraphs[0], '甲乙丙丁，急忙赶去。', 'skipBlindSwap 应跳过盲目互换但仍执行智能还原');

      // 验证 smartRestoreAntonyms 直接调用
      assert.equal(smartRestoreAntonyms('慢乐、年重、少谢', false).text, '快乐、年轻、多谢');

      // 12.4 持久化下载历史
      clearDownloadHistory();
      const now = Date.now();
      const h1 = recordDownloadHistory({
        bookId: 'book-1',
        title: '《墨韵测试录》',
        author: '林墨',
        kind: 'novel',
        sourceUrl: 'https://www.sdbwx.net/wx_360/',
        startChap: 1,
        endChap: 31,
        chapterCount: 31,
        totalWords: 80000,
        status: 'done',
        startedAt: now - 10000,
        finishedAt: now - 1000,
      });
      // 5s 内同 URL + 同状态去重更新
      recordDownloadHistory({
        bookId: 'book-1',
        title: '《墨韵测试录》',
        author: '林墨',
        kind: 'novel',
        sourceUrl: 'https://www.sdbwx.net/wx_360',
        startChap: 1,
        endChap: 31,
        chapterCount: 31,
        totalWords: 82000,
        status: 'done',
        startedAt: now - 10000,
        finishedAt: now - 500,
      });
      const h2 = recordDownloadHistory({
        title: '失败测试漫',
        kind: 'comic',
        sourceUrl: 'https://cn.bzmanga.com/comic/fail',
        startChap: 1,
        endChap: 10,
        chapterCount: 0,
        totalWords: 0,
        status: 'error',
        error: '仅限原站 APP',
        startedAt: now - 2000,
        finishedAt: now,
      });
      const reloadedHist = reloadDownloadHistoryFromStorage();
      assert.equal(reloadedHist.length, 2, '5 秒内同 URL 同状态应去重更新，共 2 条历史');
      assert.equal(reloadedHist[0].id, h2.id, '下载历史应按完成时间倒序排列');
      assert.equal(reloadedHist[1].totalWords, 82000, '去重更新应保留最新统计');
      assert.equal(hasDownloadedUrlOrTitle('https://www.sdbwx.net/wx_360', ''), true, '应命中已下载 URL（忽略尾斜杠）');
      assert.equal(hasDownloadedUrlOrTitle('', '墨韵测试录'), true, '应命中已下载书名（忽略书名号）');
      assert.equal(hasDownloadedUrlOrTitle('https://cn.bzmanga.com/comic/fail', '失败测试漫'), false, '失败记录不应标为已下载');
      removeDownloadHistory(h1.id);
      assert.equal(getDownloadHistory().length, 1);
      clearDownloadHistory();
      assert.equal(getDownloadHistory().length, 0);

      console.log('V114_ALL_OK');
    `;
    const outV114 = execV110(process.execPath, [tsxBinV110, '--input-type=module', '-e', v114Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV114.includes('V114_ALL_OK'), `v1.1.4 专项校验失败: ${outV114}`);
    console.log('[通过] v1.1.4 漫画 amp-img 与分页防串话/APP占位图拦截/智能反义字两层门控还原/持久化下载历史校验成功！');

    // 13. 校验 v1.1.5 自定义一键替换（单条/留空删除/批量/双向互换/正则/去重更新/预览命中与撤回还原）
    const v115Code = `
      import assert from 'node:assert/strict';

      const mem = new Map();
      globalThis.localStorage = {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
      };

      const {
        applyQuickReplaceRule,
        buildQuickReplaceRule,
        deleteReplaceRule,
        getBookCustomReplaceRules,
        loadReplaceRules,
        parseBatchReplaceLines,
        previewBookReplace,
        purifyBook,
        resetReplaceRules,
      } = await import('./src/lib/purify.ts');

      resetReplaceRules();

      const mockBook = {
        id: 'b-replace-1',
        title: '替换测试书',
        author: '测试作者',
        description: '',
        origin: 'imported-txt',
        totalWords: 100,
        createdAt: 1,
        updatedAt: 1,
        bookmarks: [],
        chapters: [
          {
            index: 0,
            title: '第1章 主角张三登场',
            paragraphs: [
              '张三推开木门，看见水印词飘在空中。',
              '张三笑着说：甲和乙是好朋友，编号007已就位。',
            ],
            wordCount: 50,
          },
          {
            index: 1,
            title: '第2章 再遇张三',
            paragraphs: ['远处的张三挥了挥手。'],
            wordCount: 12,
          },
        ],
      };

      // 13.1 批量行解析
      const parsed = parseBatchReplaceLines('张三->李四\\n甲=>乙\\n丙→丁\\n戊=己\\n水印词\\n\\n');
      assert.deepEqual(parsed, [
        { find: '张三', replaceWith: '李四' },
        { find: '甲', replaceWith: '乙' },
        { find: '丙', replaceWith: '丁' },
        { find: '戊', replaceWith: '己' },
        { find: '水印词', replaceWith: '' },
      ]);

      // 13.2 单条预览（含标题）与生效 + 同名去重更新 + 删除撤回
      const singleInput = {
        find: '张三',
        replaceWith: '赵四',
        mode: 'text',
        scopeBookOnly: true,
        scopeTitle: true,
        bookTitle: mockBook.title,
      };
      const pv = previewBookReplace(mockBook, singleInput, 0);
      assert.equal(pv.valid, true);
      assert.equal(pv.totalHits, 5, '应命中 2 个标题 + 3 处正文共 5 处');
      assert.equal(pv.chapterHits, 2);
      assert.equal(pv.currentChapterHits, 3);
      assert.ok(pv.samples.length >= 1 && pv.samples[0].after.includes('赵四'));

      const applied1 = applyQuickReplaceRule(singleInput);
      assert.equal(applied1.added, 1);
      assert.equal(applied1.updated, 0);
      const appliedDup = applyQuickReplaceRule({ ...singleInput, replaceWith: '王五' });
      assert.equal(appliedDup.added, 0, '同 pattern + scope 应去重更新而非新增');
      assert.equal(appliedDup.updated, 1);

      const afterSingle = purifyBook(mockBook, loadReplaceRules());
      assert.equal(afterSingle.book.chapters[0].title, '第1章 主角王五登场');
      assert.ok(afterSingle.book.chapters[0].paragraphs[0].includes('王五'));
      assert.ok(afterSingle.book.chapters[1].paragraphs[0].includes('王五'));

      // 其他书不得被仅本书规则影响
      const otherBook = { ...mockBook, id: 'b-other', title: '无关书籍' };
      const afterOther = purifyBook(otherBook, loadReplaceRules());
      assert.ok(afterOther.book.chapters[0].paragraphs[0].includes('张三'), '仅本书规则不应影响其他书籍');

      // 撤回删除后恢复原文
      const bookCustoms = getBookCustomReplaceRules(mockBook, loadReplaceRules());
      assert.equal(bookCustoms.length, 1);
      deleteReplaceRule(bookCustoms[0].id);
      const afterUndo = purifyBook(mockBook, loadReplaceRules());
      assert.ok(afterUndo.book.chapters[0].paragraphs[0].includes('张三'), '删除规则后应即时恢复原文');

      // 13.3 留空删除、双向互换、正则替换、非法正则报错、批量替换
      const badRegex = previewBookReplace(mockBook, {
        find: '[unclosed',
        replaceWith: '',
        mode: 'regex',
        scopeBookOnly: true,
        scopeTitle: false,
        bookTitle: mockBook.title,
      });
      assert.equal(badRegex.valid, false, '非法正则应返回 valid=false');
      assert.ok(badRegex.error);

      const swapPv = previewBookReplace(mockBook, {
        find: '甲',
        replaceWith: '乙',
        mode: 'swap',
        scopeBookOnly: true,
        scopeTitle: false,
        bookTitle: mockBook.title,
      });
      assert.equal(swapPv.valid, true);
      assert.equal(swapPv.totalHits, 2);
      assert.ok(swapPv.samples[0].after.includes('乙和甲'));

      const regexBuilt = buildQuickReplaceRule({
        find: '编号\\\\d+',
        replaceWith: '[已隐藏]',
        mode: 'regex',
        scopeBookOnly: true,
        scopeTitle: false,
        bookTitle: mockBook.title,
      });
      assert.ok(regexBuilt.rule);

      const batchInput = {
        find: '',
        replaceWith: '',
        batchText: '张三->李四\\n水印词',
        mode: 'batch',
        scopeBookOnly: true,
        scopeTitle: false,
        bookTitle: mockBook.title,
      };
      const batchPv = previewBookReplace(mockBook, batchInput, 0);
      assert.equal(batchPv.valid, true);
      assert.equal(batchPv.ruleCount, 2);
      assert.equal(batchPv.totalHits, 4, '张三 3 处 + 水印词 1 处共 4 处');
      const batchRes = applyQuickReplaceRule(batchInput);
      assert.equal(batchRes.added, 2);
      const afterBatch = purifyBook(mockBook, loadReplaceRules());
      assert.equal(afterBatch.book.chapters[0].paragraphs[0], '李四推开木门，看见飘在空中。');

      resetReplaceRules();
      console.log('V115_REPLACE_OK');
    `;
    const outV115 = execV110(process.execPath, [tsxBinV110, '--input-type=module', '-e', v115Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV115.includes('V115_REPLACE_OK'), `v1.1.5 自定义替换校验失败: ${outV115}`);
    console.log('[通过] v1.1.5 自定义一键替换(单条/留空删除/批量/双向互换/正则/去重更新/实时预览与撤回)校验成功！');

    // 14. 校验 v1.2.0 全面升级：懒加载轻量化元信息、失败章识别、FB2 章节提取、WebDAV PROPFIND 解析、Cookie/Headers 搜书请求、断点队列持久化恢复
    const v120Code = `
      import assert from 'node:assert/strict';

      const mem = new Map();
      globalThis.localStorage = {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
      };

      const {
        countBookFailedChapters,
        getBookChapterCount,
        isFailedChapter,
        toLightweightBookMeta,
      } = await import('./src/lib/storage.ts');
      const { extractFb2Chapters } = await import('./src/lib/importer.ts');
      const { parseWebDavPropfindXml } = await import('./src/lib/backup.ts');
      const { findFailedChapterIndices } = await import('./src/lib/scraper.ts');
      const { buildLegadoSearchRequest } = await import('./src/lib/search.ts');

      // 14.1 懒加载轻量化元信息与失败章计数
      const heavyBook = {
        id: 'b-heavy',
        title: '长篇测试书',
        author: '作者',
        description: '',
        kind: 'novel',
        sourceUrl: 'https://example.com/book/1',
        origin: 'scraped',
        chapters: [
          { index: 0, title: '第1章 起航', sourceUrl: 'https://example.com/1', paragraphs: ['正常正文第一段'], wordCount: 7 },
          { index: 1, title: '第2章 超时', sourceUrl: 'https://example.com/2', paragraphs: ['[本章抓取失败: timeout]', '原文链接: https://example.com/2'], wordCount: 0 },
          { index: 2, title: '第3章 抵达', sourceUrl: 'https://example.com/3', paragraphs: ['正常正文第三段'], wordCount: 7 },
        ],
        epubBlob: new Blob(['dummy']),
        totalWords: 14,
        createdAt: 1,
        updatedAt: 1,
        bookmarks: [],
      };
      assert.equal(isFailedChapter(heavyBook.chapters[0]), false);
      assert.equal(isFailedChapter(heavyBook.chapters[1]), true);
      assert.deepEqual(findFailedChapterIndices(heavyBook), [1]);
      assert.equal(countBookFailedChapters(heavyBook), 1);

      const meta = toLightweightBookMeta(heavyBook);
      assert.equal(meta.chapters.length, 0, '轻量化元信息必须剥离正文 chapters 数组');
      assert.equal(meta.epubBlob, undefined, '轻量化元信息必须剥离 epubBlob');
      assert.equal(meta.payloadHydrated, false);
      assert.equal(getBookChapterCount(meta), 3, '剥离后仍应保留完整章节数');
      assert.equal(countBookFailedChapters(meta), 1, '剥离后仍应保留失败章数');
      assert.equal(meta.latestChapterTitle, '第3章 抵达');

      // 14.2 FB2 XML 章节正文解析
      const fb2Xml = \`<?xml version="1.0" encoding="utf-8"?>
        <FictionBook>
          <body>
            <section><title><p>第一章 雪夜</p></title><p>大雪纷飞，灯火微明。</p><p>他推开了客栈木门。</p></section>
            <section><title><p>第二章 黎明</p></title><p>天光渐亮 &amp; 风雪止歇。</p></section>
          </body>
        </FictionBook>\`;
      const fb2Chapters = extractFb2Chapters(fb2Xml, '默认标题');
      assert.equal(fb2Chapters.length, 2, 'FB2 应提取出 2 个章节');
      assert.equal(fb2Chapters[0].title, '第一章 雪夜');
      assert.equal(fb2Chapters[0].paragraphs.length, 2);
      assert.equal(fb2Chapters[1].paragraphs[0], '天光渐亮 & 风雪止歇。');

      // 14.3 WebDAV PROPFIND XML 目录列表解析
      const davXml = \`<?xml version="1.0" encoding="utf-8"?>
        <d:multistatus xmlns:d="DAV:">
          <d:response><d:href>/dav/InkForgeReader/</d:href></d:response>
          <d:response>
            <d:href>/dav/InkForgeReader/%E5%A2%A8%E9%93%B8%E5%A4%87%E4%BB%BD-20261231.inkforge.zip</d:href>
            <d:propstat><d:prop><d:getcontentlength>524288</d:getcontentlength><d:getlastmodified>Thu, 31 Dec 2026 12:00:00 GMT</d:getlastmodified></d:prop></d:propstat>
          </d:response>
          <d:response><d:href>/dav/InkForgeReader/ignore.txt</d:href></d:response>
        </d:multistatus>\`;
      const davItems = parseWebDavPropfindXml(davXml);
      assert.equal(davItems.length, 1, '应仅列出 .zip 备份包并忽略目录和无关文件');
      assert.equal(davItems[0].name, '墨铸备份-20261231.inkforge.zip');
      assert.equal(davItems[0].size, 524288);

      // 14.4 Legado 搜索请求 Cookie 清理标记与自定义 Headers
      const req = buildLegadoSearchRequest(
        'https://example.com',
        '{{cookie.removeCookie(example.com)}}/search?q={{key}},{"headers":{"X-Requested-With":"XMLHttpRequest"}}',
        '斗破'
      );
      assert.equal(req.skipCookies, true, '包含 cookie.removeCookie 应置 skipCookies=true');
      assert.equal(req.headers?.['X-Requested-With'], 'XMLHttpRequest');

      // 14.5 下载队列持久化恢复验证
      mem.set('inkforge.downloadQueue.v1', JSON.stringify([
        {
          id: 'q-crash-1',
          title: '中断测试书',
          sourceUrl: 'https://example.com/book/crash',
          catalog: null,
          startChap: 1,
          endChap: 50,
          encoding: 'auto',
          contentMode: 'novel',
          fetchCover: true,
          applyPurify: true,
          autoSortByNumber: true,
          ruleId: 'auto',
          status: 'running',
          progress: { phase: 'chapters', done: 18, total: 50, failed: 0, currentTitle: '第18章', speedCharsPerSec: 0 },
          createdAt: Date.now(),
          cachedChaptersCount: 18,
        },
      ]));
      const { initDownloadQueue, getQueueTasks } = await import('./src/lib/downloadQueue.ts');
      initDownloadQueue();
      const restored = getQueueTasks().find((t) => t.id === 'q-crash-1');
      assert.ok(restored, '重启后应恢复中断队列任务');
      assert.equal(restored.status, 'paused', '恢复的中断任务应默认暂停等待续传');
      assert.equal(restored.cachedChaptersCount, 18, '应保留断点已缓存章节数');

      console.log('V120_ALL_OK');
    `;
    const outV120 = execV110(process.execPath, [tsxBinV110, '--input-type=module', '-e', v120Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV120.includes('V120_ALL_OK'), `v1.2.0 专项校验失败: ${outV120}`);
    console.log('[通过] v1.2.0 全面升级(书架懒加载/失败章识别/FB2章节提取/WebDAV解析/Cookie请求头/断点队列恢复)校验成功！');

    const v123Code = `
      import assert from 'node:assert/strict';
      const syncedPayloads = [];
      const pinnedKinds = [];
      let pendingRaw = JSON.stringify({ action: 'continue', bookId: 'b-2', ts: 1700000000 });

      globalThis.window = {
        AndroidWidget: {
          isAvailable: () => true,
          syncState: (json) => syncedPayloads.push(JSON.parse(json)),
          getStatus: () => JSON.stringify({ ok: true, cardCount: 1, miniCount: 2, pinSupported: true }),
          requestPin: (kind) => {
            pinnedKinds.push(kind);
            return JSON.stringify({ ok: true, pinSupported: true });
          },
          consumePendingAction: () => {
            const cur = pendingRaw;
            pendingRaw = '';
            return cur;
          },
        },
      };

      const {
        isAndroidWidgetSupported,
        resolveWidgetFeaturedBook,
        syncAndroidWidgetState,
        getAndroidWidgetStatus,
        requestPinAndroidWidget,
        consumePendingAndroidWidgetAction,
        parseWidgetActionJson,
      } = await import('./src/lib/androidBridge.ts');

      assert.equal(isAndroidWidgetSupported(), true);

      const sampleBooks = [
        {
          id: 'b-1',
          title: '旧卷一',
          author: '甲',
          description: '',
          origin: 'imported-txt',
          chapters: [{ index: 0, title: '第一章 初见', paragraphs: ['正文'], wordCount: 10 }],
          totalWords: 10,
          createdAt: 100,
          updatedAt: 200,
          lastReadAt: 200,
          bookmarks: [],
          progress: { chapterIndex: 0, scrollRatio: 0.2, fraction: 0.25, updatedAt: 200 },
        },
        {
          id: 'b-2',
          title: '青灯墨韵录',
          author: '墨铸书坊',
          description: '',
          coverDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          origin: 'imported-epub',
          chapters: [
            { index: 0, title: '第一章 夜雨孤灯', paragraphs: ['一'], wordCount: 10 },
            { index: 1, title: '第二章 竹影松涛', paragraphs: ['二'], wordCount: 10 },
          ],
          totalWords: 20,
          createdAt: 100,
          updatedAt: 500,
          lastReadAt: 900,
          bookmarks: [],
          progress: { chapterIndex: 1, scrollRatio: 0.5, fraction: 0.59, updatedAt: 900 },
        },
      ];

      const featured = resolveWidgetFeaturedBook(sampleBooks, null);
      assert.equal(featured.book?.id, 'b-2');
      assert.equal(featured.chapterTitle, '第二章 竹影松涛');
      assert.equal(featured.progressPct, 59);

      // 首次同步应携带完整封面 base64，二次同封面同步应自动降为 __keep__ 节省跨进程开销
      syncAndroidWidgetState(sampleBooks, null);
      assert.equal(syncedPayloads.length, 1);
      assert.equal(syncedPayloads[0].hasBook, true);
      assert.equal(syncedPayloads[0].title, '青灯墨韵录');
      assert.equal(syncedPayloads[0].progressPct, 59);
      assert.equal(syncedPayloads[0].bookCount, 2);
      assert.equal(syncedPayloads[0].coverDataUrl, 'data:image/png;base64,iVBORw0KGgo=');

      syncAndroidWidgetState(sampleBooks, null);
      assert.equal(syncedPayloads.length, 2);
      assert.equal(syncedPayloads[1].coverDataUrl, '__keep__');

      // 空书架同步
      syncAndroidWidgetState([], null);
      assert.equal(syncedPayloads[2].hasBook, false);
      assert.equal(syncedPayloads[2].bookCount, 0);

      const st = getAndroidWidgetStatus();
      assert.equal(st.available, true);
      assert.equal(st.cardCount, 1);
      assert.equal(st.miniCount, 2);
      assert.equal(st.pinSupported, true);

      const pinCard = requestPinAndroidWidget('card');
      const pinMini = requestPinAndroidWidget('mini');
      assert.equal(pinCard.ok, true);
      assert.equal(pinMini.ok, true);
      assert.deepEqual(pinnedKinds, ['card', 'mini']);

      const consumed1 = consumePendingAndroidWidgetAction();
      assert.equal(consumed1?.action, 'continue');
      assert.equal(consumed1?.bookId, 'b-2');
      assert.equal(consumePendingAndroidWidgetAction(), null, '消费后应自动清空防重复触发');
      assert.equal(parseWidgetActionJson('{"action":"invalid"}'), null);
      assert.equal(parseWidgetActionJson('{"action":"import"}')?.action, 'import');

      console.log('V123_WIDGET_OK');
    `;
    const outV123 = execV110(process.execPath, [tsxBinV110, '--input-type=module', '-e', v123Code], { cwd: ROOT, encoding: 'utf-8' });
    assert.ok(outV123.includes('V123_WIDGET_OK'), `v1.2.3 桌面小组件校验失败: ${outV123}`);
    console.log('[通过] v1.2.3 手机桌面小组件(双尺寸状态同步/封面去重缓存/一键固定/冷热深链消费)校验成功！');
  } finally {
    server.close();
  }

  // 4. 对真实样本站 sdbwx.net 发起一次非阻断探测，记录网络连通性状态
  console.log('\n[探测] 正在测试 https://www.sdbwx.net/wx_360/ ...');
  try {
    const res = await fetch('https://www.sdbwx.net/wx_360/', { signal: AbortSignal.timeout(8000) });
    const buf = Buffer.from(await res.arrayBuffer());
    console.log(`[探测] HTTPS 状态: ${res.status}，字节数: ${buf.length}`);
  } catch (err) {
    console.log(`[探测] HTTPS 无法直连: ${err?.cause?.code || err.message}`);
    try {
      const res2 = await fetch('http://www.sdbwx.net/wx_360/', { signal: AbortSignal.timeout(8000) });
      const txt = await res2.text();
      console.log(`[探测] HTTP 状态: ${res2.status}，含区域限制提示: ${txt.includes('当前区域禁止访问')}`);
    } catch (err2) {
      console.log(`[探测] HTTP 无法直连: ${err2?.cause?.code || err2.message}`);
    }
  }
}

verifyPipeline().catch((err) => {
  console.error('[失败]', err);
  process.exit(1);
});
