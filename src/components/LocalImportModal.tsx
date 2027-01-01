import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  CheckCircle2,
  FilePlus2,
  FolderSearch,
  Loader2,
  Search,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  detectBookFormatLabel,
  importLocalFilesFromFile,
  isSupportedBookFileName,
} from '../lib/importer';
import type { BookRecord, TxtSplitPreset } from '../types';

interface AndroidPickedFile {
  name: string;
  size: number;
  uri: string;
  relPath: string;
}

declare global {
  interface Window {
    __inkforgeAndroidFilesPicked?: (requestId: string, jsonStr: string) => void;
    __inkforgeAndroidFolderScanned?: (requestId: string, jsonStr: string) => void;
  }
}

interface CandidateItem {
  id: string;
  name: string;
  relPath: string;
  size: number;
  formatLabel: string;
  file?: File;
  androidUri?: string;
  inShelf: boolean;
}

type FormatFilter = 'all' | 'txt' | 'epub' | 'ebook' | 'comic';

interface LocalImportModalProps {
  existingBooks: BookRecord[];
  onImportBook: (book: BookRecord) => Promise<void>;
  onOpenBook: (book: BookRecord) => void;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const TXT_PRESET_OPTIONS: Array<{ id: TxtSplitPreset; label: string }> = [
  { id: 'auto', label: '智能自动识别' },
  { id: 'chapter', label: '传统第X章/回/节' },
  { id: 'jinjiang', label: '晋江 / 轻小说增强' },
  { id: 'numeric', label: '纯数字编号标题' },
  { id: 'fixed-size', label: '固定 4000 字切节' },
];

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim().toLowerCase();
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '未知大小';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64ToFile(base64: string, name: string): File {
  return new File([base64ToUint8Array(base64) as BlobPart], name);
}

function readAndroidUriAsFile(uriString: string, fallbackName: string): File {
  const importer = window.AndroidBookImporter;
  if (!importer) throw new Error('Android 文件桥接不可用');

  // 优先使用 1.5MB 分块流式读取，防止大文件 OOM
  if (
    typeof importer.openReadSession === 'function' &&
    typeof importer.readSessionChunk === 'function' &&
    typeof importer.closeReadSession === 'function'
  ) {
    const openRes = JSON.parse(importer.openReadSession(uriString) || '{}') as {
      ok?: boolean;
      sessionId?: string;
      name?: string;
      error?: string;
    };
    if (!openRes.ok || !openRes.sessionId) {
      throw new Error(openRes.error || '打开文件流失败');
    }
    const sid = openRes.sessionId;
    const chunks: BlobPart[] = [];
    try {
      while (true) {
        const chunkRes = JSON.parse(importer.readSessionChunk(sid, 1536 * 1024) || '{}') as {
          ok?: boolean;
          base64?: string;
          eof?: boolean;
          error?: string;
        };
        if (!chunkRes.ok) {
          throw new Error(chunkRes.error || '读取文件分块失败');
        }
        if (chunkRes.base64) {
          chunks.push(base64ToUint8Array(chunkRes.base64) as BlobPart);
        }
        if (chunkRes.eof) break;
      }
      return new File(chunks, openRes.name || fallbackName);
    } finally {
      try {
        importer.closeReadSession(sid);
      } catch {
        // ignore
      }
    }
  }

  const rawRes = importer.readUriBase64(uriString);
  const parsed = JSON.parse(rawRes) as { ok: boolean; base64?: string; name?: string; error?: string };
  if (!parsed.ok || !parsed.base64) {
    throw new Error(parsed.error || '读取文件失败');
  }
  return base64ToFile(parsed.base64, parsed.name || fallbackName);
}

function matchFormatFilter(label: string, filter: FormatFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'txt') return label === 'TXT' || label === 'MD' || label === 'HTML';
  if (filter === 'epub') return label === 'EPUB';
  if (filter === 'ebook') return label === 'MOBI' || label === 'AZW3' || label === 'KF8' || label === 'FB2';
  return label === 'CBZ' || label === 'ZIP';
}

function isAndroidBridgeAvailable(): boolean {
  try {
    return Boolean(typeof window !== 'undefined' && window.AndroidBookImporter?.isAvailable());
  } catch {
    return false;
  }
}

export function LocalImportModal({
  existingBooks,
  onImportBook,
  onOpenBook,
  onClose,
  onNotify,
}: LocalImportModalProps) {
  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [searchText, setSearchText] = useState('');
  const [txtPreset, setTxtPreset] = useState<TxtSplitPreset>('auto');
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanSourceLabel, setScanSourceLabel] = useState('');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, currentName: '' });
  const [importedBooks, setImportedBooks] = useState<BookRecord[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [importing, onClose]);

  const existingKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const b of existingBooks) {
      keys.add(b.title.trim().toLowerCase());
      if (b.sourceFileName) keys.add(stripExt(b.sourceFileName));
    }
    return keys;
  }, [existingBooks]);

  const appendCandidates = (incoming: Omit<CandidateItem, 'id' | 'formatLabel' | 'inShelf'>[], label: string) => {
    const supported = incoming.filter((item) => isSupportedBookFileName(item.name));
    const skippedUnsupported = incoming.length - supported.length;

    if (supported.length === 0) {
      onNotify(
        incoming.length > 0
          ? '所选文件/目录中未包含支持的格式（TXT/EPUB/MOBI/AZW3/FB2/MD/HTML/CBZ/ZIP）'
          : '未找到可导入的书籍文件',
        'info'
      );
      return;
    }

    setScanSourceLabel(label);
    setImportedBooks([]);
    setCandidates((prev) => {
      const seen = new Set(prev.map((p) => `${p.name.toLowerCase()}::${p.size}`));
      const merged = [...prev];
      const newlyChecked: string[] = [];

      for (const item of supported) {
        const dedupKey = `${item.name.toLowerCase()}::${item.size}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        const id = `cand-${Date.now()}-${merged.length}-${Math.random().toString(36).slice(2, 6)}`;
        const inShelf = existingKeys.has(stripExt(item.name));
        merged.push({
          ...item,
          id,
          formatLabel: detectBookFormatLabel(item.name),
          inShelf,
        });
        if (!inShelf) newlyChecked.push(id);
      }

      setSelectedIds((prevSel) => {
        const next = new Set(prevSel);
        for (const id of newlyChecked) next.add(id);
        return next;
      });
      return merged;
    });

    if (skippedUnsupported > 0) {
      onNotify(`已识别 ${supported.length} 本书（跳过 ${skippedUnsupported} 个不支持格式）`, 'info');
    } else {
      onNotify(`已识别 ${supported.length} 本可导入书籍`, 'success');
    }
  };

  const handlePickFilesClick = () => {
    if (isAndroidBridgeAvailable() && window.AndroidBookImporter) {
      const reqId = `pick-${Date.now()}`;
      setScanning(true);
      window.__inkforgeAndroidFilesPicked = (cbReqId, jsonStr) => {
        if (cbReqId !== reqId) return;
        delete window.__inkforgeAndroidFilesPicked;
        setScanning(false);
        try {
          const parsed = JSON.parse(jsonStr) as { ok: boolean; files?: AndroidPickedFile[]; error?: string };
          if (!parsed.ok) {
            onNotify(`选择文件失败：${parsed.error || '未知错误'}`, 'error');
            return;
          }
          const files = parsed.files || [];
          if (files.length === 0) return;
          appendCandidates(
            files.map((f) => ({
              name: f.name,
              size: f.size || 0,
              relPath: f.relPath || f.name,
              androidUri: f.uri,
            })),
            '已选择本地文件'
          );
        } catch (err) {
          onNotify(`解析文件列表失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        }
      };
      window.AndroidBookImporter.pickFiles(reqId);
      return;
    }
    fileInputRef.current?.click();
  };

  const handlePickFolderClick = () => {
    if (isAndroidBridgeAvailable() && window.AndroidBookImporter) {
      const reqId = `scan-${Date.now()}`;
      setScanning(true);
      window.__inkforgeAndroidFolderScanned = (cbReqId, jsonStr) => {
        if (cbReqId !== reqId) return;
        delete window.__inkforgeAndroidFolderScanned;
        setScanning(false);
        try {
          const parsed = JSON.parse(jsonStr) as {
            ok: boolean;
            cancelled?: boolean;
            folderName?: string;
            files?: AndroidPickedFile[];
            error?: string;
          };
          if (!parsed.ok) {
            onNotify(`扫描文件夹失败：${parsed.error || '未知错误'}`, 'error');
            return;
          }
          if (parsed.cancelled) return;
          const files = parsed.files || [];
          appendCandidates(
            files.map((f) => ({
              name: f.name,
              size: f.size || 0,
              relPath: f.relPath || f.name,
              androidUri: f.uri,
            })),
            `目录：${parsed.folderName || '所选文件夹'}`
          );
        } catch (err) {
          onNotify(`解析扫描结果失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        }
      };
      window.AndroidBookImporter.pickFolder(reqId);
      return;
    }
    folderInputRef.current?.click();
  };

  const handleWebFilesSelected = (e: React.ChangeEvent<HTMLInputElement>, sourceLabel: string) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;
    appendCandidates(
      fileList.map((f) => {
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
        return {
          name: f.name,
          size: f.size,
          relPath: rel,
          file: f,
        };
      }),
      sourceLabel
    );
  };

  const visibleCandidates = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return candidates.filter((c) => {
      if (!matchFormatFilter(c.formatLabel, formatFilter)) return false;
      if (q && !c.name.toLowerCase().includes(q) && !c.relPath.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [candidates, formatFilter, searchText]);

  const toImportList = useMemo(() => {
    return candidates.filter(
      (c) => selectedIds.has(c.id) && !(skipDuplicates && c.inShelf)
    );
  }, [candidates, selectedIds, skipDuplicates]);

  const handleToggleAllVisible = () => {
    const allSelected =
      visibleCandidates.length > 0 && visibleCandidates.every((c) => selectedIds.has(c.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const c of visibleCandidates) {
        if (allSelected) next.delete(c.id);
        else next.add(c.id);
      }
      return next;
    });
  };

  const handleStartImport = async () => {
    if (toImportList.length === 0) {
      onNotify('请先勾选至少一本要导入的书籍', 'info');
      return;
    }
    setImporting(true);
    setProgress({ done: 0, total: toImportList.length, currentName: '' });
    const succeeded: BookRecord[] = [];
    const failedNames: string[] = [];

    for (let i = 0; i < toImportList.length; i++) {
      const item = toImportList[i];
      setProgress({ done: i, total: toImportList.length, currentName: item.name });
      try {
        let sourceFile: File;
        if (item.file) {
          sourceFile = item.file;
        } else if (item.androidUri && window.AndroidBookImporter) {
          sourceFile = readAndroidUriAsFile(item.androidUri, item.name);
        } else {
          throw new Error('找不到文件句柄');
        }

        const records = await importLocalFilesFromFile(sourceFile, { txtPreset });
        for (const rec of records) {
          await onImportBook(rec);
          succeeded.push(rec);
        }
      } catch (err) {
        failedNames.push(`${item.name} (${err instanceof Error ? err.message : String(err)})`);
      }
      setProgress({ done: i + 1, total: toImportList.length, currentName: item.name });
    }

    setImporting(false);
    setImportedBooks(succeeded);

    if (succeeded.length > 0 && failedNames.length === 0) {
      onNotify(`成功导入 ${succeeded.length} 本书籍到书架`, 'success');
    } else if (succeeded.length > 0) {
      onNotify(`已导入 ${succeeded.length} 本，${failedNames.length} 本失败`, 'info');
    } else {
      onNotify(`导入失败：${failedNames[0] || '未知原因'}`, 'error');
    }

    // 移除已成功导入的候选项
    if (succeeded.length > 0) {
      const importedIds = new Set(toImportList.map((c) => c.id));
      setCandidates((prev) => prev.filter((c) => !importedIds.has(c.id)));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of importedIds) next.delete(id);
        return next;
      });
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 backdrop-blur-[1.5px] sm:items-center sm:p-4"
      onClick={() => !importing && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导入本地书籍"
        className="animate-slide-up safe-bottom flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-paper-line bg-[#fffefa] text-ink-900 shadow-float sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          const files = Array.from(e.dataTransfer.files || []);
          if (files.length > 0) {
            appendCandidates(
              files.map((f) => ({ name: f.name, size: f.size, relPath: f.name, file: f })),
              '拖拽添加文件'
            );
          }
        }}
      >
        {/* 隐藏的 Web / 桌面端文件选择器（Android 端不限制 accept 后缀防止系统灰显） */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent) ? '*/*' : '.txt,.epub,.mobi,.azw3,.kf8,.fb2,.md,.html,.htm,.cbz,.zip'}
          className="hidden"
          onChange={(e) => handleWebFilesSelected(e, '已选择本地文件')}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
          className="hidden"
          onChange={(e) => handleWebFilesSelected(e, '扫描本地文件夹')}
        />

        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between border-b border-paper-line px-5 py-3.5">
          <div>
            <h2 className="font-serif text-lg font-bold text-brand">导入本地书籍</h2>
            <p className="mt-0.5 text-[11px] text-ink-500">
              仿《阅读》智能扫描 · 支持多选批量导入与自动跳过重复
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            disabled={importing}
            onClick={onClose}
            className="rounded-xl p-1.5 text-ink-400 transition hover:bg-paper-soft hover:text-brand disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 主体可滚动内容 */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4 scrollbar-thin sm:p-5">
          {/* 双入口卡片 */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              disabled={scanning || importing}
              onClick={handlePickFilesClick}
              className={`flex items-center gap-3.5 rounded-2xl border p-4 text-left transition ${
                isDragOver
                  ? 'border-seal bg-seal-soft/50'
                  : 'border-paper-line bg-paper-card hover:border-brand/40 hover:bg-paper-soft/45'
              } disabled:opacity-60`}
            >
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                <FilePlus2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-brand">选择本地文件</div>
                <div className="mt-0.5 text-[11px] text-ink-500">
                  支持多选 / 拖拽 · 任意位置导入
                </div>
              </div>
            </button>

            <button
              type="button"
              disabled={scanning || importing}
              onClick={handlePickFolderClick}
              className="flex items-center gap-3.5 rounded-2xl border border-paper-line bg-paper-card p-4 text-left transition hover:border-seal/40 hover:bg-seal-soft/30 disabled:opacity-60"
            >
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-seal-soft text-seal">
                {scanning ? <Loader2 className="h-5 w-5 animate-spin" /> : <FolderSearch className="h-5 w-5" />}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-brand">
                  {scanning ? '正在扫描目录...' : '扫描本地文件夹'}
                </div>
                <div className="mt-0.5 text-[11px] text-ink-500">
                  递归查找下载 / 微信 / QQ 目录电子书
                </div>
              </div>
            </button>
          </div>

          {/* 支持格式说明 + TXT 分章规则预设 */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-paper-line/80 bg-paper-soft/45 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              <span className="mr-1 font-semibold text-ink-600">支持格式：</span>
              {['TXT', 'EPUB', 'MOBI', 'AZW3', 'FB2', 'MD', 'HTML', 'CBZ', 'ZIP'].map((fmt) => (
                <span
                  key={fmt}
                  className="rounded bg-paper-card px-1.5 py-0.5 font-mono font-medium text-ink-700 ring-1 ring-paper-line"
                >
                  {fmt}
                </span>
              ))}
            </div>
            <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-ink-600">
              <span className="font-medium">TXT 分章：</span>
              <select
                value={txtPreset}
                onChange={(e) => setTxtPreset(e.target.value as TxtSplitPreset)}
                className="rounded-lg border border-paper-line bg-paper-card px-2 py-1 text-[11px] text-ink-800 outline-none focus:border-brand"
              >
                {TXT_PRESET_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* 导入完成提示与快捷阅读 */}
          {importedBooks.length > 0 && (
            <div className="rounded-2xl border border-jade/30 bg-[#f2f9f6] p-3.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-jade">
                <CheckCircle2 className="h-4 w-4" />
                <span>已成功导入 {importedBooks.length} 本书籍</span>
              </div>
              <div className="mt-2 space-y-1.5">
                {importedBooks.slice(0, 4).map((b) => (
                  <div
                    key={b.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 ring-1 ring-jade/15"
                  >
                    <div className="min-w-0 truncate font-medium text-ink-800">
                      《{b.title}》
                      <span className="ml-1.5 text-[10px] font-normal text-ink-500">
                        {b.importSummary}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenBook(b);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-jade px-2.5 py-1 text-[11px] font-medium text-white"
                    >
                      <BookOpen className="h-3 w-3" />
                      <span>立即阅读</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 待导入清单区域 */}
          {candidates.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-paper-deep/80 bg-paper-card/60 px-6 py-8 text-center">
              <UploadCloud className="h-9 w-9 text-ink-300" />
              <div className="mt-2.5 text-sm font-medium text-ink-700">
                点击上方按钮选择文件或扫描文件夹
              </div>
              <p className="mt-1 max-w-sm text-[11px] leading-relaxed text-ink-500">
                Android 端已接入原生系统文档选择器（SAF），`.epub` / `.mobi` / `.azw3` / `.fb2` / `.cbz` / `.md` 均可直接选中不灰显；ZIP 压缩包内含小说文件时会自动解压逐本导入。
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* 列表工具栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'all', label: `全部 (${candidates.length})` },
                      { id: 'txt', label: 'TXT/MD' },
                      { id: 'epub', label: 'EPUB' },
                      { id: 'ebook', label: 'MOBI/FB2' },
                      { id: 'comic', label: 'CBZ/ZIP' },
                    ] as Array<{ id: FormatFilter; label: string }>
                  ).map((f) => {
                    const active = formatFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setFormatFilter(f.id)}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                          active
                            ? 'border-brand bg-brand text-paper'
                            : 'border-paper-line bg-paper-card text-ink-600 hover:border-brand/40'
                        }`}
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={handleToggleAllVisible}
                    className="font-medium text-brand hover:underline"
                  >
                    {visibleCandidates.length > 0 && visibleCandidates.every((c) => selectedIds.has(c.id))
                      ? '取消全选'
                      : '全选当前'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCandidates([]);
                      setSelectedIds(new Set());
                    }}
                    className="text-ink-400 hover:text-seal"
                  >
                    清空
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder={`筛选文件名...（${scanSourceLabel}）`}
                    className="w-full rounded-xl border border-paper-line bg-paper-card py-1.5 pl-8 pr-3 text-xs outline-none focus:border-brand"
                  />
                </div>
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-ink-600">
                  <input
                    type="checkbox"
                    checked={skipDuplicates}
                    onChange={(e) => setSkipDuplicates(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#c24531]"
                  />
                  <span>跳过书架已有同名书</span>
                </label>
              </div>

              {/* 候选列表 */}
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1 scrollbar-thin">
                {visibleCandidates.map((item) => {
                  const checked = selectedIds.has(item.id);
                  const willSkip = skipDuplicates && item.inShelf;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        });
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs transition ${
                        checked && !willSkip
                          ? 'border-seal/40 bg-seal-soft/25'
                          : 'border-paper-line bg-paper-card hover:bg-paper-soft/45'
                      } ${willSkip ? 'opacity-60' : ''}`}
                    >
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                          checked ? 'border-seal bg-seal text-white' : 'border-paper-deep bg-white'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </span>
                      <span className="shrink-0 rounded bg-paper-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-brand">
                        {item.formatLabel}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink-900">{item.name}</div>
                        <div className="flex items-center gap-2 truncate text-[10px] text-ink-400">
                          <span>{formatBytes(item.size)}</span>
                          {item.relPath !== item.name && <span className="truncate">{item.relPath}</span>}
                        </div>
                      </div>
                      {item.inShelf && (
                        <span className="shrink-0 rounded-full bg-paper-soft px-2 py-0.5 text-[10px] font-medium text-ink-500">
                          已在书架
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 导入实时进度条 */}
          {importing && (
            <div className="rounded-xl border border-paper-line bg-paper-card p-3 text-xs">
              <div className="flex items-center justify-between text-ink-700">
                <span className="truncate pr-2 font-medium">正在导入：{progress.currentName}</span>
                <span className="shrink-0 font-mono">
                  {progress.done}/{progress.total}
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-paper-soft">
                <div
                  className="h-full rounded-full bg-seal transition-all duration-200"
                  style={{ width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* 底部确认导入栏 */}
        <div className="flex items-center justify-between gap-3 border-t border-paper-line bg-paper-card/70 px-5 py-3">
          <div className="text-[11px] text-ink-500">
            待导入 <span className="font-mono font-semibold text-brand">{toImportList.length}</span> 本
            {candidates.length > 0 && ` / 已识别 ${candidates.length} 本`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={importing}
              onClick={onClose}
              className="rounded-xl border border-paper-line bg-paper-card px-4 py-2 text-xs font-medium text-ink-600 hover:bg-paper-soft disabled:opacity-50"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={importing || toImportList.length === 0}
              onClick={handleStartImport}
              className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-medium text-paper shadow-sm transition hover:bg-brand-hover disabled:opacity-50"
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePlus2 className="h-3.5 w-3.5" />}
              <span>{importing ? '导入中...' : `一键导入 (${toImportList.length})`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
