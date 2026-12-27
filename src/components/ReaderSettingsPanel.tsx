import { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  Check,
  Headphones,
  Palette,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Type,
  Upload,
  Volume2,
} from 'lucide-react';
import { READER_FONTS, READER_THEMES, resolveThemePalette } from '../lib/themes';
import {
  getCustomFonts,
  importFontOrThemeFile,
  removeCustomFont,
  subscribeCustomFonts,
  type CustomFontMeta,
} from '../lib/fonts';
import {
  AISPEECH_VOICES,
  type TtsEngineId,
  type TtsPrefs,
  type TtsVoiceOption,
} from '../lib/tts';
import { DEFAULT_READER_SETTINGS } from '../lib/storage';
import type {
  PageTurnMode,
  ReaderFontId,
  ReaderFontWeight,
  ReaderSettings,
  ReaderTapTurnMode,
  ReaderThemeId,
  SwipeSensitivity,
} from '../types';

export type SettingsTabId = 'typography' | 'theme' | 'interaction' | 'tts';

interface ReaderSettingsPanelProps {
  settings: ReaderSettings;
  settingsTab: SettingsTabId;
  onChangeTab: (tab: SettingsTabId) => void;
  onUpdateSettings: (next: ReaderSettings) => void;
  desiredEngine: 'foliate' | 'native';
  onChangeEngine: (engine: 'foliate' | 'native') => void;
  purifyEnabled: boolean;
  activePurifyCount: number;
  removedChars: number;
  onOpenPurifyRules?: () => void;
  onOpenQuickReplace?: () => void;
  // TTS 与自动阅读控制
  ttsPrefs: TtsPrefs;
  ttsVoices: TtsVoiceOption[];
  ttsPlaying: boolean;
  sleepMinutes: number; // 0=关闭, -1=读完本章, >0=分钟
  onUpdateTtsPrefs: (patch: Partial<TtsPrefs>) => void;
  onPreviewAiVoice: (voiceCode: string) => void;
  onSetSleepTimer: (minutes: number) => void;
  autoReadActive: boolean;
  onToggleAutoRead: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  onCloseDrawerForNav: () => void;
}

const FONT_WEIGHT_OPTIONS: Array<{ id: ReaderFontWeight; label: string; css: number }> = [
  { id: 'normal', label: '常规', css: 400 },
  { id: 'medium', label: '适中', css: 500 },
  { id: 'bold', label: '加粗', css: 700 },
];

const SLEEP_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '关闭' },
  { value: 15, label: '15分' },
  { value: 30, label: '30分' },
  { value: 45, label: '45分' },
  { value: 60, label: '60分' },
  { value: -1, label: '本章完' },
];

export function ReaderSettingsPanel({
  settings,
  settingsTab,
  onChangeTab,
  onUpdateSettings,
  desiredEngine,
  onChangeEngine,
  purifyEnabled,
  activePurifyCount,
  removedChars,
  onOpenPurifyRules,
  onOpenQuickReplace,
  ttsPrefs,
  ttsVoices,
  ttsPlaying,
  sleepMinutes,
  onUpdateTtsPrefs,
  onPreviewAiVoice,
  onSetSleepTimer,
  autoReadActive,
  onToggleAutoRead,
  onNotify,
  onCloseDrawerForNav,
}: ReaderSettingsPanelProps) {
  const [customFonts, setCustomFonts] = useState<CustomFontMeta[]>(() => getCustomFonts());
  const [importingBundle, setImportingBundle] = useState(false);
  const [voiceCategory, setVoiceCategory] = useState<'女声' | '男声' | '少年/童声'>('女声');
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => subscribeCustomFonts(() => setCustomFonts(getCustomFonts())), []);

  const theme = resolveThemePalette(settings);
  const pageTurnMode: PageTurnMode = settings.pageTurnMode || 'slide';
  const swipeSensitivity: SwipeSensitivity = settings.swipeSensitivity || 'high';
  const fontWeight: ReaderFontWeight = settings.fontWeight || 'normal';
  const letterSpacing = settings.letterSpacing ?? 0;
  const pagePaddingX = settings.pagePaddingX ?? 20;
  const titleAlign = settings.titleAlign || 'left';
  const brightness = settings.brightness ?? 100;
  const eyeCareWarmth = settings.eyeCareWarmth ?? 0;
  const showHeader = settings.showHeader !== false;
  const showFooter = settings.showFooter !== false;
  const tapTurnMode: ReaderTapTurnMode = settings.tapTurnMode || 'standard';
  const volumeKeyPaging = Boolean(settings.volumeKeyPaging);
  const keepScreenOn = Boolean(settings.keepScreenOn);
  const autoReadSpeed = settings.autoReadSpeed ?? 4;
  const requiresNativeAnim =
    settings.flow === 'paginated' && (pageTurnMode === 'simulation' || pageTurnMode === 'cover');

  const sliderStyle = {
    ['--slider-track' as string]: theme.border,
    ['--slider-thumb' as string]: theme.accent,
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportingBundle(true);
    try {
      const res = await importFontOrThemeFile(file);
      onUpdateSettings({
        ...settings,
        ...res.settingsPatch,
      });
      onNotify(res.summary, 'success');
    } catch (err) {
      onNotify(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setImportingBundle(false);
    }
  };

  const handleDeleteCustomFont = async (font: CustomFontMeta) => {
    await removeCustomFont(font.id);
    if (settings.customFontId === font.id) {
      onUpdateSettings({ ...settings, customFontId: '' });
    }
    onNotify(`已删除自定义字体「${font.name}」`, 'info');
  };

  const tabs: Array<{ id: SettingsTabId; label: string; icon: typeof Type }> = [
    { id: 'typography', label: '排版', icon: Type },
    { id: 'theme', label: '主题', icon: Palette },
    { id: 'interaction', label: '交互', icon: Sliders },
    { id: 'tts', label: '听书', icon: Headphones },
  ];

  const groupedAiVoices = AISPEECH_VOICES.filter((v) => v.category === voiceCategory);

  return (
    <div className="space-y-4 text-sm">
      <input
        ref={fileInputRef}
        type="file"
        accept={typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent) ? '*/*' : '.ttf,.otf,.woff2,.woff,.zip,.json,.txt'}
        className="hidden"
        onChange={handleImportFile}
      />

      {/* 仿《阅读 R》四标签顶部导航栏 */}
      <div
        className="grid grid-cols-4 gap-1 rounded-xl border p-1 text-xs"
        style={{ borderColor: theme.border, backgroundColor: theme.bg }}
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = settingsTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className="flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition"
              style={{
                backgroundColor: active ? theme.surface : 'transparent',
                color: active ? theme.accent : theme.muted,
                boxShadow: active ? '0 1px 3px rgba(0,0,0,0.08)' : undefined,
              }}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ================= 标签一：排版 ================= */}
      {settingsTab === 'typography' && (
        <div className="space-y-4">
          {/* 字号 + 字重 */}
          <div className="grid grid-cols-1 gap-3">
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                <span className="font-semibold tracking-wider">字号大小</span>
                <span className="font-mono">{settings.fontSize} px</span>
              </div>
              <div
                className="flex items-center overflow-hidden rounded-xl border"
                style={{ borderColor: theme.border, backgroundColor: theme.bg }}
              >
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, fontSize: Math.max(14, settings.fontSize - 1) })}
                  className="flex-1 py-2 text-sm font-semibold transition hover:bg-black/5"
                >
                  A-
                </button>
                <span
                  className="w-16 border-x py-2 text-center font-mono text-xs font-medium"
                  style={{ borderColor: theme.border, color: theme.muted }}
                >
                  {settings.fontSize}
                </span>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, fontSize: Math.min(32, settings.fontSize + 1) })}
                  className="flex-1 py-2 text-sm font-semibold transition hover:bg-black/5"
                >
                  A+
                </button>
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
                文字粗细（字重）
              </div>
              <div className="grid grid-cols-3 gap-2">
                {FONT_WEIGHT_OPTIONS.map((w) => {
                  const active = fontWeight === w.id;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => onUpdateSettings({ ...settings, fontWeight: w.id })}
                      className="rounded-xl border py-1.5 text-xs transition"
                      style={{
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? `${theme.accent}14` : theme.bg,
                        color: active ? theme.accent : theme.text,
                        fontWeight: w.css,
                      }}
                    >
                      {w.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 字体选择（5 内置含寒蝉楷书 + 自定义字体导入） */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
              <span className="font-semibold tracking-wider">正文字体</span>
              <button
                type="button"
                disabled={importingBundle}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium transition hover:bg-black/5 disabled:opacity-50"
                style={{ borderColor: theme.border, color: theme.accent, backgroundColor: theme.bg }}
              >
                <Upload className="h-3 w-3" />
                <span>{importingBundle ? '导入中...' : '导入字体/主题包'}</span>
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(Object.keys(READER_FONTS) as ReaderFontId[]).map((fid) => {
                const active = !settings.customFontId && settings.font === fid;
                return (
                  <button
                    key={fid}
                    type="button"
                    onClick={() => onUpdateSettings({ ...settings, font: fid, customFontId: '' })}
                    className="rounded-xl border px-1.5 py-2 text-xs font-medium transition truncate"
                    style={{
                      borderColor: active ? theme.accent : theme.border,
                      backgroundColor: active ? `${theme.accent}14` : theme.bg,
                      color: active ? theme.accent : theme.text,
                      fontFamily: READER_FONTS[fid].family,
                    }}
                  >
                    {READER_FONTS[fid].label}
                  </button>
                );
              })}
            </div>

            {customFonts.length > 0 && (
              <div className="mt-2 space-y-1.5">
                {customFonts.map((cf) => {
                  const active = settings.customFontId === cf.id;
                  return (
                    <div
                      key={cf.id}
                      className="flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5"
                      style={{
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? `${theme.accent}12` : theme.bg,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onUpdateSettings({ ...settings, customFontId: cf.id })}
                        className="min-w-0 flex-1 truncate text-left text-xs font-medium"
                        style={{
                          color: active ? theme.accent : theme.text,
                          fontFamily: `"${cf.family}", sans-serif`,
                        }}
                      >
                        {cf.name}
                      </button>
                      <span className="shrink-0 font-mono text-[10px]" style={{ color: theme.muted }}>
                        {(cf.size / 1048576).toFixed(1)}MB
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteCustomFont(cf)}
                        title="删除字体"
                        className="rounded p-1 opacity-65 hover:bg-black/10 hover:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 行距 / 段距 / 字间距 / 页边距 */}
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                <span className="font-semibold tracking-wider">行距倍率</span>
                <span className="font-mono">{settings.lineHeight.toFixed(1)}</span>
              </div>
              <input
                type="range"
                min={1.3}
                max={2.6}
                step={0.1}
                value={settings.lineHeight}
                onChange={(e) => onUpdateSettings({ ...settings, lineHeight: Number(e.target.value) })}
                className="ink-slider w-full"
                style={sliderStyle}
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                <span className="font-semibold tracking-wider">段落间距</span>
                <span className="font-mono">{settings.paragraphSpacing.toFixed(2)} em</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={1.6}
                step={0.05}
                value={settings.paragraphSpacing}
                onChange={(e) => onUpdateSettings({ ...settings, paragraphSpacing: Number(e.target.value) })}
                className="ink-slider w-full"
                style={sliderStyle}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                  <span className="font-semibold">字间距</span>
                  <span className="font-mono">{letterSpacing.toFixed(2)}em</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.2}
                  step={0.01}
                  value={letterSpacing}
                  onChange={(e) => onUpdateSettings({ ...settings, letterSpacing: Number(e.target.value) })}
                  className="ink-slider w-full"
                  style={sliderStyle}
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                  <span className="font-semibold">页边距</span>
                  <span className="font-mono">{pagePaddingX}px</span>
                </div>
                <input
                  type="range"
                  min={12}
                  max={48}
                  step={2}
                  value={pagePaddingX}
                  onChange={(e) => onUpdateSettings({ ...settings, pagePaddingX: Number(e.target.value) })}
                  className="ink-slider w-full"
                  style={sliderStyle}
                />
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                <span className="font-semibold tracking-wider">桌面版心宽度</span>
                <span className="font-mono">{settings.maxWidth} px</span>
              </div>
              <input
                type="range"
                min={560}
                max={1020}
                step={20}
                value={settings.maxWidth}
                onChange={(e) => onUpdateSettings({ ...settings, maxWidth: Number(e.target.value) })}
                className="ink-slider w-full"
                style={sliderStyle}
              />
            </div>
          </div>

          {/* 标题对齐与段首缩进 */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  titleAlign: titleAlign === 'left' ? 'center' : 'left',
                })
              }
              className="flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition"
              style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
            >
              {titleAlign === 'center' ? <AlignCenter className="h-3.5 w-3.5" /> : <AlignLeft className="h-3.5 w-3.5" />}
              <span>标题{titleAlign === 'center' ? '居中' : '左对齐'}</span>
            </button>
            <label
              className="flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium"
              style={{ borderColor: theme.border, backgroundColor: theme.bg }}
            >
              <span>段首缩进</span>
              <input
                type="checkbox"
                checked={settings.indent}
                onChange={(e) => onUpdateSettings({ ...settings, indent: e.target.checked })}
                className="h-4 w-4 accent-[#c24531]"
              />
            </label>
          </div>

          {/* 内容净化快捷卡 */}
          <div
            className="rounded-xl border px-3.5 py-2.5"
            style={{ borderColor: theme.border, backgroundColor: theme.bg }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: theme.accent }} />
                  <span>实时内容净化</span>
                </div>
                <div className="mt-0.5 text-[11px] leading-snug" style={{ color: theme.muted }}>
                  {purifyEnabled
                    ? `已启用 ${activePurifyCount} 条（含智能反义字还原）· 已净化 ${removedChars.toLocaleString()} 字`
                    : '已暂停，显示原文'}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenQuickReplace && (
                  <button
                    type="button"
                    onClick={onOpenQuickReplace}
                    className="rounded-lg border px-2 py-1 text-[10px] font-medium hover:bg-black/5"
                    style={{ borderColor: theme.border, color: theme.accent, backgroundColor: theme.surface }}
                  >
                    自定义替换
                  </button>
                )}
                {onOpenPurifyRules && (
                  <button
                    type="button"
                    onClick={onCloseDrawerForNav}
                    className="rounded-lg border px-2 py-1 text-[10px] font-medium hover:bg-black/5"
                    style={{ borderColor: theme.border, color: theme.accent, backgroundColor: theme.surface }}
                  >
                    管理
                  </button>
                )}
                <input
                  type="checkbox"
                  checked={purifyEnabled}
                  onChange={(e) => {
                    onUpdateSettings({ ...settings, purifyEnabled: e.target.checked });
                    onNotify(e.target.checked ? '已开启实时内容净化' : '已暂停内容净化，显示原文', 'info');
                  }}
                  className="h-4 w-4 accent-[#c24531]"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= 标签二：主题 ================= */}
      {settingsTab === 'theme' && (
        <div className="space-y-4">
          {/* 亮度与护眼暖光滤镜 */}
          <div
            className="space-y-3 rounded-xl border p-3"
            style={{ borderColor: theme.border, backgroundColor: theme.bg }}
          >
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                <span className="font-semibold">阅读亮度</span>
                <span className="font-mono">{brightness}%</span>
              </div>
              <input
                type="range"
                min={35}
                max={100}
                step={1}
                value={brightness}
                onChange={(e) => onUpdateSettings({ ...settings, brightness: Number(e.target.value) })}
                className="ink-slider w-full"
                style={sliderStyle}
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                <span className="font-semibold">护眼暖黄滤镜</span>
                <span className="font-mono">{eyeCareWarmth}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={45}
                step={1}
                value={eyeCareWarmth}
                onChange={(e) => onUpdateSettings({ ...settings, eyeCareWarmth: Number(e.target.value) })}
                className="ink-slider w-full"
                style={sliderStyle}
              />
            </div>
          </div>

          {/* 7 套精选主题色卡 */}
          <div>
            <div className="mb-2 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
              <span className="font-semibold tracking-wider">精选阅读主题（7 套）</span>
              <button
                type="button"
                disabled={importingBundle}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium hover:bg-black/5"
                style={{ borderColor: theme.border, color: theme.accent, backgroundColor: theme.bg }}
              >
                <Upload className="h-3 w-3" />
                <span>导入主题包</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(READER_THEMES) as ReaderThemeId[]).map((tid) => {
                const t = READER_THEMES[tid];
                const active = !settings.customThemeColors && settings.theme === tid;
                return (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => {
                      const patch: Partial<ReaderSettings> = {
                        theme: tid,
                        customThemeColors: null,
                      };
                      if (tid !== 'night') patch.dayThemeBeforeNight = tid;
                      onUpdateSettings({ ...settings, ...patch });
                    }}
                    className="flex items-center gap-2 rounded-xl border px-2.5 py-2.5 text-left text-xs transition"
                    style={{
                      backgroundColor: t.swatch,
                      color: t.text,
                      borderColor: active ? t.accent : t.border,
                      boxShadow: active ? `0 0 0 2px ${t.accent}44` : undefined,
                    }}
                  >
                    <span
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                      style={{
                        borderColor: active ? t.accent : `${t.text}28`,
                        backgroundColor: active ? t.accent : 'transparent',
                        color: '#fffefa',
                      }}
                    >
                      {active && <Check className="h-2.5 w-2.5" />}
                    </span>
                    <span className="truncate font-medium">{t.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 自定义背景与文字颜色 */}
          <div
            className="rounded-xl border p-3"
            style={{ borderColor: theme.border, backgroundColor: theme.bg }}
          >
            <div className="mb-2 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
              <span className="font-semibold">自定义配色</span>
              {settings.customThemeColors && (
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, customThemeColors: null })}
                  className="underline hover:opacity-80"
                  style={{ color: theme.accent }}
                >
                  清除自定义
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="flex items-center justify-between rounded-lg border px-2.5 py-1.5" style={{ borderColor: theme.border }}>
                <span>背景色</span>
                <input
                  type="color"
                  value={settings.customThemeColors?.bg || theme.bg}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      customThemeColors: {
                        bg: e.target.value,
                        text: settings.customThemeColors?.text || theme.text,
                      },
                    })
                  }
                  className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                />
              </label>
              <label className="flex items-center justify-between rounded-lg border px-2.5 py-1.5" style={{ borderColor: theme.border }}>
                <span>文字色</span>
                <input
                  type="color"
                  value={settings.customThemeColors?.text || theme.text}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      customThemeColors: {
                        bg: settings.customThemeColors?.bg || theme.bg,
                        text: e.target.value,
                      },
                    })
                  }
                  className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                />
              </label>
            </div>
          </div>

          {/* 沉浸信息栏显示开关 */}
          <div className="grid grid-cols-2 gap-2">
            <label
              className="flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium"
              style={{ borderColor: theme.border, backgroundColor: theme.bg }}
            >
              <span>沉浸页眉</span>
              <input
                type="checkbox"
                checked={showHeader}
                onChange={(e) => onUpdateSettings({ ...settings, showHeader: e.target.checked })}
                className="h-4 w-4 accent-[#c24531]"
              />
            </label>
            <label
              className="flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium"
              style={{ borderColor: theme.border, backgroundColor: theme.bg }}
            >
              <span>沉浸页脚</span>
              <input
                type="checkbox"
                checked={showFooter}
                onChange={(e) => onUpdateSettings({ ...settings, showFooter: e.target.checked })}
                className="h-4 w-4 accent-[#c24531]"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={() => {
              onChangeEngine(DEFAULT_READER_SETTINGS.engine);
              onUpdateSettings({
                ...DEFAULT_READER_SETTINGS,
                purifyEnabled: settings.purifyEnabled,
              });
              onNotify('已恢复全部默认阅读设置', 'info');
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition hover:bg-black/5"
            style={{ borderColor: theme.border, color: theme.muted }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>恢复默认阅读设置</span>
          </button>
        </div>
      )}

      {/* ================= 标签三：交互 ================= */}
      {settingsTab === 'interaction' && (
        <div className="space-y-4">
          {/* 阅读方式 */}
          <div>
            <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
              阅读方式
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'paginated', label: '左右翻页' },
                  { id: 'scrolled', label: '上下滚动' },
                ] as const
              ).map((m) => {
                const active = settings.flow === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onUpdateSettings({ ...settings, flow: m.id })}
                    className="rounded-xl border py-2 text-xs font-medium transition"
                    style={{
                      borderColor: active ? theme.accent : theme.border,
                      backgroundColor: active ? `${theme.accent}14` : theme.bg,
                      color: active ? theme.accent : theme.text,
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 翻页效果 */}
          {settings.flow === 'paginated' && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
                翻页效果
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    { id: 'simulation', label: '仿真' },
                    { id: 'cover', label: '覆盖' },
                    { id: 'slide', label: '平移' },
                    { id: 'none', label: '无动画' },
                  ] as Array<{ id: PageTurnMode; label: string }>
                ).map((modeOpt) => {
                  const active = pageTurnMode === modeOpt.id;
                  return (
                    <button
                      key={modeOpt.id}
                      type="button"
                      onClick={() => {
                        const needsNative = modeOpt.id === 'simulation' || modeOpt.id === 'cover';
                        if (needsNative) {
                          onChangeEngine('native');
                          onUpdateSettings({ ...settings, pageTurnMode: modeOpt.id, engine: 'native' });
                        } else {
                          onUpdateSettings({ ...settings, pageTurnMode: modeOpt.id });
                        }
                      }}
                      className="rounded-xl border py-2 text-xs font-medium transition"
                      style={{
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? `${theme.accent}14` : theme.bg,
                        color: active ? theme.accent : theme.text,
                      }}
                    >
                      {modeOpt.label}
                    </button>
                  );
                })}
              </div>
              {requiresNativeAnim && (
                <div
                  className="mt-1.5 rounded-lg px-2.5 py-1 text-[11px]"
                  style={{ backgroundColor: `${theme.accent}12`, color: theme.accent }}
                >
                  已自动启用原生引擎驱动{pageTurnMode === 'simulation' ? '仿真卷页' : '覆盖'}动画
                </div>
              )}
            </div>
          )}

          {/* 横滑灵敏度 + 点击翻页区域 */}
          {settings.flow === 'paginated' && (
            <>
              <div>
                <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
                  横滑手感（横竖屏统一阈值）
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'high', label: '轻滑灵敏 (18px)' },
                      { id: 'normal', label: '标准防误触 (32px)' },
                    ] as Array<{ id: SwipeSensitivity; label: string }>
                  ).map((opt) => {
                    const active = swipeSensitivity === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateSettings({ ...settings, swipeSensitivity: opt.id })}
                        className="rounded-xl border px-2 py-2 text-[11px] font-medium transition"
                        style={{
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? `${theme.accent}14` : theme.bg,
                          color: active ? theme.accent : theme.text,
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
                  点击翻页区域
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'standard', label: '左上一页 / 右下一页' },
                      { id: 'full-next', label: '全屏轻点下一页' },
                    ] as Array<{ id: ReaderTapTurnMode; label: string }>
                  ).map((opt) => {
                    const active = tapTurnMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateSettings({ ...settings, tapTurnMode: opt.id })}
                        className="rounded-xl border px-2 py-2 text-[11px] font-medium transition"
                        style={{
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? `${theme.accent}14` : theme.bg,
                          color: active ? theme.accent : theme.text,
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* 音量键翻页 & 常亮防息屏 */}
          <div className="grid grid-cols-2 gap-2">
            <label
              className="flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-xs font-medium"
              style={{ borderColor: theme.border, backgroundColor: theme.bg }}
            >
              <span>音量键翻页</span>
              <input
                type="checkbox"
                checked={volumeKeyPaging}
                onChange={(e) => {
                  onUpdateSettings({ ...settings, volumeKeyPaging: e.target.checked });
                  onNotify(e.target.checked ? '已开启音量键翻页（Android 端生效）' : '已关闭音量键翻页', 'info');
                }}
                className="h-4 w-4 accent-[#c24531]"
              />
            </label>
            <label
              className="flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-xs font-medium"
              style={{ borderColor: theme.border, backgroundColor: theme.bg }}
            >
              <span>常亮防息屏</span>
              <input
                type="checkbox"
                checked={keepScreenOn}
                onChange={(e) => onUpdateSettings({ ...settings, keepScreenOn: e.target.checked })}
                className="h-4 w-4 accent-[#c24531]"
              />
            </label>
          </div>

          {/* 渲染引擎 */}
          <div>
            <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
              渲染引擎
            </div>
            <div className="space-y-2">
              {[
                {
                  id: 'native' as const,
                  title: '原生引擎',
                  desc: '仿真/覆盖翻页、轻滑即翻、段落批注与听书高亮',
                },
                {
                  id: 'foliate' as const,
                  title: 'Foliate 引擎',
                  desc: '标准 EPUB 3 复杂图文排版（平移/无动画/滚动）',
                },
              ].map((eng) => {
                const active = desiredEngine === eng.id;
                return (
                  <button
                    key={eng.id}
                    type="button"
                    onClick={() => {
                      onChangeEngine(eng.id);
                      const nextMode =
                        eng.id === 'foliate' && (pageTurnMode === 'simulation' || pageTurnMode === 'cover')
                          ? 'slide'
                          : pageTurnMode;
                      onUpdateSettings({ ...settings, engine: eng.id, pageTurnMode: nextMode });
                    }}
                    className="flex w-full items-start justify-between rounded-xl border px-3 py-2 text-left transition"
                    style={{
                      borderColor: active ? theme.accent : theme.border,
                      backgroundColor: active ? `${theme.accent}14` : theme.bg,
                    }}
                  >
                    <div className="min-w-0 pr-2">
                      <div className="text-xs font-semibold" style={{ color: active ? theme.accent : theme.text }}>
                        {eng.title}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-snug" style={{ color: theme.muted }}>
                        {eng.desc}
                      </div>
                    </div>
                    {active && <Check className="mt-0.5 h-4 w-4 shrink-0" style={{ color: theme.accent }} />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ================= 标签四：听书 ================= */}
      {settingsTab === 'tts' && (
        <div className="space-y-4">
          {/* 朗读引擎选择 */}
          <div>
            <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
              朗读语音引擎
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'online-aispeech', label: '在线 AI 主播' },
                  { id: 'system', label: '系统离线' },
                  { id: 'custom-http', label: '自定义接口' },
                ] as Array<{ id: TtsEngineId; label: string }>
              ).map((eng) => {
                const active = ttsPrefs.engine === eng.id;
                return (
                  <button
                    key={eng.id}
                    type="button"
                    onClick={() => onUpdateTtsPrefs({ engine: eng.id })}
                    className="rounded-xl border px-1.5 py-2 text-[11px] font-medium transition"
                    style={{
                      borderColor: active ? theme.accent : theme.border,
                      backgroundColor: active ? `${theme.accent}14` : theme.bg,
                      color: active ? theme.accent : theme.text,
                    }}
                  >
                    {eng.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 思必驰 16 款高清主播 */}
          {ttsPrefs.engine === 'online-aispeech' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-1 text-[11px]">
                  {(['女声', '男声', '少年/童声'] as const).map((cat) => {
                    const active = voiceCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setVoiceCategory(cat)}
                        className="rounded-lg border px-2 py-0.5 font-medium transition"
                        style={{
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? `${theme.accent}14` : 'transparent',
                          color: active ? theme.accent : theme.muted,
                        }}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
                <span className="text-[10px]" style={{ color: theme.muted }}>
                  离线自动切系统
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {groupedAiVoices.map((v) => {
                  const active = ttsPrefs.aiVoiceCode === v.code;
                  return (
                    <div
                      key={v.code}
                      className="flex items-center justify-between rounded-xl border px-2.5 py-1.5"
                      style={{
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? `${theme.accent}14` : theme.bg,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onUpdateTtsPrefs({ aiVoiceCode: v.code })}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate text-xs font-semibold" style={{ color: active ? theme.accent : theme.text }}>
                          {v.name}
                        </div>
                        <div className="truncate text-[10px]" style={{ color: theme.muted }}>
                          {v.desc}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onPreviewAiVoice(v.code)}
                        title="试听主播"
                        className="ml-1 shrink-0 rounded-lg p-1 hover:bg-black/10"
                        style={{ color: theme.accent }}
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 系统离线语音选择 */}
          {ttsPrefs.engine === 'system' && ttsVoices.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
                系统发音人
              </div>
              <select
                value={ttsPrefs.voiceURI}
                onChange={(e) => onUpdateTtsPrefs({ voiceURI: e.target.value })}
                className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
                style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
              >
                {ttsVoices.map((v) => (
                  <option key={v.uri} value={v.uri}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* 自定义 HTTP TTS 接口 */}
          {ttsPrefs.engine === 'custom-http' && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
                HTTP 语音合成 URL 模板
              </div>
              <input
                type="text"
                value={ttsPrefs.customHttpUrl}
                onChange={(e) => onUpdateTtsPrefs({ customHttpUrl: e.target.value })}
                placeholder="https://example.com/tts?text={{speakText}}&speed={{speakSpeed}}"
                className="w-full rounded-xl border px-3 py-2 font-mono text-[11px] outline-none"
                style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
              />
              <p className="mt-1 text-[10px]" style={{ color: theme.muted }}>
                支持占位符 `{'{{speakText}}'}` 与 `{'{{speakSpeed}}'}`，合成失败自动回退系统语音。
              </p>
            </div>
          )}

          {/* 语速与定时关闭 */}
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: theme.muted }}>
                <span className="font-semibold tracking-wider">朗读语速</span>
                <span className="font-mono">{ttsPrefs.rate.toFixed(1)}x</span>
              </div>
              <input
                type="range"
                min={0.6}
                max={2.0}
                step={0.1}
                value={ttsPrefs.rate}
                onChange={(e) => onUpdateTtsPrefs({ rate: Number(e.target.value) })}
                className="ink-slider w-full"
                style={sliderStyle}
              />
            </div>

            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider" style={{ color: theme.muted }}>
                定时停止听书 {ttsPlaying ? '（朗读中）' : ''}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {SLEEP_OPTIONS.map((opt) => {
                  const active = sleepMinutes === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onSetSleepTimer(opt.value)}
                      className="rounded-lg border py-1.5 text-[11px] font-medium transition"
                      style={{
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? `${theme.accent}14` : theme.bg,
                        color: active ? theme.accent : theme.text,
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 自动阅读 / 自动翻页 */}
          <div
            className="rounded-xl border p-3"
            style={{ borderColor: theme.border, backgroundColor: theme.bg }}
          >
            <div className="mb-2 flex items-center justify-between">
              <div>
                <div className="text-xs font-semibold">自动阅读 / 自动翻页</div>
                <div className="text-[10px]" style={{ color: theme.muted }}>
                  {settings.flow === 'paginated' ? '按档位定时自动翻下一页' : '按档位匀速自动向下滚动'}
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleAutoRead}
                className="inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium text-white shadow-sm"
                style={{ backgroundColor: theme.accent }}
              >
                {autoReadActive ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                <span>{autoReadActive ? '停止' : '开启'}</span>
              </button>
            </div>
            <div className="flex items-center gap-2 text-[11px]" style={{ color: theme.muted }}>
              <span>慢</span>
              <input
                type="range"
                min={1}
                max={10}
                step={1}
                value={autoReadSpeed}
                onChange={(e) => onUpdateSettings({ ...settings, autoReadSpeed: Number(e.target.value) })}
                className="ink-slider flex-1"
                style={sliderStyle}
              />
              <span>快 ({autoReadSpeed}档)</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
