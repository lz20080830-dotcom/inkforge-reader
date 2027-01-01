import { fetchAudioAsDataUrl } from './fetcher';

export type TtsEngineId = 'online-aispeech' | 'system' | 'custom-http';

export interface TtsVoiceOption {
  uri: string;
  name: string;
  lang: string;
}

export interface AiTtsVoiceOption {
  code: string;
  name: string;
  desc: string;
  category: '女声' | '男声' | '少年/童声';
}

export interface TtsPrefs {
  engine: TtsEngineId;
  rate: number;
  voiceURI: string;
  aiVoiceCode: string;
  customHttpUrl: string;
}

// 精选自《读.zip / 【在线】 思必驰.zip》的 16 款高清中文 AI 主播
export const AISPEECH_VOICES: AiTtsVoiceOption[] = [
  // 女声（8 款）
  { code: 'linbafp_qingxin', name: '零八', desc: '清新女声', category: '女声' },
  { code: 'gdfanfp', name: '芳芳', desc: '甜美女声', category: '女声' },
  { code: 'aningfp', name: '安宁', desc: '温婉女声', category: '女声' },
  { code: 'lili1f_yubo', name: '璃璃', desc: '大气女声', category: '女声' },
  { code: 'xjingfp', name: '小静', desc: '故事女声', category: '女声' },
  { code: 'madoufp_wenrou', name: '麻豆', desc: '温柔女声', category: '女声' },
  { code: 'jjingfp', name: '晶晶', desc: '知性女声', category: '女声' },
  { code: 'juyinf_guigushi', name: '绝音', desc: '悬疑女声', category: '女声' },
  // 男声（6 款）
  { code: 'kaolam_diantai', name: '考拉', desc: '电台男声', category: '男声' },
  { code: 'yukaimp', name: '俞老师', desc: '磁性男声', category: '男声' },
  { code: 'jlshimp', name: '季老师', desc: '稳重男声', category: '男声' },
  { code: 'qiumum_0gushi', name: '秋木', desc: '故事男声', category: '男声' },
  { code: 'xijunma', name: '小军', desc: '新闻男声', category: '男声' },
  { code: 'wjianm_xsheng', name: '小江', desc: '亲切男声', category: '男声' },
  // 少年/童声（2 款）
  { code: 'tangtang_boyfp', name: '堂堂', desc: '少年正太', category: '少年/童声' },
  { code: 'xbekef', name: '贝壳', desc: '可爱女童', category: '少年/童声' },
];

declare global {
  interface Window {
    AndroidTTS?: {
      isAvailable: () => boolean;
      speak: (text: string, rate: number, utteranceId: string) => boolean;
      stop: () => void;
    };
    __inkforgeTtsDone?: (utteranceId: string) => void;
  }
}

const TTS_PREFS_KEY = 'inkforge.ttsPrefs.v1';
const AUDIO_CACHE_LIMIT = 6;

const DEFAULT_TTS_PREFS: TtsPrefs = {
  engine: 'online-aispeech',
  rate: 1.0,
  voiceURI: '',
  aiVoiceCode: 'linbafp_qingxin',
  customHttpUrl: '',
};

let activeUtteranceId = '';
let activeOnEnd: (() => void) | null = null;
let activeAudio: HTMLAudioElement | null = null;
let sessionSeq = 0;
let utteranceSeq = 0;
const audioCache = new Map<string, string>();
const inflightPrefetch = new Map<string, Promise<string | undefined>>();

if (typeof window !== 'undefined') {
  window.__inkforgeTtsDone = (id: string) => {
    if (id && id === activeUtteranceId) {
      const cb = activeOnEnd;
      activeUtteranceId = '';
      activeOnEnd = null;
      cb?.();
    }
  };
}

export function loadTtsPrefs(): TtsPrefs {
  try {
    const raw = localStorage.getItem(TTS_PREFS_KEY);
    if (!raw) return { ...DEFAULT_TTS_PREFS };
    const parsed = JSON.parse(raw) as Partial<TtsPrefs>;
    const rate =
      typeof parsed.rate === 'number' && Number.isFinite(parsed.rate)
        ? Math.max(0.6, Math.min(2.0, parsed.rate))
        : 1.0;
    const engine: TtsEngineId =
      parsed.engine === 'system' || parsed.engine === 'custom-http' || parsed.engine === 'online-aispeech'
        ? parsed.engine
        : 'online-aispeech';
    const aiVoiceCode =
      typeof parsed.aiVoiceCode === 'string' && AISPEECH_VOICES.some((v) => v.code === parsed.aiVoiceCode)
        ? parsed.aiVoiceCode
        : DEFAULT_TTS_PREFS.aiVoiceCode;
    return {
      engine,
      rate,
      voiceURI: typeof parsed.voiceURI === 'string' ? parsed.voiceURI : '',
      aiVoiceCode,
      customHttpUrl: typeof parsed.customHttpUrl === 'string' ? parsed.customHttpUrl : '',
    };
  } catch {
    return { ...DEFAULT_TTS_PREFS };
  }
}

export function saveTtsPrefs(prefs: TtsPrefs): void {
  try {
    localStorage.setItem(TTS_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略存储异常
  }
}

export function isAndroidTtsAvailable(): boolean {
  try {
    return Boolean(typeof window !== 'undefined' && window.AndroidTTS?.isAvailable());
  } catch {
    return false;
  }
}

export function isWebSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function isTtsSupported(): boolean {
  // 在线 AI 语音通过 HTMLAudioElement 在所有平台均可用
  return typeof Audio !== 'undefined' || isAndroidTtsAvailable() || isWebSpeechSupported();
}

export function listTtsVoices(): TtsVoiceOption[] {
  if (isAndroidTtsAvailable()) {
    return [{ uri: 'android-native', name: 'Android 系统中文语音', lang: 'zh-CN' }];
  }
  if (!isWebSpeechSupported()) return [];
  const all = window.speechSynthesis.getVoices();
  const zh = all.filter(
    (v) => /zh|cmn|chinese/i.test(v.lang) || /chinese|中文|xiaoxiao|yunxi|huihui|yaoyao|kangkang/i.test(v.name)
  );
  const target = zh.length > 0 ? zh : all;
  return target.map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang }));
}

export function splitTextForTts(text: string, maxLen = 200): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < clean.length) {
    if (clean.length - cursor <= maxLen) {
      chunks.push(clean.slice(cursor).trim());
      break;
    }
    const windowStr = clean.slice(cursor, cursor + maxLen);
    let breakAt = -1;
    for (const sep of ['。', '！', '？', '；', '!', '?', ';', '，', ',']) {
      const idx = windowStr.lastIndexOf(sep);
      if (idx > Math.floor(maxLen * 0.4)) {
        breakAt = idx + 1;
        break;
      }
    }
    if (breakAt <= 0) breakAt = maxLen;
    const part = clean.slice(cursor, cursor + breakAt).trim();
    if (part) chunks.push(part);
    cursor += breakAt;
  }
  return chunks.filter(Boolean);
}

export function buildAispeechUrl(text: string, voiceCode: string, rate: number): string {
  const safeCode = voiceCode || 'linbafp_qingxin';
  // 思必驰 speed 参数值越小语速越快（约 0.55 ~ 1.55，1.0x ≈ 1.0）
  const clampedRate = Math.max(0.6, Math.min(2.0, rate));
  const speed = Math.max(0.55, Math.min(1.55, Number((2 - clampedRate).toFixed(2))));
  return `https://dds.dui.ai/runtime/v1/synthesize?voiceId=${encodeURIComponent(
    safeCode
  )}&text=${encodeURIComponent(text)}&speed=${speed}&volume=80&audioType=mp3&mp3Quality=high&sampleRate=16000`;
}

export function buildCustomHttpTtsUrl(template: string, text: string, rate: number): string {
  const trimmed = template.trim();
  if (!trimmed) return '';
  const encodedText = encodeURIComponent(text);
  const clampedRate = Math.max(0.6, Math.min(2.0, rate));
  return trimmed
    .replace(/\{\{\s*speakText\s*\}\}|\{\s*text\s*\}/gi, encodedText)
    .replace(/\{\{\s*speakSpeed\s*\}\}|\{\s*rate\s*\}/gi, String(Math.round(clampedRate * 10) / 10));
}

function setAudioCache(key: string, dataUrl: string): void {
  if (audioCache.has(key)) {
    audioCache.delete(key);
  }
  audioCache.set(key, dataUrl);
  while (audioCache.size > AUDIO_CACHE_LIMIT) {
    const oldestKey = audioCache.keys().next().value;
    if (oldestKey === undefined) break;
    audioCache.delete(oldestKey);
  }
}

async function fetchOrGetAudio(url: string): Promise<string | undefined> {
  if (!url) return undefined;
  const cached = audioCache.get(url);
  if (cached) return cached;
  const existing = inflightPrefetch.get(url);
  if (existing) return existing;
  const promise = fetchAudioAsDataUrl(url)
    .then((res) => {
      if (res) setAudioCache(url, res);
      return res;
    })
    .finally(() => {
      inflightPrefetch.delete(url);
    });
  inflightPrefetch.set(url, promise);
  return promise;
}

export function prefetchTtsText(
  text: string,
  opts: {
    engine: TtsEngineId;
    rate: number;
    aiVoiceCode?: string;
    customHttpUrl?: string;
  }
): void {
  if (opts.engine === 'system') return;
  const chunks = splitTextForTts(text, 200);
  if (chunks.length === 0) return;
  const url =
    opts.engine === 'custom-http'
      ? buildCustomHttpTtsUrl(opts.customHttpUrl || '', chunks[0], opts.rate)
      : buildAispeechUrl(chunks[0], opts.aiVoiceCode || 'linbafp_qingxin', opts.rate);
  if (url) {
    void fetchOrGetAudio(url);
  }
}

export function stopTts(): void {
  sessionSeq++;
  activeUtteranceId = '';
  activeOnEnd = null;
  if (activeAudio) {
    try {
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.pause();
      activeAudio.src = '';
    } catch {
      // 忽略暂停异常
    }
    activeAudio = null;
  }
  try {
    window.AndroidTTS?.stop();
  } catch {
    // 忽略桥接异常
  }
  if (isWebSpeechSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // 忽略取消异常
    }
  }
}

function speakSystemChunk(
  chunk: string,
  rate: number,
  voiceURI: string | undefined,
  onDone: () => void,
  onError?: (err: string) => void
): boolean {
  const id = `tts_${Date.now()}_${++utteranceSeq}`;
  activeUtteranceId = id;
  activeOnEnd = onDone;

  if (isAndroidTtsAvailable() && window.AndroidTTS) {
    try {
      const ok = window.AndroidTTS.speak(chunk, rate, id);
      if (ok) return true;
    } catch {
      // 继续尝试 Web Speech 回退
    }
  }

  if (isWebSpeechSupported()) {
    try {
      const utter = new SpeechSynthesisUtterance(chunk);
      utter.rate = rate;
      utter.lang = 'zh-CN';
      const voices = window.speechSynthesis.getVoices();
      const chosen =
        (voiceURI && voices.find((v) => v.voiceURI === voiceURI)) ||
        voices.find((v) => /zh-CN|cmn-Hans/i.test(v.lang)) ||
        voices.find((v) => /zh/i.test(v.lang));
      if (chosen) utter.voice = chosen;

      utter.onend = () => {
        if (activeUtteranceId === id) {
          const cb = activeOnEnd;
          activeUtteranceId = '';
          activeOnEnd = null;
          cb?.();
        }
      };
      utter.onerror = (ev) => {
        if (activeUtteranceId !== id) return;
        activeUtteranceId = '';
        activeOnEnd = null;
        if (ev.error === 'canceled' || ev.error === 'interrupted') return;
        onError?.(`朗读异常: ${ev.error}`);
      };
      window.speechSynthesis.speak(utter);
      return true;
    } catch (err) {
      activeUtteranceId = '';
      activeOnEnd = null;
      onError?.(err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  activeUtteranceId = '';
  activeOnEnd = null;
  onError?.('当前设备未检测到可用的语音朗读引擎');
  return false;
}

function speakSystemFallback(
  text: string,
  rate: number,
  voiceURI: string | undefined,
  onEnd?: () => void,
  onError?: (err: string) => void
): boolean {
  const chunks = splitTextForTts(text, 180);
  if (chunks.length === 0) {
    onEnd?.();
    return true;
  }
  const mySession = sessionSeq;
  const speakAt = (idx: number): boolean => {
    if (sessionSeq !== mySession) return false;
    if (idx >= chunks.length) {
      onEnd?.();
      return true;
    }
    return speakSystemChunk(
      chunks[idx],
      rate,
      voiceURI,
      () => {
        if (sessionSeq !== mySession) return;
        speakAt(idx + 1);
      },
      onError
    );
  };
  return speakAt(0);
}

export interface SpeakTextOptions {
  engine?: TtsEngineId;
  rate?: number;
  voiceURI?: string;
  aiVoiceCode?: string;
  customHttpUrl?: string;
  onStateChange?: (state: 'synthesizing' | 'playing' | 'fallback') => void;
  onEnd?: () => void;
  onError?: (err: string) => void;
}

export function speakText(text: string, opts: SpeakTextOptions = {}): boolean {
  const cleanText = text.trim();
  if (!cleanText) {
    opts.onEnd?.();
    return true;
  }

  stopTts();

  const mySession = sessionSeq;
  const prefs = loadTtsPrefs();
  const engine = opts.engine ?? prefs.engine;
  const rate = Math.max(0.6, Math.min(2.0, opts.rate ?? prefs.rate ?? 1.0));
  const voiceURI = opts.voiceURI ?? prefs.voiceURI;
  const aiVoiceCode = opts.aiVoiceCode ?? prefs.aiVoiceCode;
  const customHttpUrl = opts.customHttpUrl ?? prefs.customHttpUrl;

  if (engine === 'system' || (engine === 'custom-http' && !customHttpUrl.trim())) {
    opts.onStateChange?.('playing');
    return speakSystemFallback(cleanText, rate, voiceURI, opts.onEnd, opts.onError);
  }

  const chunks = splitTextForTts(cleanText, 200);
  if (chunks.length === 0) {
    opts.onEnd?.();
    return true;
  }

  const buildUrl = (chunk: string) =>
    engine === 'custom-http'
      ? buildCustomHttpTtsUrl(customHttpUrl, chunk, rate)
      : buildAispeechUrl(chunk, aiVoiceCode, rate);

  const playChunkAt = async (idx: number): Promise<void> => {
    if (sessionSeq !== mySession) return;
    if (idx >= chunks.length) {
      opts.onEnd?.();
      return;
    }

    const url = buildUrl(chunks[idx]);
    if (!url) {
      opts.onStateChange?.('fallback');
      speakSystemFallback(chunks.slice(idx).join(''), rate, voiceURI, opts.onEnd, opts.onError);
      return;
    }

    // 后台预取下一小段音频
    if (idx + 1 < chunks.length) {
      const nextUrl = buildUrl(chunks[idx + 1]);
      if (nextUrl) void fetchOrGetAudio(nextUrl);
    }

    opts.onStateChange?.(audioCache.has(url) ? 'playing' : 'synthesizing');
    const dataUrl = await fetchOrGetAudio(url);
    if (sessionSeq !== mySession) return;

    if (!dataUrl) {
      opts.onStateChange?.('fallback');
      speakSystemFallback(chunks.slice(idx).join(''), rate, voiceURI, opts.onEnd, opts.onError);
      return;
    }

    try {
      const audio = new Audio(dataUrl);
      activeAudio = audio;
      audio.onended = () => {
        if (sessionSeq !== mySession) return;
        activeAudio = null;
        void playChunkAt(idx + 1);
      };
      audio.onerror = () => {
        if (sessionSeq !== mySession) return;
        activeAudio = null;
        opts.onStateChange?.('fallback');
        speakSystemFallback(chunks.slice(idx).join(''), rate, voiceURI, opts.onEnd, opts.onError);
      };
      opts.onStateChange?.('playing');
      await audio.play();
    } catch {
      if (sessionSeq !== mySession) return;
      activeAudio = null;
      opts.onStateChange?.('fallback');
      speakSystemFallback(chunks.slice(idx).join(''), rate, voiceURI, opts.onEnd, opts.onError);
    }
  };

  void playChunkAt(0);
  return true;
}
