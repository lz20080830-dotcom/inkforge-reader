import JSZip from 'jszip';
import { READER_FONTS } from './themes';
import {
  deleteStoredFont,
  listStoredFonts,
  saveStoredFont,
  type StoredCustomFont,
} from './storage';
import type { ReaderSettings } from '../types';

export interface CustomFontMeta {
  id: string;
  name: string;
  family: string;
  format: 'truetype' | 'opentype' | 'woff2' | 'woff';
  size: number;
  objectUrl: string;
  createdAt: number;
}

export interface ImportedLegadoBundleResult {
  fontMeta?: CustomFontMeta;
  settingsPatch: Partial<ReaderSettings>;
  summary: string;
}

const FONT_EXT_RE = /\.(ttf|otf|woff2|woff)$/i;
const listeners = new Set<() => void>();
let loadedFonts: CustomFontMeta[] = [];
let initPromise: Promise<void> | null = null;
const registeredFamilies = new Set<string>();

function emitFontsChange(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // 忽略单个监听异常
    }
  }
}

export function subscribeCustomFonts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCustomFonts(): CustomFontMeta[] {
  return loadedFonts.slice();
}

function detectFontFormat(filename: string): 'truetype' | 'opentype' | 'woff2' | 'woff' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.otf')) return 'opentype';
  if (lower.endsWith('.woff2')) return 'woff2';
  if (lower.endsWith('.woff')) return 'woff';
  return 'truetype';
}

function cleanFontDisplayName(filename: string): string {
  const base = decodeURIComponent(filename.split('/').pop() || filename);
  return base.replace(/\.(ttf|otf|woff2|woff)$/i, '').replace(/^primary:.*%2F/i, '').trim() || '自定义字体';
}

async function registerFontFaceInDocument(meta: CustomFontMeta): Promise<void> {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return;
  if (registeredFamilies.has(meta.family)) return;
  try {
    const face = new FontFace(meta.family, `url("${meta.objectUrl}") format("${meta.format}")`);
    await face.load();
    document.fonts.add(face);
    registeredFamilies.add(meta.family);
  } catch {
    // 若浏览器无法通过 FontFace 加载，仍保留 CSS @font-face 回退
    const styleId = `ink-font-${meta.id}`;
    if (!document.getElementById(styleId)) {
      const style = document.createElement('style');
      style.id = styleId;
      style.textContent = `@font-face { font-family: "${meta.family}"; src: url("${meta.objectUrl}") format("${meta.format}"); font-display: swap; }`;
      document.head.appendChild(style);
    }
  }
}

export async function initCustomFonts(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const stored = await listStoredFonts();
      const metas: CustomFontMeta[] = [];
      for (const s of stored) {
        const objectUrl = URL.createObjectURL(s.blob);
        const meta: CustomFontMeta = {
          id: s.id,
          name: s.name,
          family: s.family,
          format: s.format,
          size: s.size,
          objectUrl,
          createdAt: s.createdAt,
        };
        await registerFontFaceInDocument(meta);
        metas.push(meta);
      }
      loadedFonts = metas;
      emitFontsChange();
    } catch {
      // IndexedDB 不可用时降级使用内置字体
    }
  })();
  return initPromise;
}

export async function addCustomFontBlob(fileName: string, blob: Blob): Promise<CustomFontMeta> {
  const now = Date.now();
  const id = `cf-${now}-${Math.random().toString(36).slice(2, 6)}`;
  const name = cleanFontDisplayName(fileName);
  const family = `InkCustomFont_${id.replace(/[^a-zA-Z0-9_]/g, '')}`;
  const format = detectFontFormat(fileName);
  const record: StoredCustomFont = {
    id,
    name,
    family,
    format,
    size: blob.size,
    blob,
    createdAt: now,
  };
  await saveStoredFont(record);
  const objectUrl = URL.createObjectURL(blob);
  const meta: CustomFontMeta = {
    id,
    name,
    family,
    format,
    size: blob.size,
    objectUrl,
    createdAt: now,
  };
  await registerFontFaceInDocument(meta);
  loadedFonts = [meta, ...loadedFonts];
  emitFontsChange();
  return meta;
}

export async function removeCustomFont(id: string): Promise<void> {
  const found = loadedFonts.find((f) => f.id === id);
  if (found) {
    try {
      URL.revokeObjectURL(found.objectUrl);
    } catch {
      // 忽略回收异常
    }
  }
  loadedFonts = loadedFonts.filter((f) => f.id !== id);
  emitFontsChange();
  await deleteStoredFont(id);
}

export function resolveReaderFontFamily(settings: ReaderSettings): string {
  if (settings.customFontId) {
    const custom = loadedFonts.find((f) => f.id === settings.customFontId);
    if (custom) {
      return `"${custom.family}", ${READER_FONTS.serif.family}`;
    }
  }
  return (READER_FONTS[settings.font] || READER_FONTS.serif).family;
}

export function getFoliateCustomFontCss(settings: ReaderSettings): string {
  if (settings.customFontId) {
    const custom = loadedFonts.find((f) => f.id === settings.customFontId);
    if (custom) {
      return `@font-face { font-family: "${custom.family}"; src: url("${custom.objectUrl}") format("${custom.format}"); font-display: swap; }\n`;
    }
  }
  if (settings.font === 'chill-kai' && typeof window !== 'undefined') {
    const absUrl = new URL('/fonts/ChillLongCangKaiShu.otf', window.location.origin).href;
    return `@font-face { font-family: "ChillLongCangKaiShu"; src: url("${absUrl}") format("opentype"); font-display: swap; }\n`;
  }
  return '';
}

export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  // 兼容 Android/Legado #AARRGGBB 格式（提取后 6 位）
  const argb = s.match(/^#([0-9a-f]{2})([0-9a-f]{6})$/i);
  if (argb) return `#${argb[2].toLowerCase()}`;
  const rgb = s.match(/^#([0-9a-f]{6})$/i);
  if (rgb) return `#${rgb[1].toLowerCase()}`;
  const shortRgb = s.match(/^#([0-9a-f]{3})$/i);
  if (shortRgb) {
    const [r, g, b] = shortRgb[1];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

export function parseLegadoThemeConfig(rawJson: string): Partial<ReaderSettings> | null {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawJson.trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const patch: Partial<ReaderSettings> = {};
  let recognized = false;

  // 格式一：阅读《主题代码》JSON（如 猫咪-主题代码.txt）
  const bgTheme = normalizeHexColor(obj.backgroundColor);
  if (bgTheme) {
    const isNight = Boolean(obj.isNightTheme);
    patch.customThemeColors = {
      bg: bgTheme,
      text: isNight ? '#d4dbe6' : '#2f261e',
    };
    if (isNight) patch.theme = 'night';
    recognized = true;
  }

  // 格式二：阅读《排版布局》readConfig.json（如 白天布局1.zip / 午后咖啡•冰咖啡排版.zip / 字体包1.zip）
  const bgStr = normalizeHexColor(obj.bgStr);
  const textColor = normalizeHexColor(obj.textColor);
  if (bgStr && textColor) {
    patch.customThemeColors = { bg: bgStr, text: textColor };
    recognized = true;
  } else if (textColor && !patch.customThemeColors) {
    patch.customThemeColors = { bg: '#f5ede6', text: textColor };
    recognized = true;
  }

  if (typeof obj.textSize === 'number' && Number.isFinite(obj.textSize)) {
    patch.fontSize = Math.max(14, Math.min(30, Math.round(obj.textSize)));
    recognized = true;
  }
  if (typeof obj.letterSpacing === 'number' && Number.isFinite(obj.letterSpacing)) {
    patch.letterSpacing = Math.max(0, Math.min(0.2, Math.round(obj.letterSpacing * 100) / 100));
    recognized = true;
  }
  if (typeof obj.lineSpacingExtra === 'number' && Number.isFinite(obj.lineSpacingExtra)) {
    // 将 Legado 额外行距像素近似映射为倍率 1.4..2.5
    const mapped = Math.max(1.4, Math.min(2.5, Math.round((1.3 + obj.lineSpacingExtra * 0.04) * 10) / 10));
    patch.lineHeight = mapped;
    recognized = true;
  }
  if (typeof obj.paragraphSpacing === 'number' && Number.isFinite(obj.paragraphSpacing)) {
    const mapped = Math.max(0.2, Math.min(1.5, Math.round((obj.paragraphSpacing * 0.1) * 20) / 20));
    patch.paragraphSpacing = mapped;
    recognized = true;
  }
  if (typeof obj.paddingLeft === 'number' && Number.isFinite(obj.paddingLeft)) {
    patch.pagePaddingX = Math.max(12, Math.min(48, Math.round(obj.paddingLeft)));
    recognized = true;
  }
  if (typeof obj.textBold === 'number') {
    patch.fontWeight = obj.textBold >= 2 ? 'bold' : obj.textBold === 1 ? 'medium' : 'normal';
    recognized = true;
  }
  if (typeof obj.titleMode === 'number') {
    patch.titleAlign = obj.titleMode === 1 ? 'center' : 'left';
    recognized = true;
  }
  if (typeof obj.paragraphIndent === 'string') {
    patch.indent = obj.paragraphIndent.length > 0;
    recognized = true;
  }

  return recognized ? patch : null;
}

export async function importFontOrThemeFile(file: File): Promise<ImportedLegadoBundleResult> {
  const lower = file.name.toLowerCase();

  // 1. 直接导入字体文件
  if (FONT_EXT_RE.test(lower)) {
    const fontMeta = await addCustomFontBlob(file.name, file);
    return {
      fontMeta,
      settingsPatch: { customFontId: fontMeta.id },
      summary: `已导入并应用字体「${fontMeta.name}」`,
    };
  }

  // 2. 直接导入 JSON / TXT 主题配置
  if (lower.endsWith('.json') || lower.endsWith('.txt')) {
    const raw = await file.text();
    const patch = parseLegadoThemeConfig(raw);
    if (!patch) {
      throw new Error('未识别到有效的《阅读》主题或排版配置 JSON');
    }
    return {
      settingsPatch: patch,
      summary: `已导入并应用主题排版「${file.name.replace(/\.[^.]+$/, '')}」`,
    };
  }

  // 3. 导入《阅读》主题/字体压缩包 (.zip)
  if (lower.endsWith('.zip')) {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    let fontMeta: CustomFontMeta | undefined;
    let settingsPatch: Partial<ReaderSettings> = {};
    const parts: string[] = [];

    const entries = Object.values(zip.files).filter((e) => !e.dir);
    const fontEntry = entries.find((e) => FONT_EXT_RE.test(e.name));
    const cfgEntry = entries.find((e) => /(?:readconfig|theme)\.json$|\.txt$/i.test(e.name));

    if (cfgEntry) {
      const cfgText = await cfgEntry.async('text');
      const parsed = parseLegadoThemeConfig(cfgText);
      if (parsed) {
        settingsPatch = { ...settingsPatch, ...parsed };
        parts.push('排版与配色');
      }
    }

    if (fontEntry) {
      const rawBytes = await fontEntry.async('uint8array');
      const fmt = detectFontFormat(fontEntry.name);
      const mime =
        fmt === 'woff2' ? 'font/woff2' : fmt === 'woff' ? 'font/woff' : fmt === 'opentype' ? 'font/otf' : 'font/ttf';
      const blob = new Blob([rawBytes as BlobPart], { type: mime });
      fontMeta = await addCustomFontBlob(fontEntry.name, blob);
      settingsPatch.customFontId = fontMeta.id;
      parts.push(`字体「${fontMeta.name}」`);
    }

    if (parts.length === 0) {
      throw new Error('压缩包内未找到字体文件 (.ttf/.otf/.woff2) 或主题配置 (readConfig.json)');
    }
    return {
      fontMeta,
      settingsPatch,
      summary: `已从主题包导入：${parts.join(' + ')}`,
    };
  }

  throw new Error('不支持的文件格式，请选择 .ttf / .otf / .woff2 / .zip / .json / .txt');
}
