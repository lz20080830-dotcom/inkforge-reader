import { invoke } from '@tauri-apps/api/core';
import type { EncodingOption, FetchBinaryResponse, FetchHtmlResponse } from '../types';

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isAndroidEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
}

export interface WebDavResponse {
  status: number;
  ok: boolean;
  contentType: string;
  bodyText: string;
  bodyBase64?: string;
}

export async function fetchHtml(
  url: string,
  options: {
    encoding?: EncodingOption;
    referer?: string;
    retries?: number;
    method?: 'GET' | 'POST';
    body?: string;
    contentType?: string;
    timeoutMs?: number;
    headers?: Record<string, string>;
    skipCookies?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<FetchHtmlResponse> {
  const {
    encoding = 'auto',
    referer,
    retries = 2,
    method = 'GET',
    body,
    contentType,
    timeoutMs,
    headers,
    skipCookies,
    signal,
  } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw new Error('请求已取消');
    try {
      let result: FetchHtmlResponse;
      if (isTauriEnvironment()) {
        result = await invoke<FetchHtmlResponse>('native_fetch_html', {
          url,
          encodingHint: encoding === 'auto' ? null : encoding,
          referer: referer || null,
          method: method === 'POST' ? 'POST' : null,
          body: body ?? null,
          contentType: contentType ?? null,
          timeoutSecs: timeoutMs ? Math.max(3, Math.ceil(timeoutMs / 1000)) : null,
          headers: headers ?? null,
          skipCookies: skipCookies ?? null,
        });
      } else {
        const usePostProxy =
          method === 'POST' || Boolean(body) || Boolean(timeoutMs) || Boolean(headers) || Boolean(skipCookies);
        const resp = usePostProxy
          ? await fetch('/api/fetch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                url,
                encoding: encoding === 'auto' ? undefined : encoding,
                referer: referer || undefined,
                method,
                body,
                contentType,
                timeoutMs,
                headers,
                skipCookies,
              }),
              signal,
            })
          : await fetch(
              `/api/fetch?${new URLSearchParams({
                url,
                ...(encoding !== 'auto' ? { encoding } : {}),
                ...(referer ? { referer } : {}),
              }).toString()}`,
              { signal }
            );
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || `代理请求失败 (HTTP ${resp.status})`);
        }
        result = data as FetchHtmlResponse;
      }

      if (result.errorHint && result.status >= 400) {
        throw new Error(result.errorHint);
      }
      if (result.status >= 400) {
        throw new Error(`目标页面返回 HTTP ${result.status}`);
      }
      return result;
    } catch (err) {
      lastError = err;
      if (signal?.aborted) break;
      const msg = err instanceof Error ? err.message : String(err);
      // 403 区域封锁 / 404 不存在无需反复重试
      if (/HTTP 403|HTTP 404|区域限制|当前区域禁止访问/.test(msg)) {
        break;
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchAudioAsDataUrl(url: string, referer?: string): Promise<string | undefined> {
  try {
    let result: FetchBinaryResponse;
    if (isTauriEnvironment()) {
      result = await invoke<FetchBinaryResponse>('native_fetch_binary', {
        url,
        referer: referer || null,
      });
    } else {
      const params = new URLSearchParams({ url });
      if (referer) params.set('referer', referer);
      const resp = await fetch(`/api/fetch-binary?${params.toString()}`);
      if (!resp.ok) return undefined;
      result = (await resp.json()) as FetchBinaryResponse;
    }
    if (result.status >= 200 && result.status < 300 && typeof result.dataUrl === 'string') {
      if (result.dataUrl.startsWith('data:audio/')) {
        return result.dataUrl;
      }
      if (result.dataUrl.startsWith('data:application/octet-stream;base64,')) {
        return result.dataUrl.replace('data:application/octet-stream;base64,', 'data:audio/mpeg;base64,');
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function fetchBinaryAsDataUrl(url: string, referer?: string): Promise<string | undefined> {
  try {
    let result: FetchBinaryResponse;
    if (isTauriEnvironment()) {
      result = await invoke<FetchBinaryResponse>('native_fetch_binary', {
        url,
        referer: referer || null,
      });
    } else {
      const params = new URLSearchParams({ url });
      if (referer) params.set('referer', referer);
      const resp = await fetch(`/api/fetch-binary?${params.toString()}`);
      if (!resp.ok) return undefined;
      result = (await resp.json()) as FetchBinaryResponse;
    }
    if (result.status >= 200 && result.status < 300 && result.dataUrl.startsWith('data:image/')) {
      return result.dataUrl;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function dataUrlToBlob(dataUrl: string): { blob: Blob; mime: string } | undefined {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) return undefined;
  const mime = match[1].toLowerCase();
  const base64 = match[2];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { blob: new Blob([bytes], { type: mime }), mime };
}

export async function fetchBinaryAsBlob(
  url: string,
  referer?: string,
  retries = 1
): Promise<{ blob: Blob; mime: string } | undefined> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      let result: FetchBinaryResponse;
      if (isTauriEnvironment()) {
        result = await invoke<FetchBinaryResponse>('native_fetch_binary', {
          url,
          referer: referer || null,
        });
      } else {
        const params = new URLSearchParams({ url });
        if (referer) params.set('referer', referer);
        const resp = await fetch(`/api/fetch-binary?${params.toString()}`);
        if (resp.status === 403 || resp.status === 404) return undefined;
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        result = (await resp.json()) as FetchBinaryResponse;
      }
      if (result.status === 403 || result.status === 404) return undefined;
      if (result.status >= 200 && result.status < 300 && result.dataUrl.startsWith('data:image/')) {
        return dataUrlToBlob(result.dataUrl);
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    } catch {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  }
  return undefined;
}

export async function webdavRequest(options: {
  url: string;
  method: string;
  username?: string;
  password?: string;
  bodyBase64?: string;
  bodyText?: string;
  contentType?: string;
  depth?: string;
  responseAsBase64?: boolean;
  timeoutSecs?: number;
}): Promise<WebDavResponse> {
  if (isTauriEnvironment()) {
    return invoke<WebDavResponse>('native_webdav_request', {
      url: options.url,
      method: options.method,
      username: options.username ?? null,
      password: options.password ?? null,
      bodyBase64: options.bodyBase64 ?? null,
      bodyText: options.bodyText ?? null,
      contentType: options.contentType ?? null,
      depth: options.depth ?? null,
      responseAsBase64: options.responseAsBase64 ?? false,
      timeoutSecs: options.timeoutSecs ?? 60,
    });
  }

  const resp = await fetch('/api/webdav', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error || `WebDAV 代理请求失败 (HTTP ${resp.status})`);
  }
  return data as WebDavResponse;
}
