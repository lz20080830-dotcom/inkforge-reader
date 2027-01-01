import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import JSZip from 'jszip';
import {
  ChevronUp,
  Download,
  Eraser,
  FileUp,
  MoreHorizontal,
  Pencil,
  Plus,
  Replace,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  PURIFY_SAMPLE_TEXT,
  PURIFY_SAMPLE_TITLE,
  applyQuickReplaceRule,
  deleteReplaceRule,
  detectChapterAntonymPoison,
  exportReplaceRulesToLegadoJson,
  importReplaceRulesBulk,
  isDuplicateTitleParagraph,
  loadReplaceRules,
  normalizeTitleForDedup,
  parseImportedReplaceRules,
  purifyTextWithStats,
  resetReplaceRules,
  setReplaceRulesEnabledBatch,
  subscribeReplaceRulesChange,
  toggleReplaceRule,
  upsertReplaceRule,
  validateReplacePattern,
} from '../lib/purify';
import { saveExportedFile } from '../lib/clientExporter';
import { fetchHtml } from '../lib/fetcher';
import { ConfirmDialog } from './ConfirmDialog';
import type { ReplaceRule } from '../types';

const PRESET_PURIFY_URLS = [
  {
    label: 'TTTTTiT 精选净化规则 (100+)',
    url: 'https://cdn.jsdelivr.net/gh/TTTTTiT/yuedu@master/%E5%87%80%E5%8C%96%E8%A7%84%E5%88%99.json',
  },
  {
    label: 'LM-Firefly 净化与排版规则',
    url: 'https://cdn.jsdelivr.net/gh/LM-Firefly/booksource@master/ReplaceRule.json',
  },
];

export interface PurifyRulesPanelHandle {
  handleBack: () => boolean;
}

interface PurifyRulesPanelProps {
  purifyEnabled: boolean;
  onTogglePurifyEnabled: (enabled: boolean) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

function createBlankReplaceRule(): ReplaceRule {
  return {
    id: `replace-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: '',
    group: '自定义',
    pattern: '',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    excludeScope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: false,
  };
}

export const PurifyRulesPanel = forwardRef<PurifyRulesPanelHandle, PurifyRulesPanelProps>(
  function PurifyRulesPanel({ purifyEnabled, onTogglePurifyEnabled, onNotify }, ref) {
    const [version, setVersion] = useState(0);
    const [searchQuery, setSearchQuery] = useState('');
    const [activeGroup, setActiveGroup] = useState('全部');

    // 快捷工具折叠状态（默认收起，保持页面清爽，点击一键展开）
    const [testOpen, setTestOpen] = useState(false);
    const [quickOpen, setQuickOpen] = useState(false);
    const [moreMenuOpen, setMoreMenuOpen] = useState(false);
    const [confirmResetOpen, setConfirmResetOpen] = useState(false);
    const [testTitle, setTestTitle] = useState(PURIFY_SAMPLE_TITLE);
    const [testText, setTestText] = useState(PURIFY_SAMPLE_TEXT);
    const [testScope, setTestScope] = useState('');

    // 快捷自定义替换卡片状态
    const [quickFind, setQuickFind] = useState('');
    const [quickRep, setQuickRep] = useState('');
    const [quickScope, setQuickScope] = useState('');
    const [quickMode, setQuickMode] = useState<'text' | 'swap'>('text');

    // 新增/编辑弹窗状态
    const [editorOpen, setEditorOpen] = useState(false);
    const [isCreating, setIsCreating] = useState(false);
    const [draft, setDraft] = useState<ReplaceRule>(() => createBlankReplaceRule());

    // 导入弹窗状态
    const [importOpen, setImportOpen] = useState(false);
    const [importTab, setImportTab] = useState<'paste' | 'file' | 'url'>('paste');
    const [importText, setImportText] = useState('');
    const [importUrl, setImportUrl] = useState('');
    const [importing, setImporting] = useState(false);
    const [confirmDeleteRule, setConfirmDeleteRule] = useState<ReplaceRule | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => subscribeReplaceRulesChange(() => setVersion((v) => v + 1)), []);

    useEffect(() => {
      const close = () => setMoreMenuOpen(false);
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        setMoreMenuOpen(false);
        setEditorOpen(false);
        setImportOpen(false);
      };
      window.addEventListener('click', close);
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('click', close);
        window.removeEventListener('keydown', onKey);
      };
    }, []);

    useImperativeHandle(ref, () => ({
      handleBack() {
        if (confirmDeleteRule) {
          setConfirmDeleteRule(null);
          return true;
        }
        if (confirmResetOpen) {
          setConfirmResetOpen(false);
          return true;
        }
        if (moreMenuOpen) {
          setMoreMenuOpen(false);
          return true;
        }
        if (importOpen) {
          setImportOpen(false);
          return true;
        }
        if (editorOpen) {
          setEditorOpen(false);
          return true;
        }
        return false;
      },
    }));

    const rules = useMemo(() => loadReplaceRules(), [version]);
    const enabledCount = useMemo(() => rules.filter((r) => r.isEnabled).length, [rules]);

    const groups = useMemo(() => {
      const set = new Set<string>(['自定义替换', '错字与反义词还原', '错乱与乱码', '导航与分页', '广告与水印', '排版与标题']);
      for (const r of rules) {
        if (r.group && r.group.trim()) set.add(r.group.trim());
      }
      return ['全部', ...Array.from(set)];
    }, [rules]);

    const filteredRules = useMemo(() => {
      const q = searchQuery.trim().toLowerCase();
      return rules.filter((r) => {
        if (activeGroup !== '全部' && r.group !== activeGroup) return false;
        if (!q) return true;
        return (
          r.name.toLowerCase().includes(q) ||
          r.pattern.toLowerCase().includes(q) ||
          r.group.toLowerCase().includes(q) ||
          r.scope.toLowerCase().includes(q)
        );
      });
    }, [rules, activeGroup, searchQuery]);

    // 实时试测台计算
    const testResult = useMemo(() => {
      const trimmedScope = testScope.trim();
      const ctx = trimmedScope
        ? /^https?:\/\//i.test(trimmedScope) || trimmedScope.includes('.')
          ? { sourceUrl: trimmedScope, bookTitle: trimmedScope }
          : { bookTitle: trimmedScope }
        : {};
      const titleRes = testTitle
        ? purifyTextWithStats(testTitle, rules, ctx, 'title')
        : { text: '', matchedRules: [], removedChars: 0 };
      const bodyLines = testText.replace(/\r\n?/g, '\n').split('\n');
      const cleanedLines: string[] = [];
      const hitMap = new Map<string, { id: string; name: string; hits: number }>();
      let removedChars = titleRes.removedChars;

      for (const h of titleRes.matchedRules) {
        hitMap.set(h.id, { ...h });
      }

      const normTitles = new Set<string>();
      const cleanedTitle = titleRes.text.trim();
      const origNorm = testTitle ? normalizeTitleForDedup(testTitle) : '';
      const nextNorm = cleanedTitle ? normalizeTitleForDedup(cleanedTitle) : '';
      if (origNorm) normTitles.add(origNorm);
      if (nextNorm) normTitles.add(nextNorm);

      let contentIdx = 0;
      const smartAntonymGate = detectChapterAntonymPoison(bodyLines.join('\n'));
      for (const line of bodyLines) {
        const res = purifyTextWithStats(line, rules, ctx, 'content', { smartAntonymGate });
        removedChars += res.removedChars;
        for (const h of res.matchedRules) {
          const prev = hitMap.get(h.id);
          if (prev) prev.hits += h.hits;
          else hitMap.set(h.id, { ...h });
        }
        const trimmed = res.text.trim();
        if (trimmed) {
          if (contentIdx < 3 && isDuplicateTitleParagraph(line, trimmed, normTitles)) {
            removedChars += trimmed.length;
            const dedupId = 'builtin-dedup-title';
            const prev = hitMap.get(dedupId);
            if (prev) prev.hits += 1;
            else hitMap.set(dedupId, { id: dedupId, name: '自动去除首段重复标题', hits: 1 });
          } else {
            cleanedLines.push(trimmed);
          }
          contentIdx++;
        }
      }

      return {
        title: titleRes.text.trim(),
        body: cleanedLines.join('\n'),
        removedChars,
        hits: Array.from(hitMap.values()),
      };
    }, [testTitle, testText, testScope, rules]);

    const patternError = useMemo(
      () => (draft.pattern ? validateReplacePattern(draft.pattern, draft.isRegex, Boolean(draft.isSwap)) : null),
      [draft.pattern, draft.isRegex, draft.isSwap]
    );

    const openNew = () => {
      setDraft(createBlankReplaceRule());
      setIsCreating(true);
      setEditorOpen(true);
    };

    const openEdit = (rule: ReplaceRule) => {
      setDraft({ ...rule, excludeScope: rule.excludeScope || '' });
      setIsCreating(false);
      setEditorOpen(true);
    };

    const handleSaveDraft = () => {
      if (!draft.name.trim()) {
        onNotify('请填写规则名称', 'error');
        return;
      }
      const err = validateReplacePattern(draft.pattern, draft.isRegex, Boolean(draft.isSwap));
      if (err) {
        onNotify(`匹配表达式有误：${err}`, 'error');
        return;
      }
      if (!draft.scopeContent && !draft.scopeTitle) {
        onNotify('请至少勾选「作用于正文」或「作用于标题」', 'error');
        return;
      }
      upsertReplaceRule({
        ...draft,
        name: draft.name.trim(),
        group: draft.group.trim() || '自定义',
        scope: draft.scope.trim(),
        excludeScope: draft.excludeScope?.trim() || undefined,
      });
      setEditorOpen(false);
      onNotify(`已${isCreating ? '新增' : '更新'}净化规则「${draft.name.trim()}」`, 'success');
    };

    const handleBatchToggle = (enabled: boolean) => {
      const ids = filteredRules.map((r) => r.id);
      if (ids.length === 0) return;
      setReplaceRulesEnabledBatch(ids, enabled);
      onNotify(`已${enabled ? '启用' : '禁用'}当前筛选的 ${ids.length} 条净化规则`, 'info');
    };

    const handleReset = () => {
      setConfirmResetOpen(true);
    };

    const executeReset = () => {
      setConfirmResetOpen(false);
      resetReplaceRules();
      setActiveGroup('全部');
      onNotify('已恢复默认净化规则库', 'success');
    };

    const handleImportFromUrl = async () => {
      const u = importUrl.trim();
      if (!u) {
        onNotify('请输入净化规则 JSON 直链地址', 'error');
        return;
      }
      setImporting(true);
      try {
        const resp = await fetchHtml(u, { encoding: 'utf-8', retries: 1 });
        processImportRaw(resp.html);
        setImportUrl('');
      } catch (err) {
        onNotify(`拉取失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setImporting(false);
      }
    };

    const handleExportJson = async () => {
      const jsonStr = exportReplaceRulesToLegadoJson(rules);
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const res = await saveExportedFile(blob, '墨铸净化规则-Legado兼容.json');
      if (!res.cancelled) {
        onNotify(res.message, res.success ? 'success' : 'error');
      }
    };

    const processImportRaw = (rawText: string) => {
      const cleaned = rawText.replace(/^\uFEFF/, '').trim();
      if (!cleaned) {
        onNotify('请输入或选择净化规则 JSON 内容', 'error');
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(cleaned);
      } catch (err) {
        onNotify(`JSON 格式错误：${err instanceof Error ? err.message : String(err)}`, 'error');
        return;
      }
      const res = parseImportedReplaceRules(parsed);
      if (res.rules.length === 0) {
        onNotify(`未导入任何有效净化规则（已跳过 ${res.skipped} 条无效/重复项）`, 'error');
        return;
      }
      const merged = importReplaceRulesBulk(res.rules);
      setImportOpen(false);
      setImportText('');
      onNotify(
        `已导入净化规则：新增 ${merged.added} 条、更新 ${merged.updated} 条${res.skipped > 0 ? `（跳过 ${res.skipped} 条无效/重复）` : ''}`,
        'success'
      );
    };

    const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setImporting(true);
      try {
        if (file.name.toLowerCase().endsWith('.zip')) {
          const zip = await JSZip.loadAsync(await file.arrayBuffer());
          const jsonEntries = Object.values(zip.files).filter(
            (entry) => !entry.dir && !entry.name.toLowerCase().includes('__macosx') && entry.name.toLowerCase().endsWith('.json')
          );
          if (jsonEntries.length === 0) {
            onNotify('压缩包内未找到 JSON 净化规则文件', 'error');
            return;
          }
          const combined: ReplaceRule[] = [];
          let totalSkipped = 0;
          for (const entry of jsonEntries) {
            try {
              const raw = (await entry.async('string')).replace(/^\uFEFF/, '');
              const parsed = JSON.parse(raw);
              const res = parseImportedReplaceRules(parsed);
              combined.push(...res.rules);
              totalSkipped += res.skipped;
            } catch {
              totalSkipped++;
            }
          }
          if (combined.length === 0) {
            onNotify(`压缩包内无有效净化规则（跳过 ${totalSkipped} 条）`, 'error');
            return;
          }
          const merged = importReplaceRulesBulk(combined);
          setImportOpen(false);
          onNotify(
            `已从 ZIP 导入净化规则：新增 ${merged.added} 条、更新 ${merged.updated} 条${totalSkipped > 0 ? `（跳过 ${totalSkipped} 条）` : ''}`,
            'success'
          );
          return;
        }
        const text = await file.text();
        processImportRaw(text);
      } catch (err) {
        onNotify(`读取文件失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setImporting(false);
      }
    };

    return (
      <div className="mt-4 space-y-3.5">
        {/* 极简顶部控制条：全局开关 + 快捷工具展开按钮 + 新增 / 更多 */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-paper-line/90 bg-paper-card px-3.5 py-2.5 shadow-card">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              role="switch"
              aria-checked={purifyEnabled}
              onClick={() => {
                onTogglePurifyEnabled(!purifyEnabled);
                onNotify(!purifyEnabled ? '已开启全局内容净化' : '已暂停全局内容净化（显示原文）', 'info');
              }}
              className="inline-flex items-center gap-2 text-xs font-semibold text-brand"
            >
              <span
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  purifyEnabled ? 'bg-jade' : 'bg-paper-deep'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm transition-transform ${
                    purifyEnabled ? 'translate-x-[18px]' : 'translate-x-1'
                  }`}
                />
              </span>
              <span>{purifyEnabled ? '全局净化开启' : '已暂停'}</span>
            </button>
            <span className="text-[11px] text-ink-400">
              {enabledCount}/{rules.length} 启用
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-expanded={quickOpen}
              onClick={() => setQuickOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                quickOpen
                  ? 'border-seal/40 bg-seal-soft text-seal'
                  : 'border-paper-line bg-paper/70 text-ink-600 hover:border-brand/40 hover:text-brand'
              }`}
            >
              <Replace className="h-3.5 w-3.5" aria-hidden="true" />
              <span>一键替换</span>
            </button>
            <button
              type="button"
              aria-expanded={testOpen}
              onClick={() => setTestOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                testOpen
                  ? 'border-brand/40 bg-brand-soft text-brand'
                  : 'border-paper-line bg-paper/70 text-ink-600 hover:border-brand/40 hover:text-brand'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>测试台</span>
            </button>
            <button
              type="button"
              onClick={openNew}
              className="inline-flex items-center gap-1 rounded-xl bg-brand px-3 py-1.5 text-xs font-medium text-paper shadow-sm transition hover:bg-brand-hover"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>新增</span>
            </button>

            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                aria-label="更多净化规则操作"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((v) => !v)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-paper-line bg-paper-card text-ink-600 transition hover:border-brand/40 hover:text-brand"
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </button>
              {moreMenuOpen && (
                <div
                  role="menu"
                  className="animate-fade-in absolute right-0 top-10 z-50 w-40 overflow-hidden rounded-xl border border-paper-line bg-[#fffefa] py-1 shadow-float"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setImportOpen(true);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand"
                  >
                    <FileUp className="h-3.5 w-3.5 text-ink-400" aria-hidden="true" />
                    <span>导入净化规则</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleExportJson();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-ink-700 hover:bg-paper-soft hover:text-brand"
                  >
                    <Download className="h-3.5 w-3.5 text-ink-400" aria-hidden="true" />
                    <span>导出 JSON</span>
                  </button>
                  <div className="my-1 h-px bg-paper-line/80" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleBatchToggle(true);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-jade hover:bg-jade-soft/50"
                  >
                    <span>全部启用当前筛选</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleBatchToggle(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-ink-600 hover:bg-paper-soft"
                  >
                    <span>全部禁用当前筛选</span>
                  </button>
                  <div className="my-1 h-px bg-paper-line/80" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleReset();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-seal hover:bg-seal-soft"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>恢复默认规则</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 按需展开：自定义一键替换 */}
        {quickOpen && (
        <section className="animate-fade-in rounded-2xl border border-paper-line bg-paper-card p-4 shadow-card">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-brand">
              <Replace className="h-4 w-4 text-seal" />
              <span className="font-serif">自定义一键替换</span>
            </div>
            <div className="inline-flex overflow-hidden rounded-lg border border-paper-line bg-paper-soft/70 p-0.5 text-[11px]">
              {(
                [
                  { id: 'text', label: '普通替换' },
                  { id: 'swap', label: '双向互换' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setQuickMode(opt.id)}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    quickMode === opt.id
                      ? 'bg-brand text-paper shadow-sm'
                      : 'text-ink-600 hover:text-brand'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_140px_auto]">
            <input
              type="text"
              value={quickFind}
              onChange={(e) => setQuickFind(e.target.value)}
              placeholder={quickMode === 'swap' ? '词 A（如：大）' : '原文字/词（必填）'}
              className="w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 text-xs text-ink-900 outline-none focus:border-brand"
            />
            <input
              type="text"
              value={quickRep}
              onChange={(e) => setQuickRep(e.target.value)}
              placeholder={quickMode === 'swap' ? '词 B（如：小）' : '替换为（留空即删除）'}
              className="w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 text-xs text-ink-900 outline-none focus:border-brand"
            />
            <input
              type="text"
              value={quickScope}
              onChange={(e) => setQuickScope(e.target.value)}
              placeholder="书名范围(可留空)"
              className="w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 text-xs text-ink-900 outline-none focus:border-brand"
            />
            <button
              type="button"
              onClick={() => {
                const res = applyQuickReplaceRule({
                  find: quickFind,
                  replaceWith: quickRep,
                  mode: quickMode,
                  scopeBookOnly: Boolean(quickScope.trim()),
                  scopeTitle: false,
                  bookTitle: quickScope.trim(),
                });
                if (res.error) {
                  onNotify(res.error, 'error');
                  return;
                }
                if (!purifyEnabled) onTogglePurifyEnabled(true);
                setQuickFind('');
                setQuickRep('');
                onNotify(
                  res.updated > 0 ? '已更新同名自定义替换规则' : '已添加自定义替换规则并即时生效',
                  'success'
                );
              }}
              className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl bg-seal px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-seal-hover"
            >
              <Replace className="h-3.5 w-3.5" />
              <span>一键替换</span>
            </button>
          </div>
          <p className="mt-2 text-[11px] text-ink-400">
            无需填写正则即可添加自定义词组替换；留空目标词即删除原词。
          </p>
        </section>
        )}

        {/* 按需展开：实时净化测试台 */}
        {testOpen && (
        <section className="animate-fade-in overflow-hidden rounded-2xl border border-paper-line bg-paper-card shadow-card">
          <div className="flex items-center justify-between border-b border-paper-line/75 px-4 py-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-seal" />
              <h2 className="font-serif text-sm font-bold text-brand">实时净化测试台</h2>
              <span className="rounded-full bg-seal-soft px-2 py-0.5 font-mono text-[11px] font-medium text-seal">
                净化 {testResult.removedChars} 字 · 命中 {testResult.hits.length} 条
              </span>
            </div>
            <button
              type="button"
              onClick={() => setTestOpen(false)}
              className="rounded-lg p-1 text-ink-400 hover:bg-paper-soft hover:text-brand"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
          </div>

          <div className="p-4">
              <div className="mb-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ink-500">测试章节标题（可选）</label>
                  <input
                    type="text"
                    value={testTitle}
                    onChange={(e) => setTestTitle(e.target.value)}
                    placeholder="如：第30章 业务培训二（第1页）"
                    className="w-full rounded-xl border border-paper-line bg-paper px-3 py-1.5 text-xs text-ink-900 outline-none focus:border-brand/60"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ink-500">模拟书名或来源网址（用于测试作用域）</label>
                  <input
                    type="text"
                    value={testScope}
                    onChange={(e) => setTestScope(e.target.value)}
                    placeholder="留空测试全局规则，如：https://www.sdbwx.net/wx_360/"
                    className="w-full rounded-xl border border-paper-line bg-paper px-3 py-1.5 text-xs text-ink-900 outline-none focus:border-brand/60"
                  />
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-ink-600">原始污染文本</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setTestTitle(PURIFY_SAMPLE_TITLE);
                          setTestText(PURIFY_SAMPLE_TEXT);
                        }}
                        className="text-[11px] text-seal hover:underline"
                      >
                        填入样文
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTestTitle('');
                          setTestText('');
                        }}
                        className="inline-flex items-center gap-0.5 text-[11px] text-ink-400 hover:text-brand"
                      >
                        <Eraser className="h-3 w-3" />
                        <span>清空</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={6}
                    value={testText}
                    onChange={(e) => setTestText(e.target.value)}
                    placeholder="粘贴需要测试的小说片段..."
                    className="w-full rounded-xl border border-paper-line bg-paper p-3 font-mono text-xs leading-relaxed text-ink-800 outline-none focus:border-brand/60"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-jade">净化后效果</span>
                    <span className="font-mono text-[11px] text-ink-400">所见即所得</span>
                  </div>
                  <div className="min-h-[140px] rounded-xl border border-jade/30 bg-[#f5faf7] p-3 text-xs leading-relaxed text-ink-900">
                    {testTitle && (
                      <div className="mb-2 border-b border-jade/20 pb-1.5 font-serif text-sm font-bold text-brand">
                        {testResult.title || testTitle}
                      </div>
                    )}
                    {testResult.body ? (
                      <div className="whitespace-pre-wrap">{testResult.body}</div>
                    ) : (
                      <div className="py-8 text-center text-ink-400">暂无剩余正文内容</div>
                    )}
                  </div>
                </div>
              </div>

              {testResult.hits.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-ink-500">命中规则：</span>
                  {testResult.hits.map((h) => (
                    <span
                      key={h.id}
                      className="rounded-full border border-seal/20 bg-seal-soft/70 px-2.5 py-0.5 text-seal"
                    >
                      {h.name} ×{h.hits}
                    </span>
                  ))}
                </div>
              )}
          </div>
        </section>
        )}

        {/* 单行搜索与水平可滚分组胶囊 */}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 text-xs">
            {groups.map((grp) => {
              const active = activeGroup === grp;
              const cnt = grp === '全部' ? rules.length : rules.filter((r) => r.group === grp).length;
              return (
                <button
                  key={grp}
                  type="button"
                  onClick={() => setActiveGroup(grp)}
                  className={`shrink-0 rounded-full border px-3 py-1 font-medium transition ${
                    active
                      ? 'border-brand bg-brand text-paper shadow-sm'
                      : 'border-paper-line bg-paper-card text-ink-600 hover:border-brand/40 hover:text-brand'
                  }`}
                >
                  {grp}
                  <span className="ml-1 font-mono text-[10px] opacity-75">{cnt}</span>
                </button>
              );
            })}
          </div>

          <div className="relative shrink-0 sm:w-56">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选名称或规则..."
              className="w-full rounded-xl border border-paper-line/90 bg-paper-card py-1.5 pl-8 pr-3 text-xs text-ink-900 outline-none focus:border-brand/50"
            />
          </div>
        </div>

        {/* 净化规则列表（清爽排印 + 拨动开关，告别五彩徽章轰炸） */}
        {filteredRules.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-paper-deep bg-paper-card/60 py-12 text-center text-sm text-ink-500">
            当前筛选条件下暂无净化规则
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {filteredRules.map((rule) => {
              const modeLabel = rule.isSwap ? '互换' : rule.isRegex ? '正则' : '文本';
              const targetLabel =
                rule.scopeTitle && rule.scopeContent
                  ? '标题/正文'
                  : rule.scopeTitle
                    ? '仅标题'
                    : '正文';
              return (
                <div
                  key={rule.id}
                  className={`min-w-0 overflow-hidden rounded-2xl border p-3.5 shadow-card transition ${
                    rule.isEnabled
                      ? 'border-paper-line/90 bg-paper-card'
                      : 'border-paper-line/60 bg-paper-soft/35 opacity-70'
                  }`}
                >
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate font-serif text-sm font-bold text-brand">
                        {rule.name}
                      </h3>
                      <div className="mt-0.5 truncate text-[11px] text-ink-400">
                        <span>{rule.group}</span>
                        {' · '}
                        <span className={rule.isSwap ? 'text-amber-700' : rule.isRegex ? 'text-seal' : 'text-brand'}>
                          {modeLabel}
                        </span>
                        {' · '}
                        <span>{targetLabel}</span>
                        {rule.scope ? ` · 限：${rule.scope}` : ''}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rule.isEnabled}
                        aria-label={`${rule.isEnabled ? '禁用' : '启用'}规则 ${rule.name}`}
                        onClick={() => toggleReplaceRule(rule.id, !rule.isEnabled)}
                        className={`relative mr-1 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                          rule.isEnabled ? 'bg-jade' : 'bg-paper-deep'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm transition-transform ${
                            rule.isEnabled ? 'translate-x-[18px]' : 'translate-x-1'
                          }`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(rule)}
                        title="编辑规则"
                        className="rounded-lg p-1.5 text-ink-400 transition hover:bg-paper-soft hover:text-brand"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteRule(rule)}
                        title="删除规则"
                        aria-label={`删除净化规则「${rule.name}」`}
                        className="rounded-lg p-1.5 text-ink-400 transition hover:bg-seal-soft hover:text-seal"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2 min-w-0 overflow-hidden rounded-xl border border-paper-line/70 bg-paper/65 px-2.5 py-1.5 font-mono text-[11px] text-ink-600">
                    {rule.isSwap ? (
                      <div className="truncate" title={rule.pattern}>
                        <span className="text-ink-400">互换 </span>
                        {rule.pattern.replace(/[\r\n]+/g, ' · ')}
                      </div>
                    ) : (
                      <div className="truncate" title={`${rule.pattern} → ${rule.replacement || '删除'}`}>
                        <span className="text-ink-400">{rule.pattern}</span>
                        <span className="mx-1.5 text-seal/70">→</span>
                        {rule.replacement ? rule.replacement : <span className="italic text-ink-400">删除</span>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* 新增 / 编辑净化规则弹窗（Portal 挂载到 body） */}
        {editorOpen &&
          createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center overscroll-contain bg-black/35 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
              onClick={(e) => {
                if (e.target === e.currentTarget) setEditorOpen(false);
              }}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={isCreating ? '新增净化规则' : '编辑净化规则'}
                className="animate-slide-up safe-bottom max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-paper-line bg-[#fffefa] p-5 shadow-float scrollbar-thin sm:rounded-2xl"
              >
              <div className="mb-4 flex items-center justify-between">
                <h3 className="font-serif text-lg font-bold text-brand">
                  {isCreating ? '新增净化规则' : '编辑净化规则'}
                </h3>
                <button
                  type="button"
                  aria-label="关闭弹窗"
                  onClick={() => setEditorOpen(false)}
                  className="rounded-lg p-1 text-ink-400 hover:bg-paper-soft hover:text-brand"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-ink-600">规则名称 *</label>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder="如：去除站点广告"
                      className="w-full rounded-xl border border-paper-line bg-paper px-3 py-2 outline-none focus:border-brand"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-ink-600">分组</label>
                    <input
                      type="text"
                      value={draft.group}
                      onChange={(e) => setDraft({ ...draft, group: e.target.value })}
                      placeholder="如：广告与水印 / 自定义"
                      className="w-full rounded-xl border border-paper-line bg-paper px-3 py-2 outline-none focus:border-brand"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block font-medium text-ink-600">匹配模式</label>
                  <div className="grid grid-cols-3 gap-1 rounded-xl border border-paper-line bg-paper p-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, isRegex: true, isSwap: false })}
                      className={`rounded-lg py-1.5 font-medium transition ${
                        !draft.isSwap && draft.isRegex ? 'bg-seal text-white shadow-sm' : 'text-ink-600'
                      }`}
                    >
                      正则表达式
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, isRegex: false, isSwap: false })}
                      className={`rounded-lg py-1.5 font-medium transition ${
                        !draft.isSwap && !draft.isRegex ? 'bg-brand text-paper shadow-sm' : 'text-ink-600'
                      }`}
                    >
                      普通文本
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, isSwap: true, isRegex: false, replacement: '' })}
                      className={`rounded-lg py-1.5 font-medium transition ${
                        draft.isSwap ? 'bg-amber-600 text-white shadow-sm' : 'text-ink-600'
                      }`}
                    >
                      双向互换 (A=B)
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-ink-600">
                    {draft.isSwap ? '互换词对 (pattern，每行一对 A=B) *' : '匹配内容 (pattern) *'}
                  </label>
                  <textarea
                    rows={draft.isSwap ? 4 : 3}
                    value={draft.pattern}
                    onChange={(e) => setDraft({ ...draft, pattern: e.target.value })}
                    placeholder={
                      draft.isSwap
                        ? '每行一对互换词，如：\n大=小\n好=坏\n单次扫描同时互换，不会互相覆盖'
                        : draft.isRegex
                          ? '输入正则表达式（兼容 Legado (?m)/(?i)/\\h 语法）'
                          : '输入需要查找替换的精确文字'
                    }
                    className={`w-full rounded-xl border bg-paper p-3 font-mono text-xs outline-none ${
                      patternError ? 'border-seal focus:border-seal' : 'border-paper-line focus:border-brand'
                    }`}
                  />
                  {patternError && <p className="mt-1 text-[11px] text-seal">语法错误：{patternError}</p>}
                </div>

                {!draft.isSwap && (
                  <div>
                    <label className="mb-1 block font-medium text-ink-600">替换为 (replacement，留空则直接删除)</label>
                    <input
                      type="text"
                      value={draft.replacement}
                      onChange={(e) => setDraft({ ...draft, replacement: e.target.value })}
                      placeholder="留空表示删除；正则模式支持 $1、$2 捕获组"
                      className="w-full rounded-xl border border-paper-line bg-paper px-3 py-2 font-mono outline-none focus:border-brand"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-paper-line bg-paper/70 px-3.5 py-2.5">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={draft.scopeContent}
                      onChange={(e) => setDraft({ ...draft, scopeContent: e.target.checked })}
                      className="h-3.5 w-3.5 accent-[#c24531]"
                    />
                    <span>作用于正文</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={draft.scopeTitle}
                      onChange={(e) => setDraft({ ...draft, scopeTitle: e.target.checked })}
                      className="h-3.5 w-3.5 accent-[#c24531]"
                    />
                    <span>作用于标题</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={draft.isEnabled}
                      onChange={(e) => setDraft({ ...draft, isEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-[#c24531]"
                    />
                    <span>立即启用</span>
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-ink-600">作用范围 (scope，留空全局生效)</label>
                    <input
                      type="text"
                      value={draft.scope}
                      onChange={(e) => setDraft({ ...draft, scope: e.target.value })}
                      placeholder="书名或域名，逗号隔开"
                      className="w-full rounded-xl border border-paper-line bg-paper px-3 py-2 outline-none focus:border-brand"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-ink-600">排除范围 (excludeScope，可选)</label>
                    <input
                      type="text"
                      value={draft.excludeScope || ''}
                      onChange={(e) => setDraft({ ...draft, excludeScope: e.target.value })}
                      placeholder="忽略匹配的书名或域名"
                      className="w-full rounded-xl border border-paper-line bg-paper px-3 py-2 outline-none focus:border-brand"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="rounded-xl border border-paper-deep px-4 py-2 text-xs font-medium text-ink-600 hover:bg-paper-soft"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSaveDraft}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-medium text-paper shadow-sm hover:bg-brand-hover"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>保存规则</span>
                </button>
              </div>
            </div>
          </div>,
            document.body
          )}

        {/* 导入 Legado 净化规则弹窗（Portal 挂载到 body） */}
        {importOpen &&
          createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center overscroll-contain bg-black/35 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
              onClick={(e) => {
                if (e.target === e.currentTarget) setImportOpen(false);
              }}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="导入净化规则"
                className="animate-slide-up safe-bottom max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-paper-line bg-[#fffefa] p-5 shadow-float scrollbar-thin sm:rounded-2xl"
              >
              <div className="mb-4 flex items-center justify-between">
                <h3 className="font-serif text-lg font-bold text-brand">导入净化规则</h3>
                <button
                  type="button"
                  aria-label="关闭弹窗"
                  onClick={() => setImportOpen(false)}
                  className="rounded-lg p-1 text-ink-400 hover:bg-paper-soft hover:text-brand"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <div className="mb-3 grid grid-cols-3 gap-1 rounded-xl border border-paper-line bg-paper p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setImportTab('paste')}
                  className={`rounded-lg py-1.5 font-medium transition ${
                    importTab === 'paste' ? 'bg-paper-card text-brand shadow-sm' : 'text-ink-500'
                  }`}
                >
                  粘贴 JSON
                </button>
                <button
                  type="button"
                  onClick={() => setImportTab('file')}
                  className={`rounded-lg py-1.5 font-medium transition ${
                    importTab === 'file' ? 'bg-paper-card text-brand shadow-sm' : 'text-ink-500'
                  }`}
                >
                  选择文件
                </button>
                <button
                  type="button"
                  onClick={() => setImportTab('url')}
                  className={`rounded-lg py-1.5 font-medium transition ${
                    importTab === 'url' ? 'bg-paper-card text-brand shadow-sm' : 'text-ink-500'
                  }`}
                >
                  网络直链导入
                </button>
              </div>

              {importTab === 'paste' ? (
                <div>
                  <p className="mb-2 text-[11px] leading-relaxed text-ink-500">
                    兼容《阅读（Legado）》标准 <code>replaceRule.json</code> 格式（支持单条对象或数组）。
                  </p>
                  <textarea
                    rows={8}
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder='[{"name":"去除广告","group":"广告","pattern":"示例广告","replacement":"","isRegex":true,"isEnabled":true}]'
                    className="w-full rounded-xl border border-paper-line bg-paper p-3 font-mono text-xs outline-none focus:border-brand"
                  />
                  <div className="mt-4 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setImportOpen(false)}
                      className="rounded-xl border border-paper-deep px-4 py-2 text-xs text-ink-600"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => processImportRaw(importText)}
                      className="rounded-xl bg-seal px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-seal-hover"
                    >
                      确认导入
                    </button>
                  </div>
                </div>
              ) : importTab === 'file' ? (
                <div className="rounded-2xl border border-dashed border-paper-deep bg-paper/60 px-4 py-10 text-center">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.zip,application/json,application/zip"
                    className="hidden"
                    onChange={handleImportFile}
                  />
                  <p className="text-xs text-ink-500">支持导入 Legado 导出的净化规则 `.json` 或包含规则的 `.zip` 压缩包</p>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-seal px-5 py-2.5 text-xs font-medium text-white shadow-sm hover:bg-seal-hover disabled:opacity-60"
                  >
                    <FileUp className="h-4 w-4" />
                    <span>{importing ? '解析中...' : '选择规则文件'}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-[11px] leading-relaxed text-ink-500">
                    支持拉取《阅读（Legado）》开源净化规则直链；导入时自动过滤不适词表与动态脚本，仅保留安全纯净的去广告与排版规则。
                  </p>
                  <input
                    type="url"
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                    placeholder="https://cdn.jsdelivr.net/gh/.../ReplaceRule.json"
                    className="w-full rounded-xl border border-paper-line bg-paper px-3 py-2 font-mono text-xs outline-none focus:border-brand"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {PRESET_PURIFY_URLS.map((preset) => (
                      <button
                        key={preset.url}
                        type="button"
                        onClick={() => setImportUrl(preset.url)}
                        className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-soft/75 px-2.5 py-1 text-[11px] text-ink-700 transition hover:border-seal/40 hover:text-seal"
                      >
                        <Download className="h-3 w-3" />
                        <span>{preset.label}</span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-2 flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setImportOpen(false)}
                      className="rounded-xl border border-paper-deep px-4 py-2 text-xs text-ink-600"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={importing}
                      onClick={handleImportFromUrl}
                      className="rounded-xl bg-seal px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-seal-hover disabled:opacity-60"
                    >
                      {importing ? '拉取中...' : '拉取并导入'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>,
            document.body
          )}
      {confirmResetOpen && (
        <ConfirmDialog
          title="恢复默认净化规则"
          message="确定恢复为默认内置精选净化规则库吗？所有自定义替换规则将被清空。"
          confirmLabel="确认恢复"
          onCancel={() => setConfirmResetOpen(false)}
          onConfirm={executeReset}
        />
      )}
      {confirmDeleteRule && (
        <ConfirmDialog
          title="删除净化规则"
          message={`确定删除净化规则「${confirmDeleteRule.name}」吗？删除后将不再对正文应用该替换。`}
          confirmLabel="确认删除"
          onCancel={() => setConfirmDeleteRule(null)}
          onConfirm={() => {
            const target = confirmDeleteRule;
            setConfirmDeleteRule(null);
            deleteReplaceRule(target.id);
            onNotify(`已删除净化规则「${target.name}」`, 'info');
          }}
        />
      )}
      </div>
    );
  }
);
