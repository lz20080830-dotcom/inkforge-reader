import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  createBackupArchive,
  downloadWebDavBackup,
  listWebDavBackups,
  loadWebDavConfig,
  restoreBackupArchive,
  saveWebDavConfig,
  testWebDavConnection,
  uploadBackupToWebDav,
  type BackupOptions,
  type WebDavConfig,
  type WebDavFileItem,
} from '../lib/backup';
import { saveExportedFile } from '../lib/clientExporter';
import { ConfirmDialog } from './ConfirmDialog';

interface BackupModalProps {
  bookCount: number;
  onRestored: () => Promise<void> | void;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

export function BackupModal({ bookCount, onRestored, onClose, onNotify }: BackupModalProps) {
  const [tab, setTab] = useState<'local' | 'webdav'>('local');
  const [options, setOptions] = useState<BackupOptions>({
    includeBooks: true,
    includeComicImages: false,
    includeHistory: true,
  });
  const [restoreMode, setRestoreMode] = useState<'merge' | 'overwrite'>('merge');
  const [busyMsg, setBusyMsg] = useState<string | null>(null);

  const [davCfg, setDavCfg] = useState<WebDavConfig>(() => loadWebDavConfig());
  const [davStatus, setDavStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [davFiles, setDavFiles] = useState<WebDavFileItem[]>([]);
  const [loadingDavList, setLoadingDavList] = useState(false);
  const [pendingOverwriteRestore, setPendingOverwriteRestore] = useState<{
    blob: Blob;
    sourceLabel: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleExportLocal = async () => {
    if (busyMsg) return;
    setBusyMsg('正在准备本地备份...');
    try {
      const { blob, filename, manifest } = await createBackupArchive(options, (m) => setBusyMsg(m));
      setBusyMsg('正在保存备份包...');
      const res = await saveExportedFile(blob, filename, { useDialogOnDesktop: true });
      if (res.cancelled) {
        onNotify('已取消保存备份包', 'info');
      } else {
        onNotify(
          `备份成功（${manifest.stats.books} 本书 · ${manifest.stats.rules} 条自建规则 · ${formatSize(blob.size)}）`,
          'success'
        );
      }
    } catch (err) {
      onNotify(`备份失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusyMsg(null);
    }
  };

  const executeRestoreBlob = async (blob: Blob, sourceLabel: string) => {
    setBusyMsg(`正在从 ${sourceLabel} 恢复...`);
    try {
      const summary = await restoreBackupArchive(blob, restoreMode, (m) => setBusyMsg(m));
      await onRestored();
      onNotify(
        `恢复完成：${summary.booksRestored} 本书、${summary.rulesRestored} 条规则、${summary.foldersRestored} 个文件夹`,
        'success'
      );
      onClose();
    } catch (err) {
      onNotify(`恢复失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleRestoreBlob = async (blob: Blob, sourceLabel: string) => {
    if (restoreMode === 'overwrite') {
      setPendingOverwriteRestore({ blob, sourceLabel });
      return;
    }
    await executeRestoreBlob(blob, sourceLabel);
  };

  const handlePickLocalBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await handleRestoreBlob(file, file.name);
  };

  const handleTestWebDav = async () => {
    saveWebDavConfig(davCfg);
    setBusyMsg('正在测试 WebDAV 连接...');
    setDavStatus(null);
    try {
      const res = await testWebDavConnection(davCfg);
      setDavStatus({ ok: res.ok, text: res.message });
      onNotify(res.message, res.ok ? 'success' : 'error');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setDavStatus({ ok: false, text: msg });
      onNotify(msg, 'error');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleUploadWebDav = async () => {
    saveWebDavConfig(davCfg);
    setBusyMsg('正在打包并上传到 WebDAV...');
    try {
      const res = await uploadBackupToWebDav(davCfg, options, (m) => setBusyMsg(m));
      onNotify(`云端备份成功：${res.filename}（${formatSize(res.bytes)}）`, 'success');
      await handleLoadWebDavList(true);
    } catch (err) {
      onNotify(`云端备份失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleLoadWebDavList = async (silent = false) => {
    saveWebDavConfig(davCfg);
    setLoadingDavList(true);
    try {
      const list = await listWebDavBackups(davCfg);
      setDavFiles(list);
      if (!silent) {
        onNotify(list.length > 0 ? `已获取 ${list.length} 份云端备份` : '云端目录暂无历史备份', 'info');
      }
    } catch (err) {
      if (!silent) {
        onNotify(`拉取列表失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      setLoadingDavList(false);
    }
  };

  const handleDownloadAndRestoreWebDav = async (item: WebDavFileItem) => {
    if (busyMsg) return;
    setBusyMsg(`正在下载云端备份：${item.name}...`);
    try {
      const blob = await downloadWebDavBackup(davCfg, item);
      await handleRestoreBlob(blob, item.name);
    } catch (err) {
      onNotify(`下载失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      setBusyMsg(null);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[58] flex items-end justify-center bg-black/45 backdrop-blur-[1px] sm:items-center sm:p-4"
      onClick={() => !busyMsg && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="数据备份与云同步"
        className="animate-slide-up safe-bottom flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-paper-line bg-[#fffefa] text-ink-900 shadow-float sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-paper-line px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-seal" />
            <h3 className="font-serif text-base font-bold text-brand">数据备份与云同步</h3>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            disabled={Boolean(busyMsg)}
            onClick={onClose}
            className="rounded-lg p-1 text-ink-500 transition hover:bg-paper-soft disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 模式切换 */}
        <div className="flex gap-2 border-b border-paper-line/80 bg-paper-soft/45 px-5 py-2.5">
          <button
            type="button"
            onClick={() => setTab('local')}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
              tab === 'local'
                ? 'bg-brand text-white shadow-sm'
                : 'bg-[#fffefa] text-ink-600 ring-1 ring-paper-line hover:text-brand'
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span>本地备份包</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('webdav')}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
              tab === 'webdav'
                ? 'bg-brand text-white shadow-sm'
                : 'bg-[#fffefa] text-ink-600 ring-1 ring-paper-line hover:text-brand'
            }`}
          >
            <Cloud className="h-3.5 w-3.5" />
            <span>WebDAV 云同步</span>
          </button>
        </div>

        {/* 主体 */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs scrollbar-thin">
          {/* 公共备份范围勾选 */}
          <div className="rounded-2xl border border-paper-line bg-paper-card/70 p-3.5 space-y-2">
            <div className="font-semibold text-brand">备份内容范围</div>
            <label className="flex items-center gap-2 text-ink-700 cursor-pointer">
              <input
                type="checkbox"
                checked={options.includeBooks}
                onChange={(e) => setOptions((o) => ({ ...o, includeBooks: e.target.checked }))}
                className="rounded accent-[#c24531]"
              />
              <span>包含书架书籍全文、阅读进度、书签与批注（当前 {bookCount} 本）</span>
            </label>
            {options.includeBooks && (
              <label className="flex items-center gap-2 pl-5 text-ink-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.includeComicImages}
                  onChange={(e) => setOptions((o) => ({ ...o, includeComicImages: e.target.checked }))}
                  className="rounded accent-[#c24531]"
                />
                <span>同时打包漫画本地缓存图片（体积较大，按需开启）</span>
              </label>
            )}
            <label className="flex items-center gap-2 text-ink-700 cursor-pointer">
              <input
                type="checkbox"
                checked={options.includeHistory}
                onChange={(e) => setOptions((o) => ({ ...o, includeHistory: e.target.checked }))}
                className="rounded accent-[#c24531]"
              />
              <span>包含下载历史记录（始终包含：设置、文件夹、书源与自定义替换规则）</span>
            </label>
          </div>

          {/* 恢复策略 */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-paper-line/90 bg-paper-soft/35 px-3.5 py-2.5">
            <span className="font-medium text-ink-700">恢复模式</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setRestoreMode('merge')}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  restoreMode === 'merge'
                    ? 'bg-seal text-white'
                    : 'bg-[#fffefa] text-ink-600 ring-1 ring-paper-line'
                }`}
              >
                合并恢复（推荐）
              </button>
              <button
                type="button"
                onClick={() => setRestoreMode('overwrite')}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  restoreMode === 'overwrite'
                    ? 'bg-seal text-white'
                    : 'bg-[#fffefa] text-ink-600 ring-1 ring-paper-line'
                }`}
              >
                覆盖恢复
              </button>
            </div>
          </div>

          {busyMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-seal/25 bg-seal-soft/50 px-3.5 py-2.5 text-seal">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span className="font-medium">{busyMsg}</span>
            </div>
          )}

          {tab === 'local' ? (
            <div className="space-y-3">
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={handleExportLocal}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-seal px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:opacity-95 disabled:opacity-50"
              >
                <Download className="h-4 w-4" />
                <span>一键导出本地备份包（.inkforge.zip）</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,.inkforge.zip,application/zip"
                onChange={handlePickLocalBackup}
                className="hidden"
              />
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-brand/25 bg-paper-card px-4 py-3 text-sm font-semibold text-brand transition hover:bg-paper-soft disabled:opacity-50"
              >
                <Upload className="h-4 w-4 text-seal" />
                <span>从本地备份包恢复数据</span>
              </button>

              <p className="text-[11px] leading-relaxed text-ink-500">
                提示：导出包为标准 ZIP 归档，可在手机与 Windows 电脑之间互传迁移。书籍正文的 EPUB 缓存会在恢复后按需自动重建，显著减小备份体积。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-2 rounded-2xl border border-paper-line bg-paper-card/70 p-3.5">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ink-600">
                    WebDAV 服务器地址（支持坚果云 / Alist / Nextcloud）
                  </label>
                  <input
                    type="url"
                    value={davCfg.url}
                    onChange={(e) => setDavCfg((c) => ({ ...c, url: e.target.value }))}
                    placeholder="https://dav.jianguoyun.com/dav/"
                    className="w-full rounded-xl border border-paper-line bg-[#fffefa] px-3 py-2 text-xs outline-none focus:border-seal"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ink-600">账号 / 邮箱</label>
                    <input
                      type="text"
                      value={davCfg.username}
                      onChange={(e) => setDavCfg((c) => ({ ...c, username: e.target.value }))}
                      placeholder="your@email.com"
                      className="w-full rounded-xl border border-paper-line bg-[#fffefa] px-3 py-2 text-xs outline-none focus:border-seal"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ink-600">应用密码</label>
                    <input
                      type="password"
                      value={davCfg.password}
                      onChange={(e) => setDavCfg((c) => ({ ...c, password: e.target.value }))}
                      placeholder="WebDAV 专用密码"
                      className="w-full rounded-xl border border-paper-line bg-[#fffefa] px-3 py-2 text-xs outline-none focus:border-seal"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ink-600">云端备份目录名</label>
                  <input
                    type="text"
                    value={davCfg.remoteDir}
                    onChange={(e) => setDavCfg((c) => ({ ...c, remoteDir: e.target.value }))}
                    placeholder="InkForgeReader"
                    className="w-full rounded-xl border border-paper-line bg-[#fffefa] px-3 py-2 text-xs outline-none focus:border-seal"
                  />
                </div>

                {davStatus && (
                  <div
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] ${
                      davStatus.ok
                        ? 'bg-jade/10 text-jade'
                        : 'bg-seal-soft/60 text-seal'
                    }`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="break-all">{davStatus.text}</span>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 pt-1">
                  <button
                    type="button"
                    disabled={Boolean(busyMsg)}
                    onClick={handleTestWebDav}
                    className="rounded-xl border border-paper-line bg-[#fffefa] px-2 py-2 text-[11px] font-semibold text-brand hover:bg-paper-soft disabled:opacity-50"
                  >
                    测试连接
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyMsg)}
                    onClick={handleUploadWebDav}
                    className="inline-flex items-center justify-center gap-1 rounded-xl bg-seal px-2 py-2 text-[11px] font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
                  >
                    <CloudUpload className="h-3.5 w-3.5" />
                    <span>上传备份</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyMsg) || loadingDavList}
                    onClick={() => handleLoadWebDavList(false)}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-brand/25 bg-[#fffefa] px-2 py-2 text-[11px] font-semibold text-brand hover:bg-paper-soft disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingDavList ? 'animate-spin' : ''}`} />
                    <span>拉取列表</span>
                  </button>
                </div>
              </div>

              {davFiles.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-ink-600">
                    云端历史备份（{davFiles.length} 份）
                  </div>
                  <div className="max-h-48 space-y-1.5 overflow-y-auto scrollbar-thin">
                    {davFiles.map((item) => (
                      <div
                        key={item.href}
                        className="flex items-center justify-between gap-2 rounded-xl border border-paper-line bg-paper-card/80 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-brand">{item.name}</div>
                          <div className="text-[10px] text-ink-400">
                            {[formatSize(item.size), item.lastModified].filter(Boolean).join(' · ') || '云端备份包'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(busyMsg)}
                          onClick={() => handleDownloadAndRestoreWebDav(item)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-brand px-2.5 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                        >
                          <CloudDownload className="h-3.5 w-3.5" />
                          <span>恢复</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {pendingOverwriteRestore && (
        <ConfirmDialog
          title="确认覆盖恢复"
          message="「覆盖恢复」会先清空当前书架与自建书源再还原备份，确定继续吗？"
          confirmLabel="确认覆盖"
          onCancel={() => setPendingOverwriteRestore(null)}
          onConfirm={() => {
            const target = pendingOverwriteRestore;
            setPendingOverwriteRestore(null);
            void executeRestoreBlob(target.blob, target.sourceLabel);
          }}
        />
      )}
    </div>,
    document.body
  );
}
