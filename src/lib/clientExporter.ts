import { invoke } from '@tauri-apps/api/core';
import { exportBookBlob } from './exporters';
import { isAndroidEnvironment, isTauriEnvironment } from './fetcher';
import { purifyBook } from './purify';
import { hydrateBook, loadReaderSettings } from './storage';
import './androidBridge';
import type { BookRecord, ExportFormat, SaveFileResponse } from '../types';

export interface ExportResult {
  success: boolean;
  cancelled?: boolean;
  message: string;
  savedPath?: string;
}

function inferMimeType(filename: string, blobType?: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.epub')) return 'application/epub+zip';
  if (lower.endsWith('.cbz')) return 'application/vnd.comicbook+zip';
  if (lower.endsWith('.txt')) return 'text/plain;charset=utf-8';
  if (lower.endsWith('.md')) return 'text/markdown;charset=utf-8';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html;charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json;charset=utf-8';
  return blobType || 'application/octet-stream';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('读取导出数据失败'));
    reader.readAsDataURL(blob);
  });
}

function triggerWebDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 4000);
}

const ANDROID_EXPORT_CHUNK_BYTES = 1536 * 1024; // 1.5MB 分块流式传输，避免大漫画导出 OOM

async function saveViaAndroidChunkedBridge(
  blob: Blob,
  filename: string,
  mimeType: string,
  preferShareOnAndroid: boolean
): Promise<ExportResult | null> {
  const bridge = window.AndroidExporter;
  if (
    !bridge ||
    typeof bridge.beginSaveSession !== 'function' ||
    typeof bridge.appendSaveChunk !== 'function' ||
    typeof bridge.finishSaveSession !== 'function'
  ) {
    return null;
  }

  let sessionId = '';
  try {
    const startRes = JSON.parse(
      bridge.beginSaveSession(filename, mimeType, preferShareOnAndroid) || '{}'
    ) as { ok?: boolean; sessionId?: string; error?: string };
    if (!startRes.ok || !startRes.sessionId) {
      return null;
    }
    sessionId = startRes.sessionId;

    for (let offset = 0; offset < blob.size; offset += ANDROID_EXPORT_CHUNK_BYTES) {
      const slice = blob.slice(offset, Math.min(blob.size, offset + ANDROID_EXPORT_CHUNK_BYTES));
      const chunkB64 = await blobToBase64(slice);
      const appendRes = JSON.parse(bridge.appendSaveChunk(sessionId, chunkB64) || '{}') as {
        ok?: boolean;
        error?: string;
      };
      if (!appendRes.ok) {
        throw new Error(appendRes.error || '分块写入失败');
      }
    }

    const finRes = JSON.parse(bridge.finishSaveSession(sessionId) || '{}') as {
      ok?: boolean;
      savedPath?: string;
      error?: string;
    };
    if (!finRes.ok) {
      throw new Error(finRes.error || '完成分块保存失败');
    }
    return {
      success: true,
      savedPath: finRes.savedPath,
      message: preferShareOnAndroid
        ? `已调起系统分享：${filename}`
        : `已保存到手机「下载/InkForgeReader」：${filename}`,
    };
  } catch {
    if (sessionId) {
      try {
        bridge.abortSaveSession?.(sessionId);
      } catch {
        // ignore
      }
    }
    return null;
  }
}

async function saveViaPlatformChain(
  blob: Blob,
  filename: string,
  options: { preferShareOnAndroid?: boolean; useDialogOnDesktop?: boolean; shareTitle?: string } = {}
): Promise<ExportResult> {
  const { preferShareOnAndroid = false, useDialogOnDesktop = true, shareTitle } = options;
  const mimeType = inferMimeType(filename, blob.type);

  if (isTauriEnvironment()) {
    const isAndroid = isAndroidEnvironment();

    if (isAndroid) {
      // 1. 优先使用分块流式传输原生桥（大文件如高清漫画 CBZ/EPUB 不再 OOM）
      if (window.AndroidExporter) {
        const chunkedResult = await saveViaAndroidChunkedBridge(
          blob,
          filename,
          mimeType,
          preferShareOnAndroid
        );
        if (chunkedResult) {
          return chunkedResult;
        }
      }

      const base64Data = await blobToBase64(blob);

      // 2. 回退到旧版单次 Base64 原生 MediaStore / FileProvider 桥
      if (window.AndroidExporter) {
        try {
          const rawRes = preferShareOnAndroid
            ? window.AndroidExporter.shareFile(filename, mimeType, base64Data)
            : window.AndroidExporter.saveToDownloads(filename, mimeType, base64Data);
          const parsed = JSON.parse(rawRes || '{}') as {
            ok?: boolean;
            savedPath?: string;
            error?: string;
          };
          if (parsed.ok) {
            return {
              success: true,
              savedPath: parsed.savedPath,
              message: preferShareOnAndroid
                ? `已调起系统分享：${filename}`
                : `已保存到手机「下载/InkForgeReader」：${filename}`,
            };
          }
        } catch {
          // 继续回退到 Tauri IPC
        }
      }

      // 若要求分享且支持 Web Share API，尝试系统分享
      if (preferShareOnAndroid && typeof navigator.share === 'function') {
        try {
          const file = new File([blob], filename, { type: mimeType });
          if (!navigator.canShare || navigator.canShare({ files: [file] })) {
            await navigator.share({ title: shareTitle || filename, files: [file] });
            return { success: true, message: `已通过系统分享发送 ${filename}` };
          }
        } catch (err) {
          if ((err as DOMException)?.name === 'AbortError') {
            return { success: false, cancelled: true, message: '已取消分享' };
          }
        }
      }

      // 2. 回退到 Rust native_save_file
      try {
        const res = await invoke<SaveFileResponse>('native_save_file', {
          filename,
          base64Data,
          mode: 'direct',
        });
        if (res.cancelled) return { success: false, cancelled: true, message: '已取消保存' };
        return { success: true, savedPath: res.savedPath, message: `已保存至：${res.savedPath}` };
      } catch {
        // 3. 最后兜底 Web 下载
        triggerWebDownload(blob, filename);
        return { success: true, message: `已触发下载：${filename}` };
      }
    }

    // Windows / 桌面端 Tauri：dialog 模式（Rust 内部异常自动回退 Downloads\InkForgeReader\）
    try {
      const base64Data = await blobToBase64(blob);
      const res = await invoke<SaveFileResponse>('native_save_file', {
        filename,
        base64Data,
        mode: useDialogOnDesktop ? 'dialog' : 'direct',
      });
      if (res.cancelled) {
        return { success: false, cancelled: true, message: '已取消保存' };
      }
      return {
        success: true,
        savedPath: res.savedPath,
        message: `已保存至：${res.savedPath}`,
      };
    } catch {
      triggerWebDownload(blob, filename);
      return { success: true, message: `已触发浏览器下载：${filename}` };
    }
  }

  triggerWebDownload(blob, filename);
  return {
    success: true,
    message: `已触发浏览器下载：${filename}`,
  };
}

export async function saveExportedFile(
  blob: Blob,
  filename: string,
  options: { useDialogOnDesktop?: boolean } = {}
): Promise<ExportResult> {
  return saveViaPlatformChain(blob, filename, options);
}

export async function saveExportedBook(
  book: BookRecord,
  format: ExportFormat,
  options: { preferShareOnAndroid?: boolean; useDialogOnDesktop?: boolean; skipPurify?: boolean } = {}
): Promise<ExportResult> {
  const hydrated = await hydrateBook(book);
  let targetBook = hydrated;
  if (
    hydrated.kind !== 'comic' &&
    !options.skipPurify &&
    loadReaderSettings().purifyEnabled !== false
  ) {
    const purified = purifyBook(hydrated);
    if (purified.changed) {
      targetBook = { ...purified.book, epubBlob: undefined };
    }
  }
  const { blob, filename } = await exportBookBlob(targetBook, format);
  return saveViaPlatformChain(blob, filename, {
    ...options,
    shareTitle: targetBook.title,
  });
}
