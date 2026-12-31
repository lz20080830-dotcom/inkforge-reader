/**
 * 统一封装 Android 原生 WebView JavascriptInterface 桥接调用，
 * 在桌面端与纯 Web 环境下自动静默降级为空操作。
 */

export interface AndroidBackgroundBridge {
  startOrUpdateTask: (
    kind: 'download' | 'search' | 'tts',
    title: string,
    subtitle: string,
    progress: number,
    max: number
  ) => void;
  stopTask: (kind: 'download' | 'search' | 'tts') => void;
  updateMediaState: (playing: boolean, title: string, subtitle: string) => void;
  requestNotificationPermission: () => void;
}

export interface AndroidReaderBridge {
  setVolumePaging: (enabled: boolean) => void;
  setKeepScreenOn: (enabled: boolean) => void;
  setSystemBarStyle?: (bgHex: string, isLightIcons: boolean) => void;
}

export interface AndroidExporterBridge {
  saveToDownloads: (filename: string, mimeType: string, base64Data: string) => string;
  shareFile: (filename: string, mimeType: string, base64Data: string) => string;
  beginSaveSession?: (filename: string, mimeType: string, shareMode: boolean) => string;
  appendSaveChunk?: (sessionId: string, base64Chunk: string) => string;
  finishSaveSession?: (sessionId: string) => string;
  abortSaveSession?: (sessionId: string) => void;
}

export interface AndroidBookImporterBridge {
  isAvailable: () => boolean;
  pickFiles: (requestId: string) => void;
  pickFolder: (requestId: string) => void;
  readUriBase64: (uriString: string) => string;
  openReadSession?: (uriString: string) => string;
  readSessionChunk?: (sessionId: string, chunkBytes: number) => string;
  closeReadSession?: (sessionId: string) => void;
}

declare global {
  interface Window {
    AndroidBackground?: AndroidBackgroundBridge;
    AndroidReader?: AndroidReaderBridge;
    AndroidExporter?: AndroidExporterBridge;
    AndroidBookImporter?: AndroidBookImporterBridge;
    __inkforgeMediaAction?: (action: 'play' | 'pause' | 'next' | 'prev' | 'stop') => void;
  }
}

let requestedNotifOnce = false;

export function syncAndroidBackgroundTask(
  kind: 'download' | 'search' | 'tts',
  active: boolean,
  title = '',
  subtitle = '',
  progress = 0,
  max = 0
): void {
  try {
    if (typeof window === 'undefined' || !window.AndroidBackground) return;
    if (active) {
      if (!requestedNotifOnce) {
        requestedNotifOnce = true;
        window.AndroidBackground.requestNotificationPermission();
      }
      window.AndroidBackground.startOrUpdateTask(kind, title, subtitle, progress, max);
    } else {
      window.AndroidBackground.stopTask(kind);
    }
  } catch {
    // 非 Android 或旧版壳环境静默忽略
  }
}

export function syncAndroidMediaState(playing: boolean, title: string, subtitle: string): void {
  try {
    if (typeof window === 'undefined' || !window.AndroidBackground) return;
    window.AndroidBackground.updateMediaState(playing, title, subtitle);
  } catch {
    // 忽略
  }
}

export function syncAndroidSystemBars(bgHex: string, isDarkSurface: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.AndroidReader?.setSystemBarStyle) return;
    window.AndroidReader.setSystemBarStyle(bgHex, isDarkSurface);
  } catch {
    // 忽略
  }
}

export function restoreDefaultAndroidSystemBars(): void {
  syncAndroidSystemBars('#FAF7F1', false);
}
