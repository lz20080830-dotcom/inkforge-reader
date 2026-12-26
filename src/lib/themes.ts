import type { ReaderFontId, ReaderSettings, ReaderThemeId } from '../types';

export interface ThemePalette {
  id: ReaderThemeId;
  name: string;
  bg: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  swatch: string;
  isDark?: boolean;
}

export const READER_THEMES: Record<ReaderThemeId, ThemePalette> = {
  paper: {
    id: 'paper',
    name: '纸白',
    bg: '#faf7f2',
    surface: '#f2ece1',
    text: '#1f2329',
    muted: '#6c7482',
    border: '#e3dbcd',
    accent: '#b84233',
    swatch: '#faf7f2',
  },
  parchment: {
    id: 'parchment',
    name: '羊皮',
    bg: '#f2e6cf',
    surface: '#e8d8ba',
    text: '#3b2e1e',
    muted: '#7a6549',
    border: '#d8c5a2',
    accent: '#a34828',
    swatch: '#f2e6cf',
  },
  jade: {
    id: 'jade',
    name: '护眼',
    bg: '#dfeadd',
    surface: '#d2e1cf',
    text: '#1f3324',
    muted: '#526b58',
    border: '#bed1bc',
    accent: '#2f6d4f',
    swatch: '#dfeadd',
  },
  cat: {
    id: 'cat',
    name: '猫咪暖杏',
    bg: '#ffecbf',
    surface: '#fbf3dc',
    text: '#3d2c1e',
    muted: '#846848',
    border: '#ead6ad',
    accent: '#c5834b',
    swatch: '#ffecbf',
  },
  coffee: {
    id: 'coffee',
    name: '午后咖啡',
    bg: '#f5ede6',
    surface: '#ebe0d6',
    text: '#4a3554',
    muted: '#7f6982',
    border: '#dcd0c5',
    accent: '#6a3d85',
    swatch: '#f5ede6',
  },
  eink: {
    id: 'eink',
    name: '墨水纯白',
    bg: '#ffffff',
    surface: '#f4f4f4',
    text: '#111111',
    muted: '#555555',
    border: '#d9d9d9',
    accent: '#222222',
    swatch: '#ffffff',
  },
  night: {
    id: 'night',
    name: '墨夜',
    bg: '#161920',
    surface: '#1f242e',
    text: '#cfd6e2',
    muted: '#828d9f',
    border: '#2d3442',
    accent: '#de7867',
    swatch: '#161920',
    isDark: true,
  },
};

export const READER_FONTS: Record<ReaderFontId, { label: string; family: string }> = {
  serif: {
    label: '宋体',
    family: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
  },
  sans: {
    label: '黑体',
    family: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif',
  },
  kai: {
    label: '楷体',
    family: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "FangSong", serif',
  },
  'chill-kai': {
    label: '寒蝉楷书',
    family: '"ChillLongCangKaiShu", "LXGW WenKai", "Kaiti SC", "KaiTi", serif',
  },
  system: {
    label: '系统',
    family: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
};

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return null;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function mixColor(a: string, b: string, ratioB: number): string {
  const ra = hexToRgb(a);
  const rb = hexToRgb(b);
  if (!ra || !rb) return a;
  return rgbToHex(
    ra[0] * (1 - ratioB) + rb[0] * ratioB,
    ra[1] * (1 - ratioB) + rb[1] * ratioB,
    ra[2] * (1 - ratioB) + rb[2] * ratioB
  );
}

export function isColorDark(hex: string): boolean {
  const rgb = hexToRgb(hex);
  if (!rgb) return false;
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return lum < 0.45;
}

export function resolveThemePalette(settings: ReaderSettings): ThemePalette {
  const base = READER_THEMES[settings.theme] || READER_THEMES.paper;
  const custom = settings.customThemeColors;
  if (!custom || !custom.bg || !custom.text) return base;
  const dark = isColorDark(custom.bg);
  return {
    ...base,
    name: '自定义',
    bg: custom.bg,
    text: custom.text,
    surface: mixColor(custom.bg, dark ? '#ffffff' : '#000000', dark ? 0.08 : 0.04),
    border: mixColor(custom.bg, dark ? '#ffffff' : '#000000', dark ? 0.18 : 0.12),
    muted: mixColor(custom.text, custom.bg, 0.42),
    swatch: custom.bg,
    isDark: dark,
  };
}
