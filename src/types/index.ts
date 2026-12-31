export type ExportFormat = 'epub' | 'txt' | 'md' | 'html' | 'cbz';

export type SourceKind = 'novel' | 'comic';

export interface ComicPageRef {
  key: string;
  name?: string;
  mime?: string;
  sourceUrl?: string;
}

export type EncodingOption = 'auto' | 'utf-8' | 'gb18030' | 'gbk';

export interface ReplaceRule {
  id: string;
  name: string;
  group: string;
  pattern: string;
  replacement: string;
  isEnabled: boolean;
  isRegex: boolean;
  isSwap?: boolean; // 双向互换模式（每行一对 A=B 或 A↔B，单次扫描同步互换）
  scope: string; // 作用范围：书名或域名，多个用逗号/分号隔开，留空全局生效
  excludeScope?: string; // 排除范围：书名或域名
  scopeTitle: boolean; // 作用于章节标题
  scopeContent: boolean; // 作用于章节正文
  builtin?: boolean;
  order?: number;
}

export interface SearchRuleConfig {
  baseUrl: string;
  searchUrl: string;
  bookList: string;
  name: string;
  author?: string;
  bookUrl: string;
  coverUrl?: string;
  intro?: string;
  lastChapter?: string;
}

export interface SearchBookSourceHit {
  ruleId: string;
  ruleName: string;
  kind: SourceKind;
  bookUrl: string;
  name: string;
  author: string;
  coverUrl?: string;
  intro?: string;
  lastChapter?: string;
}

export interface AggregatedSearchBook {
  key: string;
  name: string;
  author: string;
  kind: SourceKind;
  coverUrl?: string;
  intro?: string;
  lastChapter?: string;
  sources: SearchBookSourceHit[];
}

export interface SiteRule {
  id: string;
  name: string;
  kind?: SourceKind;
  enabled: boolean;
  priority: number;
  hostPatterns: string[];
  encoding: EncodingOption;
  search?: SearchRuleConfig;
  catalog: {
    titleSelectors: string[];
    authorSelectors: string[];
    descriptionSelectors: string[];
    coverSelectors: string[];
    chapterLinkSelectors: string[];
    skipLatestSectionBeforeSecondDt?: boolean;
    nextPageSelectors: string[];
    nextPageTextPattern: string;
  };
  chapter: {
    titleSelectors: string[];
    contentSelectors: string[];
    removeSelectors: string[];
    nextPageSelectors: string[];
    nextPageTextPattern: string;
    noiseLinePatterns: string[];
    imageSelectors?: string[];
    imageAttrCandidates?: string[];
  };
}

export interface ChapterRef {
  title: string;
  url: string;
  index: number;
}

export interface ChapterContent {
  index: number;
  title: string;
  volume?: string;
  sourceUrl?: string;
  paragraphs: string[];
  images?: ComicPageRef[];
  wordCount: number;
  pagesFetched?: number;
}

export interface CatalogResult {
  url: string;
  title: string;
  author: string;
  description: string;
  coverUrl?: string;
  kind?: SourceKind;
  chapters: ChapterRef[];
  nextPageUrl?: string;
  ruleId: string;
  ruleName: string;
  detectedEncoding: string;
}

export interface Bookmark {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  excerpt: string;
  cfi?: string;
  scrollRatio?: number;
  createdAt: number;
}

export interface ReadingProgress {
  chapterIndex: number;
  scrollRatio: number;
  fraction: number;
  pageIndex?: number;
  cfi?: string;
  updatedAt: number;
}

export type AnnotationColor = 'amber' | 'jade' | 'rose' | 'sky';

export interface Annotation {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex: number;
  quote: string;
  note: string;
  color: AnnotationColor;
  createdAt: number;
  updatedAt: number;
}

export interface BookshelfFolder {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
}

export interface BookRecord {
  id: string;
  title: string;
  author: string;
  description: string;
  kind?: SourceKind;
  sourceUrl?: string;
  ruleId?: string;
  coverDataUrl?: string;
  origin:
    | 'scraped'
    | 'scraped-comic'
    | 'imported-epub'
    | 'imported-mobi'
    | 'imported-fb2'
    | 'imported-txt'
    | 'imported-md'
    | 'imported-html'
    | 'imported-cbz';
  sourceFileName?: string;
  fileSize?: number;
  chapters: ChapterContent[];
  chapterCount?: number;
  failedChapterCount?: number;
  latestChapterTitle?: string;
  newChapterBadge?: number;
  lastCheckedAt?: number;
  payloadHydrated?: boolean;
  epubBlob?: Blob;
  totalWords: number;
  totalImages?: number;
  createdAt: number;
  updatedAt: number;
  lastReadAt?: number;
  progress?: ReadingProgress;
  bookmarks: Bookmark[];
  annotations?: Annotation[];
  group?: string;
  pinned?: boolean;
  importSummary?: string;
}

export type TxtSplitPreset = 'auto' | 'chapter' | 'jinjiang' | 'numeric' | 'fixed-size';

export type ReaderThemeId = 'paper' | 'parchment' | 'jade' | 'night' | 'cat' | 'coffee' | 'eink';

export type ReaderFontId = 'serif' | 'sans' | 'kai' | 'chill-kai' | 'system';

export type ReaderFontWeight = 'normal' | 'medium' | 'bold';

export type ReaderTitleAlign = 'left' | 'center';

export type ReaderTapTurnMode = 'standard' | 'full-next';

export type ReaderFlow = 'paginated' | 'scrolled';

export type ReaderEngine = 'foliate' | 'native';

export type PageTurnMode = 'slide' | 'simulation' | 'cover' | 'none';

export type SwipeSensitivity = 'high' | 'normal';

export type ComicReaderMode = 'webtoon' | 'single-ltr' | 'single-rtl';

export type ComicBgId = 'dark' | 'black' | 'paper';

export type ComicFitMode = 'width' | 'contain';

export interface ReaderSettings {
  theme: ReaderThemeId;
  font: ReaderFontId;
  fontSize: number; // px
  lineHeight: number;
  maxWidth: number; // px
  flow: ReaderFlow;
  engine: ReaderEngine;
  pageTurnMode?: PageTurnMode;
  swipeSensitivity?: SwipeSensitivity;
  paragraphSpacing: number; // em
  indent: boolean;
  comicMode?: ComicReaderMode;
  comicBg?: ComicBgId;
  comicFit?: ComicFitMode;
  purifyEnabled?: boolean;
  fontWeight?: ReaderFontWeight;
  letterSpacing?: number; // em
  pagePaddingX?: number; // px
  titleAlign?: ReaderTitleAlign;
  customFontId?: string;
  brightness?: number; // 35..100
  eyeCareWarmth?: number; // 0..45
  showHeader?: boolean;
  showFooter?: boolean;
  volumeKeyPaging?: boolean;
  tapTurnMode?: ReaderTapTurnMode;
  keepScreenOn?: boolean;
  autoReadSpeed?: number; // 1..10
  customThemeColors?: { bg: string; text: string } | null;
  dayThemeBeforeNight?: ReaderThemeId;
}

export interface FetchHtmlResponse {
  status: number;
  finalUrl: string;
  contentType: string;
  detectedEncoding: string;
  html: string;
  errorHint?: string;
}

export interface FetchBinaryResponse {
  status: number;
  finalUrl: string;
  contentType: string;
  dataUrl: string;
}

export interface SaveFileResponse {
  savedPath: string;
  bytesWritten: number;
  mode: string;
  cancelled: boolean;
}

export interface ScrapeLogEntry {
  time: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface ScrapeProgress {
  phase: 'idle' | 'catalog' | 'cover' | 'chapters' | 'packing' | 'done' | 'error' | 'paused' | 'cancelled';
  done: number;
  total: number;
  failed: number;
  currentTitle: string;
  speedCharsPerSec: number;
}
