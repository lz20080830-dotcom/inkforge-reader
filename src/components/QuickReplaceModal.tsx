import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Pencil, Replace, Trash2, X } from 'lucide-react';
import {
  applyQuickReplaceRule,
  deleteReplaceRule,
  getBookCustomReplaceRules,
  loadReplaceRules,
  previewBookReplace,
  subscribeReplaceRulesChange,
  toggleReplaceRule,
  type QuickReplaceInput,
  type QuickReplaceMode,
} from '../lib/purify';
import type { BookRecord, ReplaceRule } from '../types';

export interface QuickReplaceTheme {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
}

interface QuickReplaceModalProps {
  book: BookRecord;
  displayBook: BookRecord;
  currentChapterIndex: number;
  initialFind?: string;
  purifyEnabled: boolean;
  theme: QuickReplaceTheme;
  onEnsurePurifyEnabled: () => void;
  onClose: () => void;
  onOpenPurifyRules?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const MODE_OPTIONS: Array<{ id: QuickReplaceMode; label: string }> = [
  { id: 'text', label: '单条替换' },
  { id: 'batch', label: '批量替换' },
  { id: 'swap', label: '双向互换' },
  { id: 'regex', label: '正则替换' },
];

const QUICK_SWAP_PRESETS: Array<[string, string]> = [
  ['大', '小'],
  ['好', '坏'],
  ['上', '下'],
  ['有', '没'],
  ['是', '不'],
];

export function QuickReplaceModal({
  book,
  displayBook,
  currentChapterIndex,
  initialFind = '',
  purifyEnabled,
  theme,
  onEnsurePurifyEnabled,
  onClose,
  onOpenPurifyRules,
  onNotify,
}: QuickReplaceModalProps) {
  const [mode, setMode] = useState<QuickReplaceMode>('text');
  const [find, setFind] = useState(initialFind);
  const [replaceWith, setReplaceWith] = useState('');
  const [batchText, setBatchText] = useState('');
  const [scopeBookOnly, setScopeBookOnly] = useState(true);
  const [scopeTitle, setScopeTitle] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [rulesVersion, setRulesVersion] = useState(0);

  useEffect(() => {
    setFind(initialFind);
  }, [initialFind]);

  useEffect(() => subscribeReplaceRulesChange(() => setRulesVersion((v) => v + 1)), []);

  const customRules = useMemo(
    () => getBookCustomReplaceRules(book, loadReplaceRules()),
    [book, rulesVersion]
  );

  const hasQuery = mode === 'batch' ? batchText.trim().length > 0 : find.length > 0;
  const isBinaryOnly = displayBook.chapters.length === 0;

  const inputPayload: QuickReplaceInput = useMemo(
    () => ({
      find,
      replaceWith,
      batchText,
      mode,
      scopeBookOnly,
      scopeTitle,
      bookTitle: book.title,
      sourceUrl: book.sourceUrl,
    }),
    [find, replaceWith, batchText, mode, scopeBookOnly, scopeTitle, book.title, book.sourceUrl]
  );

  const preview = useMemo(() => {
    if (!hasQuery || isBinaryOnly) return null;
    return previewBookReplace(displayBook, inputPayload, currentChapterIndex);
  }, [hasQuery, isBinaryOnly, displayBook, inputPayload, currentChapterIndex]);

  const handleSwapInputs = () => {
    setFind(replaceWith);
    setReplaceWith(find);
  };

  const resetForm = () => {
    setFind('');
    setReplaceWith('');
    setBatchText('');
    setEditingRuleId(null);
  };

  const handleApply = () => {
    const res = applyQuickReplaceRule(inputPayload, editingRuleId || undefined);
    if (res.error) {
      onNotify(res.error, 'error');
      return;
    }
    if (!purifyEnabled) {
      onEnsurePurifyEnabled();
    }
    if (mode === 'batch') {
      onNotify(
        `已批量应用 ${res.rules.length} 条自定义替换（新增 ${res.added} / 更新 ${res.updated}）`,
        'success'
      );
    } else if (editingRuleId) {
      onNotify('已更新自定义替换规则并实时生效', 'success');
    } else if (res.updated > 0) {
      onNotify('已更新同名自定义替换规则并实时生效', 'success');
    } else {
      const hitTip =
        preview && preview.valid && preview.totalHits > 0
          ? `（命中 ${preview.totalHits} 处）`
          : '';
      onNotify(`已应用自定义替换${hitTip}，可随时在下方撤回`, 'success');
    }
    resetForm();
  };

  const handleEditRule = (rule: ReplaceRule) => {
    setEditingRuleId(rule.id);
    setScopeBookOnly(Boolean(rule.scope.trim()));
    setScopeTitle(Boolean(rule.scopeTitle));
    if (rule.isSwap) {
      setMode('swap');
      const parts = rule.pattern.split(/\s*(?:<->|↔|⇄|=)\s*/);
      if (parts.length === 2) {
        setFind(parts[0]);
        setReplaceWith(parts[1]);
      } else {
        setFind(rule.pattern);
        setReplaceWith('');
      }
    } else if (rule.isRegex) {
      setMode('regex');
      setFind(rule.pattern);
      setReplaceWith(rule.replacement);
    } else {
      setMode('text');
      setFind(rule.pattern);
      setReplaceWith(rule.replacement);
    }
  };

  const handleDeleteRule = (rule: ReplaceRule) => {
    deleteReplaceRule(rule.id);
    if (editingRuleId === rule.id) resetForm();
    onNotify('已撤回并删除该替换规则，正文已实时恢复', 'info');
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[58] flex items-end justify-center bg-black/35 backdrop-blur-[1px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="animate-slide-up safe-bottom flex max-h-[86dvh] w-full max-w-md flex-col rounded-t-3xl border shadow-float sm:rounded-2xl"
        style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div
          className="flex shrink-0 items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: theme.border }}
        >
          <div className="flex items-center gap-2">
            <Replace className="h-4 w-4 shrink-0" style={{ color: theme.accent }} />
            <h3 className="font-serif text-base font-bold">自定义一键替换</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 transition hover:bg-black/10"
            title="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 可滚动内容区 */}
        <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4 scrollbar-thin">
          {/* 模式切换 */}
          <div
            className="grid grid-cols-4 gap-1 rounded-xl border p-1 text-[11px]"
            style={{ backgroundColor: theme.bg, borderColor: theme.border }}
          >
            {MODE_OPTIONS.map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={Boolean(editingRuleId) && opt.id === 'batch'}
                  onClick={() => setMode(opt.id)}
                  className="rounded-lg px-1.5 py-1.5 font-medium transition disabled:opacity-40"
                  style={{
                    backgroundColor: active ? theme.accent : 'transparent',
                    color: active ? '#ffffff' : theme.muted,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* 输入区 */}
          {mode === 'batch' ? (
            <div className="space-y-1.5">
              <textarea
                rows={4}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                placeholder={'每行一条自定义替换规则：\n原词=新词\n张三->李四\n要删除的水印词'}
                className="w-full rounded-xl border px-3 py-2.5 font-mono text-xs leading-relaxed outline-none focus:border-[#c24531]"
                style={{ backgroundColor: theme.bg, borderColor: theme.border, color: theme.text }}
              />
              <p className="text-[11px]" style={{ color: theme.muted }}>
                支持 <span className="font-mono">=</span>、<span className="font-mono">-&gt;</span>、
                <span className="font-mono">=&gt;</span>、<span className="font-mono">→</span> 分隔；仅填原词表示删除。
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1 space-y-2">
                  <input
                    type="text"
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleApply()}
                    placeholder={
                      mode === 'swap'
                        ? '词 A（如：大）'
                        : mode === 'regex'
                          ? '正则表达式（如：第\\d+页）'
                          : '输入原文字或词语...'
                    }
                    className="w-full rounded-xl border px-3 py-2 text-sm outline-none focus:border-[#c24531]"
                    style={{ backgroundColor: theme.bg, borderColor: theme.border, color: theme.text }}
                  />
                  <input
                    type="text"
                    value={replaceWith}
                    onChange={(e) => setReplaceWith(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleApply()}
                    placeholder={
                      mode === 'swap'
                        ? '词 B（如：小）'
                        : mode === 'regex'
                          ? '替换为（支持 $1，留空即删除）'
                          : '替换为新文字/词（留空即删除）'
                    }
                    className="w-full rounded-xl border px-3 py-2 text-sm outline-none focus:border-[#c24531]"
                    style={{ backgroundColor: theme.bg, borderColor: theme.border, color: theme.text }}
                  />
                </div>
                <button
                  type="button"
                  onClick={handleSwapInputs}
                  title="对调上下两框内容"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition hover:bg-black/5"
                  style={{ backgroundColor: theme.bg, borderColor: theme.border, color: theme.accent }}
                >
                  <ArrowLeftRight className="h-4 w-4" />
                </button>
              </div>

              {mode === 'swap' && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span style={{ color: theme.muted }}>常用互换：</span>
                  {QUICK_SWAP_PRESETS.map(([a, b]) => (
                    <button
                      key={`${a}-${b}`}
                      type="button"
                      onClick={() => {
                        setFind(a);
                        setReplaceWith(b);
                      }}
                      className="rounded-full border px-2.5 py-0.5 font-medium transition hover:bg-black/5"
                      style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
                    >
                      {a}↔{b}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 范围与选项 */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div
              className="inline-flex overflow-hidden rounded-lg border p-0.5 text-[11px]"
              style={{ backgroundColor: theme.bg, borderColor: theme.border }}
            >
              <button
                type="button"
                onClick={() => setScopeBookOnly(true)}
                className="rounded-md px-2.5 py-1 font-medium transition"
                style={{
                  backgroundColor: scopeBookOnly ? theme.accent : 'transparent',
                  color: scopeBookOnly ? '#ffffff' : theme.muted,
                }}
              >
                仅本书
              </button>
              <button
                type="button"
                onClick={() => setScopeBookOnly(false)}
                className="rounded-md px-2.5 py-1 font-medium transition"
                style={{
                  backgroundColor: !scopeBookOnly ? theme.accent : 'transparent',
                  color: !scopeBookOnly ? '#ffffff' : theme.muted,
                }}
              >
                全书架通用
              </button>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={scopeTitle}
                onChange={(e) => setScopeTitle(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#c24531]"
              />
              <span>同时替换章节标题</span>
            </label>
          </div>

          {/* 实时命中预览 */}
          {isBinaryOnly ? (
            <div
              className="rounded-xl border px-3 py-2.5 text-[11px] leading-relaxed"
              style={{ backgroundColor: theme.bg, borderColor: theme.border, color: theme.muted }}
            >
              当前书籍为纯二进制电子书，暂不支持实时命中统计；规则保存后仍会在后续文本/抓取书籍中生效。
            </div>
          ) : (
            hasQuery &&
            preview && (
              <div
                className="space-y-2 rounded-xl border px-3 py-2.5 text-[11px]"
                style={{ backgroundColor: theme.bg, borderColor: theme.border }}
              >
                {!preview.valid ? (
                  <p className="text-red-500">{preview.error}</p>
                ) : preview.totalHits > 0 ? (
                  <>
                    <div className="font-medium">
                      全书命中{' '}
                      <span className="font-mono font-bold" style={{ color: theme.accent }}>
                        {preview.totalHits}
                      </span>{' '}
                      处（覆盖 <span className="font-mono">{preview.chapterHits}</span> 章 · 本章{' '}
                      <span className="font-mono">{preview.currentChapterHits}</span> 处）
                      {mode === 'batch' ? ` · ${preview.ruleCount} 条规则` : ''}
                    </div>
                    <div className="space-y-1.5">
                      {preview.samples.slice(0, 2).map((s, idx) => (
                        <div
                          key={`${s.chapterIndex}-${idx}`}
                          className="rounded-lg border px-2.5 py-1.5 leading-relaxed"
                          style={{ borderColor: theme.border, backgroundColor: theme.surface }}
                        >
                          <div className="line-through opacity-55">{s.before}</div>
                          <div className="mt-0.5 font-medium" style={{ color: theme.accent }}>
                            → {s.after}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p style={{ color: theme.muted }}>
                    当前书籍暂未匹配到该文字（保存后仍会对新增章节生效）。
                  </p>
                )}
              </div>
            )
          )}

          {/* 主操作按钮 */}
          <div className="flex items-center gap-2">
            {editingRuleId && (
              <button
                type="button"
                onClick={resetForm}
                className="rounded-xl border px-3.5 py-2.5 text-xs font-medium"
                style={{ borderColor: theme.border, color: theme.text }}
              >
                取消编辑
              </button>
            )}
            <button
              type="button"
              onClick={handleApply}
              className="flex-1 rounded-xl px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:opacity-90"
              style={{ backgroundColor: theme.accent }}
            >
              {editingRuleId
                ? '保存修改'
                : preview && preview.valid && preview.totalHits > 0
                  ? `一键替换（影响 ${preview.totalHits} 处）`
                  : '一键替换'}
            </button>
          </div>

          {/* 本书已设自定义替换列表 */}
          <div className="border-t pt-3.5" style={{ borderColor: theme.border }}>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold">
                本书已设自定义替换（{customRules.length}）
              </span>
              {onOpenPurifyRules && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenPurifyRules();
                  }}
                  className="text-[11px] underline hover:opacity-80"
                  style={{ color: theme.accent }}
                >
                  去规则管理查看全部
                </button>
              )}
            </div>

            {customRules.length === 0 ? (
              <p className="py-3 text-center text-[11px]" style={{ color: theme.muted }}>
                暂无自定义替换规则。上方输入任意原词与新词即可实时替换，随时可撤回恢复原文。
              </p>
            ) : (
              <div className="space-y-2">
                {customRules.map((rule) => {
                  const displaySummary = rule.isSwap
                    ? rule.pattern.replace(/\s*=\s*/g, ' ↔ ')
                    : rule.replacement
                      ? `${rule.pattern} → ${rule.replacement}`
                      : `删除「${rule.pattern}」`;
                  const isBookScoped = Boolean(rule.scope.trim());
                  return (
                    <div
                      key={rule.id}
                      className="flex items-center gap-2 rounded-xl border px-3 py-2 text-xs"
                      style={{
                        borderColor: theme.border,
                        backgroundColor: theme.bg,
                        opacity: rule.isEnabled ? 1 : 0.6,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={rule.isEnabled}
                        onChange={(e) => toggleReplaceRule(rule.id, e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 accent-[#c24531]"
                        title={rule.isEnabled ? '停用此规则' : '启用此规则'}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{displaySummary}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]" style={{ color: theme.muted }}>
                          <span
                            className="rounded px-1.5 py-0.5"
                            style={{ backgroundColor: theme.surface }}
                          >
                            {isBookScoped ? '仅本书' : '全局'}
                          </span>
                          {rule.isSwap && <span>互换</span>}
                          {rule.isRegex && <span>正则</span>}
                          {rule.scopeTitle && <span>含标题</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleEditRule(rule)}
                        title="编辑"
                        className="shrink-0 rounded-lg p-1.5 transition hover:bg-black/10"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteRule(rule)}
                        title="撤回并删除"
                        className="shrink-0 rounded-lg p-1.5 text-red-500 transition hover:bg-red-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
