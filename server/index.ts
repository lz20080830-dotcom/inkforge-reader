import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import iconv from 'iconv-lite';

const MAX_JSON_REQ_BYTES = 256 * 1024;
const MAX_WEBDAV_REQ_BYTES = 20 * 1024 * 1024;
const MAX_FETCH_RESP_BYTES = 15 * 1024 * 1024;
const MAX_WEBDAV_RESP_BYTES = 64 * 1024 * 1024;
const MAX_DECOMPRESS_BYTES = 20 * 1024 * 1024;
const ALLOW_PRIVATE_PROXY = process.env.INKFORGE_ALLOW_PRIVATE_PROXY === '1';

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '').split('%')[0];
  const ver = net.isIP(ip);
  if (ver === 4) return isPrivateIpv4(ip);
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateIpv4(mapped);
    }
    const head = ip.split(':')[0] || '';
    if (/^(fc|fd|ff)/.test(head)) return true;
    if (/^fe[89ab]/.test(head)) return true;
    return false;
  }
  return true;
}

async function assertSafeTargetUrl(parsed: URL, allowPrivateNetwork: boolean): Promise<void> {
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不支持的协议: ${parsed.protocol}`);
  }
  if (allowPrivateNetwork || ALLOW_PRIVATE_PROXY) return;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new Error('安全策略：禁止抓取本机或内网地址');
  }
  if (net.isIP(host.replace(/^\[/, '').replace(/\]$/, ''))) {
    if (isPrivateIp(host)) {
      throw new Error('安全策略：禁止抓取本机或内网地址');
    }
    return;
  }
  try {
    const addrs = await dns.lookup(host, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) {
      throw new Error('安全策略：目标域名解析到内网或回环地址，已拦截');
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('安全策略：')) throw err;
    // DNS 临时解析异常交由后续 socket 连接统一报错
  }
}

function resolveAllowedOrigin(req: http.IncomingMessage): string | null {
  const origin = req.headers.origin;
  if (!origin) return null;
  try {
    const u = new URL(origin);
    if (u.protocol === 'tauri:' && u.hostname === 'localhost') return origin;
    if (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' ||
        u.hostname === '127.0.0.1' ||
        u.hostname === '[::1]' ||
        u.hostname === '::1' ||
        u.hostname === 'tauri.localhost')
    ) {
      return origin;
    }
  } catch {
    // invalid origin
  }
  return null;
}

function stripSensitiveHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === 'authorization' || lower === 'cookie') continue;
    clean[k] = v;
  }
  return clean;
}

const PORT = Number(process.env.PORT || 3456);
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 30_000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 30_000 });
const hostCookieJar = new Map<string, Map<string, string>>();

function storeSetCookies(hostname: string, setCookieHeaders?: string | string[]) {
  if (!setCookieHeaders) return;
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  let jar = hostCookieJar.get(hostname);
  if (!jar) {
    jar = new Map<string, string>();
    hostCookieJar.set(hostname, jar);
  }
  for (const raw of list) {
    const first = raw.split(';')[0]?.trim();
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const k = first.slice(0, eq).trim();
    const v = first.slice(eq + 1).trim();
    if (k) jar.set(k, v);
  }
  if (hostCookieJar.size > 300) {
    const firstKey = hostCookieJar.keys().next().value;
    if (firstKey) hostCookieJar.delete(firstKey);
  }
}

function getCookieHeader(hostname: string): string | undefined {
  const jar = hostCookieJar.get(hostname);
  if (!jar || jar.size === 0) return undefined;
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function detectClientRedirect(html: string, baseUrl: string): string | null {
  if (html.length > 24576) return null;
  const metaMatch = html.match(
    /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]+content\s*=\s*["'][^"']*url\s*=\s*([^"';>\s]+)/i
  );
  if (metaMatch?.[1]) {
    try {
      const next = new URL(metaMatch[1], baseUrl);
      if ((next.protocol === 'http:' || next.protocol === 'https:') && next.toString() !== baseUrl) {
        return next.toString();
      }
    } catch {
      // ignore
    }
  }
  if (html.length < 4096) {
    const jsMatch = html.match(
      /(?:window\.)?location(?:\.href\s*=|\s*\.replace\s*\()\s*["']([^"']+)["']/i
    );
    if (jsMatch?.[1]) {
      try {
        const next = new URL(jsMatch[1], baseUrl);
        if ((next.protocol === 'http:' || next.protocol === 'https:') && next.toString() !== baseUrl) {
          return next.toString();
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function normalizeEncoding(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (['gbk', 'gb2312', 'gb18030', 'cp936', 'x-gbk', 'gb_2312'].includes(lower)) {
    return 'gb18030';
  }
  if (lower === 'utf8' || lower === 'utf-8') return 'utf-8';
  return iconv.encodingExists(lower) ? lower : 'utf-8';
}

function detectCharsetFromHeader(ct: string): string | null {
  const match = ct.match(/charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i);
  return match ? match[1] : null;
}

function detectCharsetFromHead(buf: Buffer): string | null {
  const head = buf.subarray(0, 4096).toString('latin1');
  const match = head.match(/charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i);
  return match ? match[1] : null;
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buf);
    return true;
  } catch {
    return false;
  }
}

function decodeBuffer(buf: Buffer, contentType: string, hint?: string): { html: string; encoding: string } {
  if (hint && hint.trim() && hint.trim().toLowerCase() !== 'auto') {
    const enc = normalizeEncoding(hint);
    return { html: iconv.decode(buf, enc), encoding: enc };
  }

  const metaCs = detectCharsetFromHead(buf);
  if (metaCs) {
    const enc = normalizeEncoding(metaCs);
    if (enc === 'utf-8' && !isValidUtf8(buf)) {
      return { html: iconv.decode(buf, 'gb18030'), encoding: 'gb18030' };
    }
    return { html: iconv.decode(buf, enc), encoding: enc };
  }

  const hdrCs = detectCharsetFromHeader(contentType);
  if (hdrCs) {
    const enc = normalizeEncoding(hdrCs);
    if (enc === 'utf-8' && !isValidUtf8(buf)) {
      return { html: iconv.decode(buf, 'gb18030'), encoding: 'gb18030' };
    }
    return { html: iconv.decode(buf, enc), encoding: enc };
  }

  if (isValidUtf8(buf)) {
    return { html: buf.toString('utf-8'), encoding: 'utf-8' };
  }
  return { html: iconv.decode(buf, 'gb18030'), encoding: 'gb18030' };
}

function diagnoseError(status: number, html: string): string | undefined {
  if (status === 403 && (html.includes('当前区域禁止访问') || html.includes('ceracdn') || html.includes('Forbidden'))) {
    return '目标站点拒绝当前出口 IP 访问（HTTP 403 / 区域限制）。若开启了海外代理或 VPN，请切换直连或关闭代理后重试。';
  }
  if (status === 403) return '目标站点返回 HTTP 403，可能触发了反爬校验或地区限制。';
  if (status === 404) return '目标页面不存在（HTTP 404），请检查网址是否正确。';
  if (status === 429) return '请求过于频繁（HTTP 429），请调低并发或增大间隔。';
  if (status >= 500) return `目标服务器异常（HTTP ${status}），请稍后重试。`;
  return undefined;
}

function decompress(buf: Buffer, encoding?: string, maxOutputBytes = MAX_DECOMPRESS_BYTES): Buffer {
  const enc = (encoding || '').toLowerCase();
  if (enc.includes('gzip')) return zlib.gunzipSync(buf, { maxOutputLength: maxOutputBytes });
  if (enc.includes('br')) return zlib.brotliDecompressSync(buf, { maxOutputLength: maxOutputBytes });
  if (enc.includes('deflate')) {
    try {
      return zlib.inflateSync(buf, { maxOutputLength: maxOutputBytes });
    } catch {
      return zlib.inflateRawSync(buf, { maxOutputLength: maxOutputBytes });
    }
  }
  return buf;
}

function encodeGbkPercent(input: string): string {
  const buf = iconv.encode(input, 'gb18030');
  let out = '';
  for (const b of buf) {
    if (
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      b === 0x2d ||
      b === 0x5f ||
      b === 0x2e ||
      b === 0x7e
    ) {
      out += String.fromCharCode(b);
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

function expandGbkPlaceholders(text: string): string {
  return text.replace(/\{\{gbk:([\s\S]*?)\}\}/g, (_, kw: string) => encodeGbkPercent(kw));
}

function readRequestBody(req: http.IncomingMessage, maxBytes = MAX_JSON_REQ_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error(`请求体超过 ${(maxBytes / 1024).toFixed(0)} KB 限制`);
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf-8'));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function fetchRaw(
  targetUrl: string,
  referer?: string,
  redirectsLeft = 8,
  options?: {
    method?: string;
    body?: string | Buffer;
    contentType?: string;
    timeoutMs?: number;
    headers?: Record<string, string>;
    skipCookies?: boolean;
    maxBytes?: number;
    allowPrivateNetwork?: boolean;
  }
): Promise<{ status: number; finalUrl: string; contentType: string; buffer: Buffer }> {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error(`无效网址: ${targetUrl}`);
  }
  const allowPrivate = Boolean(options?.allowPrivateNetwork);
  await assertSafeTargetUrl(parsed, allowPrivate);
  const maxBytes = options?.maxBytes ?? MAX_FETCH_RESP_BYTES;

  return new Promise((resolve, reject) => {

    const method = (options?.method || 'GET').toUpperCase();
    const hasBody = options?.body !== undefined && options?.body !== null;
    const payload = hasBody
      ? Buffer.isBuffer(options?.body)
        ? options.body
        : Buffer.from(options?.body || '', 'utf-8')
      : null;
    const timeoutMs = Math.max(3000, Math.min(180000, options?.timeoutMs || 25000));
    const useCookies = !options?.skipCookies;
    const cookieHeader = useCookies ? getCookieHeader(parsed.hostname) : undefined;

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      {
        method,
        agent: parsed.protocol === 'https:' ? httpsAgent : httpAgent,
        timeout: timeoutMs,
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br',
          ...(referer ? { Referer: referer } : {}),
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          ...(payload
            ? {
                'Content-Type': options?.contentType || 'application/x-www-form-urlencoded',
                'Content-Length': String(payload.length),
              }
            : {}),
          ...(options?.headers || {}),
        },
      },
      (res) => {
        if (useCookies) {
          storeSetCookies(parsed.hostname, res.headers['set-cookie']);
        }
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if (location && [301, 302, 303, 307, 308].includes(status) && redirectsLeft > 0) {
          res.resume();
          let nextParsed: URL;
          try {
            nextParsed = new URL(location, targetUrl);
          } catch {
            reject(new Error(`重定向地址无效: ${location}`));
            return;
          }
          const sameOrigin = nextParsed.origin === parsed.origin;
          fetchRaw(nextParsed.toString(), referer || targetUrl, redirectsLeft - 1, {
            timeoutMs,
            headers: sameOrigin ? options?.headers : stripSensitiveHeaders(options?.headers),
            skipCookies: options?.skipCookies,
            maxBytes,
            allowPrivateNetwork: allowPrivate,
            method: status === 307 || status === 308 ? method : 'GET',
            body: status === 307 || status === 308 ? options?.body : undefined,
            contentType: status === 307 || status === 308 ? options?.contentType : undefined,
          }).then(resolve, reject);
          return;
        }

        const contentLengthHeader = Number(res.headers['content-length'] || 0);
        if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxBytes) {
          const err = new Error(`资源体积超过 ${(maxBytes / (1024 * 1024)).toFixed(0)}MB 限制`);
          res.destroy(err);
          req.destroy(err);
          reject(err);
          return;
        }

        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        let settled = false;
        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            settled = true;
            const err = new Error(`资源体积超过 ${(maxBytes / (1024 * 1024)).toFixed(0)}MB 限制`);
            res.destroy(err);
            req.destroy(err);
            reject(err);
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(new Error(`读取上游响应流失败: ${err.message}`));
          }
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          try {
            const raw = Buffer.concat(chunks);
            const ce = Array.isArray(res.headers['content-encoding'])
              ? res.headers['content-encoding'][0]
              : res.headers['content-encoding'];
            const buffer = decompress(raw, ce, Math.max(maxBytes, MAX_DECOMPRESS_BYTES));
            const ct = Array.isArray(res.headers['content-type'])
              ? res.headers['content-type'][0]
              : res.headers['content-type'] || '';
            resolve({ status, finalUrl: targetUrl, contentType: ct, buffer });
          } catch (err) {
            reject(err);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('请求超时，目标站点响应过慢或网络不可达。'));
    });
    req.on('error', (err) => {
      const msg = err.message || String(err);
      if (/tls|ssl|socket disconnected|econnreset|eof/i.test(msg)) {
        reject(new Error(`TLS/连接被目标站点断开（若开启了代理/VPN，部分国内小说站会拦截海外代理，请直连重试）。原始信息: ${msg}`));
        return;
      }
      reject(new Error(`网络请求失败: ${msg}`));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function sniffImageMime(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf.length >= 6) {
    const head6 = buf.subarray(0, 6).toString('ascii');
    if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function sendJson(req: http.IncomingMessage, res: http.ServerResponse, status: number, payload: unknown) {
  const allowedOrigin = resolveAllowedOrigin(req);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    Vary: 'Origin',
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

const server = http.createServer(async (req, res) => {
  const allowedOrigin = resolveAllowedOrigin(req);
  if (req.headers.origin && !allowedOrigin) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', Vary: 'Origin' });
    res.end(JSON.stringify({ error: '禁止跨域访问本地代理服务' }));
    return;
  }
  if (req.method === 'OPTIONS') {
    const headers: Record<string, string> = {
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      Vary: 'Origin',
    };
    if (allowedOrigin) headers['Access-Control-Allow-Origin'] = allowedOrigin;
    res.writeHead(204, headers);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (reqUrl.pathname === '/api/health') {
    sendJson(req, res, 200, { ok: true, service: 'inkforge-reader-proxy', version: '1.0.0' });
    return;
  }

  if (reqUrl.pathname === '/api/fetch') {
    let target = reqUrl.searchParams.get('url') || '';
    let encodingHint = reqUrl.searchParams.get('encoding') || undefined;
    let referer = reqUrl.searchParams.get('referer') || undefined;
    let method = 'GET';
    let body: string | undefined;
    let contentType: string | undefined;
    let timeoutMs: number | undefined;
    let headers: Record<string, string> | undefined;
    let skipCookies = false;

    if (req.method === 'POST') {
      try {
        const rawJson = await readRequestBody(req, MAX_JSON_REQ_BYTES);
        const payload = JSON.parse(rawJson || '{}') as Record<string, unknown>;
        target = typeof payload.url === 'string' ? payload.url : target;
        encodingHint = typeof payload.encoding === 'string' ? payload.encoding : encodingHint;
        referer = typeof payload.referer === 'string' ? payload.referer : referer;
        method = typeof payload.method === 'string' ? payload.method : 'GET';
        body = typeof payload.body === 'string' ? payload.body : undefined;
        contentType = typeof payload.contentType === 'string' ? payload.contentType : undefined;
        timeoutMs = typeof payload.timeoutMs === 'number' ? payload.timeoutMs : undefined;
        if (payload.headers && typeof payload.headers === 'object') {
          headers = payload.headers as Record<string, string>;
        }
        skipCookies = Boolean(payload.skipCookies);
      } catch {
        sendJson(req, res, 400, { error: '请求体 JSON 解析失败或体积超限' });
        return;
      }
    }

    if (!target) {
      sendJson(req, res, 400, { error: '缺少 url 参数' });
      return;
    }
    try {
      let currentUrl = expandGbkPlaceholders(target);
      let currentReferer = referer;
      const expandedBody = body ? expandGbkPlaceholders(body) : undefined;
      let raw = await fetchRaw(currentUrl, currentReferer, 8, {
        method,
        body: expandedBody,
        contentType,
        timeoutMs,
        headers,
        skipCookies,
      });
      let decoded = decodeBuffer(raw.buffer, raw.contentType, encodingHint);
      for (let hop = 0; hop < 2 && raw.status < 400; hop++) {
        const nextUrl = detectClientRedirect(decoded.html, raw.finalUrl);
        if (!nextUrl) break;
        currentReferer = raw.finalUrl;
        currentUrl = nextUrl;
        raw = await fetchRaw(currentUrl, currentReferer, 8, {
          method: 'GET',
          timeoutMs,
          headers,
          skipCookies,
        });
        decoded = decodeBuffer(raw.buffer, raw.contentType, encodingHint);
      }
      sendJson(req, res, 200, {
        status: raw.status,
        finalUrl: raw.finalUrl,
        contentType: raw.contentType,
        detectedEncoding: decoded.encoding,
        html: decoded.html,
        errorHint: diagnoseError(raw.status, decoded.html),
      });
    } catch (err) {
      sendJson(req, res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (reqUrl.pathname === '/api/webdav' && req.method === 'POST') {
    try {
      const rawJson = await readRequestBody(req, MAX_WEBDAV_REQ_BYTES);
      const payload = JSON.parse(rawJson || '{}') as Record<string, unknown>;
      const target = typeof payload.url === 'string' ? payload.url : '';
      const method = typeof payload.method === 'string' ? payload.method : 'PROPFIND';
      if (!target) {
        sendJson(req, res, 400, { error: '缺少 WebDAV url 参数' });
        return;
      }
      const extraHeaders: Record<string, string> = {};
      if (typeof payload.username === 'string' && payload.username) {
        const pass = typeof payload.password === 'string' ? payload.password : '';
        extraHeaders.Authorization = `Basic ${Buffer.from(`${payload.username}:${pass}`, 'utf-8').toString('base64')}`;
      }
      if (typeof payload.depth === 'string' && payload.depth) {
        extraHeaders.Depth = payload.depth;
      }
      const bodyBuf =
        typeof payload.bodyBase64 === 'string'
          ? Buffer.from(payload.bodyBase64, 'base64')
          : typeof payload.bodyText === 'string'
            ? Buffer.from(payload.bodyText, 'utf-8')
            : undefined;
      const raw = await fetchRaw(target, undefined, 5, {
        method,
        body: bodyBuf,
        contentType: typeof payload.contentType === 'string' ? payload.contentType : undefined,
        timeoutMs: typeof payload.timeoutSecs === 'number' ? payload.timeoutSecs * 1000 : 60000,
        headers: extraHeaders,
        skipCookies: true,
        maxBytes: MAX_WEBDAV_RESP_BYTES,
        allowPrivateNetwork: true,
      });
      const asBase64 = Boolean(payload.responseAsBase64);
      sendJson(req, res, 200, {
        status: raw.status,
        ok: raw.status >= 200 && raw.status < 300,
        contentType: raw.contentType,
        bodyText: asBase64 ? '' : raw.buffer.toString('utf-8'),
        bodyBase64: asBase64 ? raw.buffer.toString('base64') : undefined,
      });
    } catch (err) {
      sendJson(req, res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (reqUrl.pathname === '/api/fetch-binary') {
    const target = reqUrl.searchParams.get('url') || '';
    const referer = reqUrl.searchParams.get('referer') || undefined;
    if (!target) {
      sendJson(req, res, 400, { error: '缺少 url 参数' });
      return;
    }
    try {
      const raw = await fetchRaw(target, referer, 8, { maxBytes: MAX_FETCH_RESP_BYTES });
      let mime = (raw.contentType.split(';')[0].trim() || 'application/octet-stream').toLowerCase();
      if (!mime.startsWith('image/')) {
        const sniffed = sniffImageMime(raw.buffer);
        if (sniffed) mime = sniffed;
      }
      sendJson(req, res, 200, {
        status: raw.status,
        finalUrl: raw.finalUrl,
        contentType: mime,
        dataUrl: `data:${mime};base64,${raw.buffer.toString('base64')}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(req, res, msg.includes('超过') ? 413 : 502, { error: msg });
    }
    return;
  }

  sendJson(req, res, 404, { error: '接口不存在' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[墨铸阅读] 本地抓取代理服务已启动: http://127.0.0.1:${PORT}`);
});
