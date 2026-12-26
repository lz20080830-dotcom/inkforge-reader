import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import iconv from 'iconv-lite';

const PORT = Number(process.env.PORT || 3456);
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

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

function decompress(buf: Buffer, encoding?: string): Buffer {
  const enc = (encoding || '').toLowerCase();
  if (enc.includes('gzip')) return zlib.gunzipSync(buf);
  if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
  if (enc.includes('deflate')) {
    try {
      return zlib.inflateSync(buf);
    } catch {
      return zlib.inflateRawSync(buf);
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

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function fetchRaw(
  targetUrl: string,
  referer?: string,
  redirectsLeft = 8,
  options?: { method?: string; body?: string; contentType?: string; timeoutMs?: number }
): Promise<{ status: number; finalUrl: string; contentType: string; buffer: Buffer }> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new Error(`无效网址: ${targetUrl}`));
      return;
    }

    const method = (options?.method || 'GET').toUpperCase();
    const isPost = method === 'POST';
    const postPayload = isPost ? Buffer.from(options?.body || '', 'utf-8') : null;
    const timeoutMs = Math.max(3000, Math.min(60000, options?.timeoutMs || 25000));

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      {
        method,
        timeout: timeoutMs,
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br',
          ...(referer ? { Referer: referer } : {}),
          ...(isPost && postPayload
            ? {
                'Content-Type': options?.contentType || 'application/x-www-form-urlencoded',
                'Content-Length': String(postPayload.length),
              }
            : {}),
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if (location && [301, 302, 303, 307, 308].includes(status) && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(location, targetUrl).toString();
          fetchRaw(nextUrl, referer || targetUrl, redirectsLeft - 1, {
            timeoutMs,
            method: status === 307 || status === 308 ? method : 'GET',
            body: status === 307 || status === 308 ? options?.body : undefined,
            contentType: status === 307 || status === 308 ? options?.contentType : undefined,
          }).then(resolve, reject);
          return;
        }

        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const raw = Buffer.concat(chunks);
            const ce = Array.isArray(res.headers['content-encoding'])
              ? res.headers['content-encoding'][0]
              : res.headers['content-encoding'];
            const buffer = decompress(raw, ce);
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
    if (postPayload) req.write(postPayload);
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

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (reqUrl.pathname === '/api/health') {
    sendJson(res, 200, { ok: true, service: 'inkforge-reader-proxy', version: '1.0.0' });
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

    if (req.method === 'POST') {
      try {
        const rawJson = await readRequestBody(req);
        const payload = JSON.parse(rawJson || '{}') as Record<string, unknown>;
        target = typeof payload.url === 'string' ? payload.url : target;
        encodingHint = typeof payload.encoding === 'string' ? payload.encoding : encodingHint;
        referer = typeof payload.referer === 'string' ? payload.referer : referer;
        method = typeof payload.method === 'string' ? payload.method : 'GET';
        body = typeof payload.body === 'string' ? payload.body : undefined;
        contentType = typeof payload.contentType === 'string' ? payload.contentType : undefined;
        timeoutMs = typeof payload.timeoutMs === 'number' ? payload.timeoutMs : undefined;
      } catch {
        sendJson(res, 400, { error: '请求体 JSON 解析失败' });
        return;
      }
    }

    if (!target) {
      sendJson(res, 400, { error: '缺少 url 参数' });
      return;
    }
    try {
      const expandedUrl = expandGbkPlaceholders(target);
      const expandedBody = body ? expandGbkPlaceholders(body) : undefined;
      const raw = await fetchRaw(expandedUrl, referer, 8, {
        method,
        body: expandedBody,
        contentType,
        timeoutMs,
      });
      const { html, encoding } = decodeBuffer(raw.buffer, raw.contentType, encodingHint);
      sendJson(res, 200, {
        status: raw.status,
        finalUrl: raw.finalUrl,
        contentType: raw.contentType,
        detectedEncoding: encoding,
        html,
        errorHint: diagnoseError(raw.status, html),
      });
    } catch (err) {
      sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (reqUrl.pathname === '/api/fetch-binary') {
    const target = reqUrl.searchParams.get('url') || '';
    const referer = reqUrl.searchParams.get('referer') || undefined;
    if (!target) {
      sendJson(res, 400, { error: '缺少 url 参数' });
      return;
    }
    try {
      const raw = await fetchRaw(target, referer);
      if (raw.buffer.length > 15 * 1024 * 1024) {
        sendJson(res, 413, { error: '资源体积超过 15MB 限制' });
        return;
      }
      let mime = (raw.contentType.split(';')[0].trim() || 'application/octet-stream').toLowerCase();
      if (!mime.startsWith('image/')) {
        const sniffed = sniffImageMime(raw.buffer);
        if (sniffed) mime = sniffed;
      }
      sendJson(res, 200, {
        status: raw.status,
        finalUrl: raw.finalUrl,
        contentType: mime,
        dataUrl: `data:${mime};base64,${raw.buffer.toString('base64')}`,
      });
    } catch (err) {
      sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  sendJson(res, 404, { error: '接口不存在' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[墨铸阅读] 本地抓取代理服务已启动: http://127.0.0.1:${PORT}`);
});
