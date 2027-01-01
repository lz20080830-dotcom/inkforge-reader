import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import JSZip from 'jszip';
import {
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FileUp,
  Globe,
  Loader2,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_RULES,
  deleteCustomRule,
  getAllRules,
  getRuleCount,
  importRulesBulk,
  isCustomRule,
  resetAllCustomRules,
  subscribeRulesChange,
  upsertCustomRule,
} from '../lib/rules';
import { parseImportedRules } from '../lib/legado';
import { fetchHtml } from '../lib/fetcher';
import { loadReplaceRules, subscribeReplaceRulesChange } from '../lib/purify';
import { PurifyRulesPanel, type PurifyRulesPanelHandle } from './PurifyRulesPanel';
import { ConfirmDialog } from './ConfirmDialog';
import type { EncodingOption, SiteRule, SourceKind } from '../types';

export interface RulesViewHandle {
  handleBack: () => boolean;
}

interface RulesViewProps {
  initialSubTab?: 'sources' | 'purify';
  purifyEnabled?: boolean;
  onTogglePurifyEnabled?: (enabled: boolean) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const PAGE_SIZE = 30;
const PRESET_SOURCE_URLS = [
  { label: 'Yiove 精选 (700+)', url: 'https://cdn.jsdelivr.net/gh/liufuyou/read@main/sources/yiove-novel.json' },
  { label: 'YCK 精选 (260+)', url: 'https://cdn.jsdelivr.net/gh/liufuyou/read@main/sources/yck-novel.json' },
  { label: 'XIU2 经典', url: 'https://cdn.jsdelivr.net/gh/XIU2/Yuedu@master/shuyuan' },
];

function createBlankRule(): SiteRule {
  return {
    id: `custom-${Date.now().toString(36)}`,
    name: '',
    enabled: true,
    priority: 85,
    hostPatterns: [],
    encoding: 'auto',
    catalog: { ...DEFAULT_RULES[0].catalog },
    chapter: { ...DEFAULT_RULES[0].chapter },
  };
}

function splitLines(raw: string): string[] {
  return raw
    .split(/[\n,;，；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export const RulesView = forwardRef<RulesViewHandle, RulesViewProps>(function RulesView(
  { initialSubTab = 'sources', purifyEnabled = true, onTogglePurifyEnabled, onNotify },
  ref
) {
  const [subTab, setSubTab] = useState<'sources' | 'purify'>(initialSubTab);
  const [purifyVersion, setPurifyVersion] = useState(0);
  const purifyPanelRef = useRef<PurifyRulesPanelHandle>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => subscribeReplaceRulesChange(() => setPurifyVersion((v) => v + 1)), []);
  const purifyCount = useMemo(() => loadReplaceRules().length, [purifyVersion]);

  const [rulesVersion, setRulesVersion] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterScope, setFilterScope] = useState<'all' | 'core' | 'comic' | 'custom'>('all');
  const [page, setPage] = useState(1);

  // 编辑弹窗状态（支持快速可视化表单 + JSON 源码模式）
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<'form' | 'json'>('form');
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [editingRule, setEditingRule] = useState<SiteRule>(() => createBlankRule());
  const [editorJson, setEditorJson] = useState('');

  // 表单辅助字段
  const [formName, setFormName] = useState('');
  const [formKind, setFormKind] = useState<SourceKind>('novel');
  const [formDomains, setFormDomains] = useState('');
  const [formEncoding, setFormEncoding] = useState<EncodingOption>('auto');
  const [formPriority, setFormPriority] = useState(85);
  const [formCatalogLinks, setFormCatalogLinks] = useState('');
  const [formContentSels, setFormContentSels] = useState('');
  const [formImageSels, setFormImageSels] = useState('');
  const [formNoise, setFormNoise] = useState('');

  // 批量导入书源弹窗状态
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<'paste' | 'file' | 'url'>('paste');
  const [importText, setImportText] = useState('');
  const [importUrl, setImportUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => subscribeRulesChange(() => setRulesVersion((v) => v + 1)), []);

  useEffect(() => {
    const close = () => setMoreMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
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
      if (confirmResetOpen) {
        setConfirmResetOpen(false);
        return true;
      }
      if (moreMenuOpen) {
        setMoreMenuOpen(false);
        return true;
      }
      if (subTab === 'purify' && purifyPanelRef.current?.handleBack()) {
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

  const stats = useMemo(() => getRuleCount(), [rulesVersion]);
  const allRules = useMemo(() => getAllRules(), [rulesVersion]);
  const coreIds = useMemo(() => new Set(DEFAULT_RULES.map((r) => r.id)), []);

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRules.filter((r) => {
      if (filterScope === 'core' && !coreIds.has(r.id)) return false;
      if (filterScope === 'comic' && r.kind !== 'comic') return false;
      if (filterScope === 'custom' && !isCustomRule(r.id)) return false;
      if (!q) return true;
      if (r.name.toLowerCase().includes(q)) return true;
      if (r.id.toLowerCase().includes(q)) return true;
      return r.hostPatterns.some((h) => h.toLowerCase().includes(q));
    });
  }, [allRules, coreIds, filterScope, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRules.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => filteredRules.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredRules, safePage]
  );

  useEffect(() => {
    setPage(1);
  }, [searchQuery, filterScope]);

  const populateEditor = (rule: SiteRule, isNew: boolean, preferMode: 'form' | 'json') => {
    setEditingRule(rule);
    setIsCreatingNew(isNew);
    setFormName(rule.name);
    setFormKind(rule.kind === 'comic' ? 'comic' : 'novel');
    setFormDomains(rule.hostPatterns.map((p) => p.replace(/\\\./g, '.')).join(', '));
    setFormEncoding(rule.encoding || 'auto');
    setFormPriority(rule.priority ?? 85);
    setFormCatalogLinks(rule.catalog.chapterLinkSelectors.join('\n'));
    setFormContentSels(rule.chapter.contentSelectors.join('\n'));
    setFormImageSels((rule.chapter.imageSelectors || []).join('\n'));
    setFormNoise(rule.chapter.noiseLinePatterns.join('\n'));
    setEditorJson(JSON.stringify(rule, null, 2));
    setEditorMode(preferMode);
    setEditorOpen(true);
  };

  const handleOpenNewRule = () => {
    const blank = createBlankRule();
    populateEditor(blank, true, 'form');
  };

  const handleOpenEditRule = (rule: SiteRule) => {
    populateEditor(rule, false, 'form');
  };

  const syncFormToRule = (): SiteRule => {
    const domains = splitLines(formDomains).map((d) => {
      const clean = d.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      // 纯域名自动转义点号；若已含正则语法则保留原样
      return /^[a-zA-Z0-9.-]+$/.test(clean) ? clean.replace(/\./g, '\\.') : d;
    });
    const chapterLinks = splitLines(formCatalogLinks);
    const contentSels = splitLines(formContentSels);
    const noiseLines = formNoise
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    const imageSels = splitLines(formImageSels);

    return {
      ...editingRule,
      name: formName.trim(),
      kind: formKind,
      encoding: formEncoding,
      priority: Math.max(1, Math.min(999, Number(formPriority) || 85)),
      hostPatterns: domains,
      catalog: {
        ...editingRule.catalog,
        chapterLinkSelectors: chapterLinks.length > 0 ? chapterLinks : editingRule.catalog.chapterLinkSelectors,
      },
      chapter: {
        ...editingRule.chapter,
        contentSelectors: contentSels.length > 0 ? contentSels : editingRule.chapter.contentSelectors,
        ...(formKind === 'comic'
          ? { imageSelectors: imageSels.length > 0 ? imageSels : editingRule.chapter.imageSelectors }
          : {}),
        noiseLinePatterns: noiseLines.length > 0 ? noiseLines : editingRule.chapter.noiseLinePatterns,
      },
    };
  };

  const handleSwitchMode = (nextMode: 'form' | 'json') => {
    if (nextMode === editorMode) return;
    if (nextMode === 'json') {
      const synced = syncFormToRule();
      setEditingRule(synced);
      setEditorJson(JSON.stringify(synced, null, 2));
      setEditorMode('json');
    } else {
      try {
        const parsed = JSON.parse(editorJson) as SiteRule;
        if (!parsed.catalog || !parsed.chapter) {
          throw new Error('缺少 catalog 或 chapter 字段');
        }
        populateEditor(parsed, isCreatingNew, 'form');
      } catch (err) {
        onNotify(`JSON 解析失败，无法切回表单: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    }
  };

  const handleSaveEditor = async () => {
    try {
      let target: SiteRule;
      if (editorMode === 'form') {
        if (!formName.trim()) {
          throw new Error('请填写规则名称');
        }
        if (!formDomains.trim()) {
          throw new Error('请至少填写一个匹配域名（如 example.com）');
        }
        target = syncFormToRule();
      } else {
        target = JSON.parse(editorJson) as SiteRule;
        if (!target.id || !target.name || !target.catalog || !target.chapter) {
          throw new Error('规则缺少必填字段 id / name / catalog / chapter');
        }
      }
      await upsertCustomRule(target);
      setEditorOpen(false);
      onNotify(`已${isCreatingNew ? '新增' : '保存'}书源规则「${target.name}」`, 'success');
    } catch (err) {
      onNotify(`保存失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleCopyJson = async () => {
    try {
      const text = editorMode === 'json' ? editorJson : JSON.stringify(syncFormToRule(), null, 2);
      await navigator.clipboard.writeText(text);
      onNotify('已复制规则 JSON 到剪贴板', 'success');
    } catch {
      onNotify('当前环境不支持自动复制，请切换 JSON 模式全选复制', 'error');
    }
  };

  const handleDeleteRule = async (rule: SiteRule) => {
    await deleteCustomRule(rule.id);
    onNotify(coreIds.has(rule.id) ? `已恢复默认规则「${rule.name}」` : `已删除自定义规则「${rule.name}」`, 'info');
  };

  const handleResetAll = () => {
    setConfirmResetOpen(true);
  };

  const executeResetAll = async () => {
    setConfirmResetOpen(false);
    await resetAllCustomRules();
    onNotify('已清空自定义书源并恢复内置规则库', 'success');
  };

  const processImportJsonText = async (rawText: string) => {
    const cleaned = rawText.trim();
    if (!cleaned) {
      onNotify('请输入或选择书源 JSON 内容', 'error');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch (err) {
      onNotify(`JSON 格式错误: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
    const res = parseImportedRules(parsed);
    if (res.rules.length === 0) {
      onNotify(
        `未导入任何有效书源（已跳过 ${res.skipped} 条非小说或纯动态脚本源）`,
        'error'
      );
      return;
    }
    await importRulesBulk(res.rules);
    setImportOpen(false);
    setImportText('');
    setImportUrl('');
    const fmtLabel =
      res.format === 'legado' ? '阅读 Legado' : res.format === 'mixed' ? '混合' : '墨铸原生';
    onNotify(
      `成功导入 ${res.rules.length} 条${fmtLabel}书源${res.skipped > 0 ? `（已跳过 ${res.skipped} 条动态脚本/无效源）` : ''}`,
      'success'
    );
  };

  const handleImportSubmit = async () => {
    setImporting(true);
    try {
      if (importTab === 'paste') {
        await processImportJsonText(importText);
      } else if (importTab === 'url') {
        const u = importUrl.trim();
        if (!u) {
          onNotify('请填写书源 JSON 网络地址', 'error');
          return;
        }
        const resp = await fetchHtml(u, { encoding: 'utf-8', retries: 1 });
        await processImportJsonText(resp.html);
      }
    } catch (err) {
      onNotify(`导入失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      if (file.name.toLowerCase().endsWith('.zip')) {
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const entries = Object.values(zip.files).filter((entry) => {
          if (entry.dir) return false;
          const lower = entry.name.toLowerCase();
          if (lower.includes('__macosx')) return false;
          if (!lower.endsWith('.json')) return false;
          return true;
        });
        if (entries.length === 0) {
          onNotify('压缩包内未找到可用的 JSON 书源文件', 'error');
          return;
        }
        const seenIds = new Set<string>();
        const mergedRules: SiteRule[] = [];
        let totalSkipped = 0;
        let parsedFiles = 0;
        for (const entry of entries) {
          try {
            const raw = await entry.async('string');
            const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
            const res = parseImportedRules(parsed);
            totalSkipped += res.skipped;
            for (const r of res.rules) {
              if (!seenIds.has(r.id)) {
                seenIds.add(r.id);
                mergedRules.push(r);
              }
            }
            parsedFiles++;
          } catch {
            totalSkipped++;
          }
        }
        if (mergedRules.length === 0) {
          onNotify(`压缩包内未导入任何有效书源（已跳过 ${totalSkipped} 条无效或动态脚本源）`, 'error');
          return;
        }
        await importRulesBulk(mergedRules);
        setImportOpen(false);
        setImportText('');
        setImportUrl('');
        onNotify(
          `已从 ZIP（${parsedFiles} 个文件）导入 ${mergedRules.length} 条书源${totalSkipped > 0 ? `（跳过 ${totalSkipped} 条动态脚本/非小说/无效源）` : ''}`,
          'success'
        );
        return;
      }
      const text = await file.text();
      await processImportJsonText(text);
    } catch (err) {
      onNotify(`读取文件失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-9 md:py-7">
      {/* 极简页头：标题 + 书源/净化双标签切换 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-xl font-bold tracking-wide text-brand md:text-[26px]">
            规则管理
          </h1>
          <p className="mt-0.5 text-xs text-ink-400">
            {subTab === 'sources' ? (
              <>
                {stats.total} 条书源（核心 {stats.core} · 漫画 {stats.comic} · 自定义 {stats.custom}）
              </>
            ) : (
              <>
                {purifyCount} 条替换净化规则 · 兼容 Legado 格式
              </>
            )}
          </p>
        </div>

        <div className="inline-flex shrink-0 rounded-xl border border-paper-line/85 bg-paper-soft/55 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSubTab('sources')}
            className={`rounded-lg px-3.5 py-1.5 font-medium transition ${
              subTab === 'sources'
                ? 'bg-paper-card text-brand shadow-sm ring-1 ring-paper-line/80'
                : 'text-ink-500 hover:text-brand'
            }`}
          >
            书源规则 ({stats.total})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('purify')}
            className={`rounded-lg px-3.5 py-1.5 font-medium transition ${
              subTab === 'purify'
                ? 'bg-paper-card text-seal shadow-sm ring-1 ring-paper-line/80'
                : 'text-ink-500 hover:text-seal'
            }`}
          >
            净化规则 ({purifyCount})
          </button>
        </div>
      </div>

      {subTab === 'purify' ? (
        <PurifyRulesPanel
          ref={purifyPanelRef}
          purifyEnabled={purifyEnabled}
          onTogglePurifyEnabled={(enabled) => onTogglePurifyEnabled?.(enabled)}
          onNotify={onNotify}
        />
      ) : (
        <>

      {/* 搜索、分组筛选与精简操作栏 */}
      <div className="mt-4 flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center lg:flex-1">
          <div className="relative sm:w-64">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索书源名称或域名..."
              className="w-full rounded-xl border border-paper-line/90 bg-paper-card py-2 pl-9 pr-3 text-xs text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-brand/50 focus:ring-2 focus:ring-brand/10 sm:text-sm"
            />
          </div>

          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5">
            <div className="inline-flex shrink-0 rounded-xl border border-paper-line/80 bg-paper-soft/55 p-0.5 text-xs">
              {(
                [
                  { id: 'all', label: `全部` },
                  { id: 'core', label: `核心` },
                  { id: 'comic', label: `漫画` },
                  { id: 'custom', label: `自定义` },
                ] as const
              ).map((item) => {
                const active = filterScope === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilterScope(item.id)}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      active
                        ? 'bg-paper-card text-brand shadow-sm ring-1 ring-paper-line/80'
                        : 'text-ink-500 hover:text-brand'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleOpenNewRule}
            className="inline-flex items-center gap-1.5 rounded-xl border border-paper-line bg-paper-card px-3 py-2 text-xs font-medium text-brand transition hover:border-brand/40 hover:bg-paper-soft"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>新增</span>
          </button>
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-xs font-medium text-paper shadow-sm transition hover:bg-brand-hover"
          >
            <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导入书源</span>
          </button>
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              aria-label="更多书源操作"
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
                className="animate-fade-in absolute right-0 top-10 z-50 w-36 overflow-hidden rounded-xl border border-paper-line bg-[#fffefa] py-1 shadow-float"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleResetAll();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-seal hover:bg-seal-soft"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>恢复默认书源</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 分页书源卡片网格 */}
      {pageItems.length === 0 ? (
        <div className="mt-5 rounded-2xl border border-dashed border-paper-deep bg-paper-card/60 py-14 text-center text-sm text-ink-500">
          未找到匹配的书源规则，可点击右上角「新增」或「导入书源」
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {pageItems.map((rule) => {
            const isCore = coreIds.has(rule.id);
            const isCustom = isCustomRule(rule.id);
            const sourceTag = isCore ? '核心' : isCustom ? '自定义' : '内置';
            return (
              <div
                key={rule.id}
                onClick={() => handleOpenEditRule(rule)}
                className="group relative min-w-0 cursor-pointer overflow-hidden rounded-2xl border border-paper-line/90 bg-paper-card p-3.5 shadow-card transition hover:border-brand/35 hover:shadow-soft"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <div className="truncate font-serif text-[14px] font-bold text-brand">
                        {rule.name}
                      </div>
                      {rule.kind === 'comic' && (
                        <span className="shrink-0 rounded bg-seal-soft px-1.5 py-0.5 text-[9px] font-semibold text-seal">
                          漫画
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-ink-400">
                      {rule.hostPatterns.slice(0, 2).join(', ').replace(/\\\./g, '.')}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-ink-400">
                    P{rule.priority}
                  </span>
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-paper-line/55 pt-2 text-[11px] text-ink-400">
                  <span className="truncate">
                    <span className={isCore ? 'font-medium text-jade' : isCustom ? 'font-medium text-seal' : ''}>
                      {sourceTag}
                    </span>
                    {' · '}
                    <span className="font-mono">{rule.encoding.toUpperCase()}</span>
                    {' · '}
                    {rule.chapter.contentSelectors.length} 选择器
                  </span>
                  {isCustom && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteRule(rule);
                      }}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-ink-400 transition hover:bg-seal-soft hover:text-seal"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>删除</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 分页条 */}
      {totalPages > 1 && (
        <div className="mt-5 flex items-center justify-center gap-3 text-xs text-ink-600">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-card px-3 py-1.5 transition hover:border-brand/40 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>上一页</span>
          </button>
          <span className="font-mono">
            第 {safePage} / {totalPages} 页 · 共 {filteredRules.length} 条
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-paper-line bg-paper-card px-3 py-1.5 transition hover:border-brand/40 disabled:opacity-40"
          >
            <span>下一页</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 新增 / 编辑规则弹窗（Portal 挂载到 body，避免受祖先层叠上下文影响） */}
      {editorOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-end justify-center overscroll-contain bg-black/35 backdrop-blur-[1px] sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setEditorOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={isCreatingNew ? '新增书源规则' : `编辑规则：${editingRule.name}`}
              className="animate-slide-up flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-paper-line bg-paper-card shadow-float sm:rounded-2xl"
            >
            <div className="flex items-center justify-between gap-2 border-b border-paper-line bg-paper-soft/55 px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate font-serif text-sm font-bold text-brand sm:text-base">
                  {isCreatingNew ? '新增书源规则' : editingRule.name}
                </h2>
                <div className="flex shrink-0 overflow-hidden rounded-lg border border-paper-deep bg-paper-card text-[11px]">
                  <button
                    type="button"
                    onClick={() => handleSwitchMode('form')}
                    className={`whitespace-nowrap px-2.5 py-1 font-medium transition ${
                      editorMode === 'form' ? 'bg-brand text-paper' : 'text-ink-600'
                    }`}
                  >
                    表单
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchMode('json')}
                    className={`inline-flex items-center gap-1 whitespace-nowrap px-2.5 py-1 font-medium transition ${
                      editorMode === 'json' ? 'bg-brand text-paper' : 'text-ink-600'
                    }`}
                  >
                    <Code2 className="h-3 w-3" />
                    <span>JSON</span>
                  </button>
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setEditorOpen(false)}
                className="shrink-0 rounded-lg p-1.5 text-ink-500 transition hover:bg-black/5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 scrollbar-thin">
              {editorMode === 'form' ? (
                <div className="space-y-4 text-xs">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block font-medium text-ink-600">规则名称 *</label>
                      <input
                        type="text"
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        placeholder="例如：我的小说站"
                        className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 text-sm text-ink-900 outline-none focus:border-brand"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-ink-600">匹配域名 *（逗号分隔）</label>
                      <input
                        type="text"
                        value={formDomains}
                        onChange={(e) => setFormDomains(e.target.value)}
                        placeholder="例如：ppzw8.com, sdbwx.net"
                        className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 font-mono text-sm text-ink-900 outline-none focus:border-brand"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block font-medium text-ink-600">规则类型</label>
                      <select
                        value={formKind}
                        onChange={(e) => setFormKind(e.target.value as SourceKind)}
                        className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 text-sm text-ink-900 outline-none focus:border-brand"
                      >
                        <option value="novel">小说文字</option>
                        <option value="comic">漫画图片</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-ink-600">网页编码</label>
                      <select
                        value={formEncoding}
                        onChange={(e) => setFormEncoding(e.target.value as EncodingOption)}
                        className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 text-sm text-ink-900 outline-none focus:border-brand"
                      >
                        <option value="auto">自动识别</option>
                        <option value="utf-8">UTF-8</option>
                        <option value="gb18030">GB18030 (兼容 GBK)</option>
                        <option value="gbk">GBK</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-ink-600">优先级</label>
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={formPriority}
                        onChange={(e) => setFormPriority(Number(e.target.value) || 85)}
                        className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 px-3 py-2 font-mono text-sm text-ink-900 outline-none focus:border-brand"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-medium text-ink-600">目录章节链接 CSS 选择器（每行一个）</label>
                    <textarea
                      rows={3}
                      value={formCatalogLinks}
                      onChange={(e) => setFormCatalogLinks(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 p-3 font-mono text-xs text-ink-900 outline-none focus:border-brand"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-ink-600">正文容器 CSS 选择器（每行一个）</label>
                    <textarea
                      rows={3}
                      value={formContentSels}
                      onChange={(e) => setFormContentSels(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 p-3 font-mono text-xs text-ink-900 outline-none focus:border-brand"
                    />
                  </div>

                  {formKind === 'comic' && (
                    <div>
                      <label className="block font-medium text-ink-600">漫画图片 CSS 选择器（每行一个，如 .comicpage img）</label>
                      <textarea
                        rows={3}
                        value={formImageSels}
                        onChange={(e) => setFormImageSels(e.target.value)}
                        placeholder={".comicpage img\n#cp_img img"}
                        className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 p-3 font-mono text-xs text-ink-900 outline-none focus:border-brand"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block font-medium text-ink-600">广告/水印清洗正则（每行一条）</label>
                    <textarea
                      rows={3}
                      value={formNoise}
                      onChange={(e) => setFormNoise(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-paper-line bg-paper/70 p-3 font-mono text-xs text-ink-900 outline-none focus:border-brand"
                    />
                  </div>
                </div>
              ) : (
                <textarea
                  value={editorJson}
                  onChange={(e) => setEditorJson(e.target.value)}
                  spellCheck={false}
                  className="h-[380px] w-full rounded-xl bg-[#171b22] p-4 font-mono text-xs leading-relaxed text-[#dce2ec] outline-none scrollbar-thin"
                />
              )}
            </div>

            <div className="safe-bottom flex items-center justify-between gap-2 border-t border-paper-line bg-paper-soft/45 px-5 py-3">
              <button
                type="button"
                onClick={handleCopyJson}
                className="inline-flex items-center gap-1 rounded-xl border border-paper-deep bg-paper-card px-3 py-2 text-xs text-ink-700 hover:bg-paper-soft"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>复制 JSON</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="rounded-xl border border-paper-line bg-paper-card px-4 py-2 text-xs font-medium text-ink-600 hover:bg-paper-soft"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSaveEditor}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-seal px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-seal-hover"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>保存生效</span>
                </button>
              </div>
            </div>
          </div>
        </div>,
          document.body
        )}

      {/* 批量导入书源弹窗（Portal 挂载到 body，支持墨铸原生 & 阅读 Legado 万条级 JSON） */}
      {importOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-end justify-center overscroll-contain bg-black/35 backdrop-blur-[1px] sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setImportOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="导入书源"
              className="animate-slide-up flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-paper-line bg-paper-card shadow-float sm:rounded-2xl"
            >
            <div className="flex items-center justify-between border-b border-paper-line bg-paper-soft/55 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-seal" />
                <h2 className="font-serif text-base font-bold text-brand">导入书源（兼容阅读 Legado）</h2>
              </div>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setImportOpen(false)}
                className="rounded-lg p-1.5 text-ink-500 transition hover:bg-black/5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="border-b border-paper-line px-5 pt-3">
              <div className="flex gap-2 text-xs">
                {(
                  [
                    { id: 'paste', label: '粘贴 JSON' },
                    { id: 'file', label: '本地文件' },
                    { id: 'url', label: '网络直链' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setImportTab(t.id)}
                    className={`whitespace-nowrap border-b-2 px-3 pb-2.5 font-medium transition ${
                      importTab === t.id
                        ? 'border-seal text-brand'
                        : 'border-transparent text-ink-500 hover:text-brand'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 text-xs">
              {importTab === 'paste' && (
                <div>
                  <p className="mb-2 leading-relaxed text-ink-500">
                    支持直接粘贴单条或上万条 **墨铸规则 / 阅读 Legado 书源 JSON 数组**。系统会自动过滤纯动态脚本源，按域名建立高速索引存入 IndexedDB。
                  </p>
                  <textarea
                    rows={10}
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder='例如：[{"bookSourceName":"某小说","bookSourceUrl":"https://...","ruleToc":{...},"ruleContent":{...}}]'
                    className="w-full rounded-xl border border-paper-line bg-[#171b22] p-3 font-mono text-xs text-[#dce2ec] outline-none focus:border-brand"
                  />
                </div>
              )}

              {importTab === 'file' && (
                <div className="py-4">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.txt,.zip,application/json,text/plain,application/zip"
                    className="hidden"
                    onChange={handleImportFile}
                  />
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-paper-deep bg-paper/60 px-4 py-10 text-ink-600 transition hover:border-brand/50 hover:bg-paper-soft/60"
                  >
                    {importing ? (
                      <Loader2 className="h-7 w-7 animate-spin text-seal" />
                    ) : (
                      <FileUp className="h-7 w-7 text-brand" />
                    )}
                    <span className="text-sm font-medium text-brand">
                      {importing ? '正在解析并批量入库...' : '点击选择本地书源 JSON / TXT / ZIP 文件'}
                    </span>
                    <span className="text-[11px] text-ink-400">支持小说与漫画万条合集 / ZIP 压缩包（自动跳过动态脚本源）</span>
                  </button>
                </div>
              )}

              {importTab === 'url' && (
                <div className="space-y-3">
                  <div className="relative">
                    <Globe className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                    <input
                      type="url"
                      value={importUrl}
                      onChange={(e) => setImportUrl(e.target.value)}
                      placeholder="https://cdn.jsdelivr.net/gh/.../shuyuan.json"
                      className="w-full rounded-xl border border-paper-line bg-paper/70 py-2.5 pl-9 pr-3 text-sm text-ink-900 outline-none focus:border-brand"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-ink-500">社区常用开源直链（点击填入）：</div>
                    <div className="flex flex-wrap gap-1.5">
                      {PRESET_SOURCE_URLS.map((preset) => (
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
                  </div>
                </div>
              )}
            </div>

            <div className="safe-bottom flex items-center justify-end gap-2 border-t border-paper-line bg-paper-soft/45 px-5 py-3">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-xl border border-paper-line bg-paper-card px-4 py-2 text-xs font-medium text-ink-600 hover:bg-paper-soft"
              >
                取消
              </button>
              {importTab !== 'file' && (
                <button
                  type="button"
                  disabled={importing}
                  onClick={handleImportSubmit}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-seal px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-seal-hover disabled:opacity-60"
                >
                  {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{importing ? '正在导入...' : '开始解析导入'}</span>
                </button>
              )}
            </div>
          </div>
        </div>,
          document.body
        )}
        </>
      )}
      {confirmResetOpen && (
        <ConfirmDialog
          title="恢复默认书源"
          message="确定清空所有自定义/导入的书源并恢复内置精选书源库吗？"
          confirmLabel="确认恢复"
          onCancel={() => setConfirmResetOpen(false)}
          onConfirm={() => void executeResetAll()}
        />
      )}
    </div>
  );
});
