import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookMarked,
  CheckCircle2,
  Compass,
  FolderPlus,
  Moon,
  Pin,
  Search,
  Smartphone,
  Sun,
  X,
} from 'lucide-react';
import type { BookRecord } from '../types';
import { BookCover } from './BookCover';
import {
  getAndroidWidgetStatus,
  requestPinAndroidWidget,
  resolveWidgetFeaturedBook,
  syncAndroidWidgetState,
  type WidgetActionKind,
} from '../lib/androidBridge';

interface DesktopWidgetModalProps {
  books: BookRecord[];
  activeBook?: BookRecord | null;
  onTriggerAction: (action: WidgetActionKind, bookId?: string) => void;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export function DesktopWidgetModal({
  books,
  activeBook,
  onTriggerAction,
  onClose,
  onNotify,
}: DesktopWidgetModalProps) {
  const [previewNight, setPreviewNight] = useState(false);
  const [status, setStatus] = useState(() => getAndroidWidgetStatus());

  useEffect(() => {
    syncAndroidWidgetState(books, activeBook);
    setStatus(getAndroidWidgetStatus());
  }, [books, activeBook]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const featured = useMemo(
    () => resolveWidgetFeaturedBook(books, activeBook),
    [books, activeBook]
  );

  const previewBook = featured.book;
  const displayTitle = previewBook ? previewBook.title : '书架暂无藏书';
  const displaySubtitle = previewBook
    ? `${featured.chapterTitle} · ${featured.progressPct}%`
    : '轻点全网搜书或导入本地书籍';
  const miniSubtitle = previewBook
    ? `${featured.progressPct}% · ${featured.chapterTitle}`
    : '轻点搜书或导入本地书籍';

  const handlePin = (kind: 'card' | 'mini') => {
    syncAndroidWidgetState(books, activeBook);
    if (!status.available) {
      onNotify(
        '手机安装 Android 版 APK 后即可一键固定到桌面（上方预览按钮也可直接点击跳转）',
        'info'
      );
      return;
    }
    const res = requestPinAndroidWidget(kind);
    window.setTimeout(() => setStatus(getAndroidWidgetStatus()), 900);
    if (res.ok) {
      onNotify(
        kind === 'card'
          ? '已唤起系统「续读快捷卡」添加确认框，若未弹出请检查桌面快捷方式权限'
          : '已唤起系统「极简续读条」添加确认框，若未弹出请检查桌面快捷方式权限',
        'success'
      );
    } else {
      onNotify(
        res.reason ||
          '当前系统桌面不支持直接固定，请在手机桌面长按空白处 → 小组件 → 搜索「墨铸阅读」拖入桌面',
        'info'
      );
    }
  };

  const handlePreviewTap = (action: WidgetActionKind) => {
    onClose();
    onTriggerAction(action, previewBook?.id);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[58] flex items-end justify-center bg-black/45 p-0 backdrop-blur-[1.5px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="手机桌面小组件"
        onClick={(e) => e.stopPropagation()}
        className="animate-slide-up safe-bottom flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-paper-line bg-[#fffefa] text-ink-900 shadow-float sm:rounded-2xl"
      >
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between gap-2 border-b border-paper-line px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-seal-soft text-seal">
              <Smartphone className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-serif text-base font-bold text-brand sm:text-lg">
                手机桌面小组件
              </h2>
              <p className="truncate text-[11px] text-ink-500">
                实时同步最近阅读 · 大触控热区桌面一键直达
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label={previewNight ? '切换为浅色宣纸预览' : '切换为深色墨夜预览'}
              onClick={() => setPreviewNight((v) => !v)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-paper-line bg-paper-card px-2.5 py-1.5 text-[11px] font-medium text-ink-700 transition hover:border-brand/35 hover:text-brand"
            >
              {previewNight ? (
                <>
                  <Moon className="h-3.5 w-3.5 text-seal" aria-hidden="true" />
                  <span>墨夜预览</span>
                </>
              ) : (
                <>
                  <Sun className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                  <span>宣纸预览</span>
                </>
              )}
            </button>

            <button
              type="button"
              aria-label="关闭弹窗"
              onClick={onClose}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-ink-400 transition hover:bg-paper-soft hover:text-brand"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* 主体内容 */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4 scrollbar-thin sm:p-5">
          {/* 样式一：4×2 续读快捷卡 */}
          <section className="rounded-2xl border border-paper-line bg-paper-card/80 p-3.5 shadow-card sm:p-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-serif text-sm font-bold text-brand">
                    续读快捷卡（4×2 标准卡片）
                  </h3>
                  {status.cardCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#f2f9f6] px-2 py-0.5 text-[10px] font-semibold text-jade ring-1 ring-jade/20">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      已添加 {status.cardCount} 个
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-ink-500">
                  封面与章节进度实时更新，四大高频入口一屏大拇指盲点（下方预览可直接点击体验）
                </p>
              </div>
            </div>

            {/* 模拟手机桌面壁纸底座 */}
            <div
              className={`rounded-2xl p-3 transition-colors ${
                previewNight
                  ? 'bg-gradient-to-br from-[#0e131b] via-[#151d2a] to-[#0d1219]'
                  : 'bg-gradient-to-br from-[#ebe3d3] via-[#e4dac7] to-[#dad0bc]'
              }`}
            >
              {/* 1:1 还原 Android 4x2 小组件 */}
              <div
                className={`rounded-[22px] border p-2.5 shadow-float transition-colors ${
                  previewNight
                    ? 'border-[#2f3a4d] bg-[#171c26] text-[#eee9e0]'
                    : 'border-[#e4ddd0] bg-[#faf7f1] text-[#1c2330]'
                }`}
              >
                {/* 顶部续读大热区 */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => handlePreviewTap(previewBook ? 'continue' : 'search')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handlePreviewTap(previewBook ? 'continue' : 'search');
                    }
                  }}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-[14px] border p-2.5 transition active:scale-[0.99] ${
                    previewNight
                      ? 'border-[#2f3a4d] bg-[#202736] hover:border-[#3e4c64]'
                      : 'border-[#e4ddd0] bg-[#fffefa] hover:border-[#d1c7b5]'
                  }`}
                >
                  <div className="h-[62px] w-[46px] shrink-0 overflow-hidden rounded-md shadow-sm">
                    <BookCover
                      book={
                        previewBook || {
                          title: '墨铸阅读',
                          author: '书架',
                        }
                      }
                      compact
                      className="h-full w-full"
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded-[6px] px-1.5 py-0.5 text-[10px] font-bold ${
                          previewNight
                            ? 'bg-[#392322] text-[#f06e59]'
                            : 'bg-[#fbeae7] text-[#c24531]'
                        }`}
                      >
                        {previewBook ? '最近阅读' : '墨铸阅读'}
                      </span>
                      <span
                        className={`truncate text-[10px] ${
                          previewNight ? 'text-[#98a3b5]' : 'text-[#646e7d]'
                        }`}
                      >
                        {books.length > 0 ? `藏书 ${books.length} 部` : '书架空置'}
                      </span>
                    </div>

                    <div className="mt-1 truncate text-[14px] font-bold leading-snug">
                      {displayTitle}
                    </div>

                    <div
                      className={`mt-0.5 truncate text-[11px] ${
                        previewNight ? 'text-[#98a3b5]' : 'text-[#646e7d]'
                      }`}
                    >
                      {displaySubtitle}
                    </div>

                    <div
                      className={`mt-1.5 h-1 w-full overflow-hidden rounded-full ${
                        previewNight ? 'bg-[#2b3547]' : 'bg-[#e7dfcf]'
                      }`}
                    >
                      <div
                        className="h-full rounded-full bg-[#c24531] transition-all"
                        style={{ width: `${previewBook ? Math.max(4, featured.progressPct) : 0}%` }}
                      />
                    </div>
                  </div>

                  <span className="inline-flex min-h-[38px] shrink-0 items-center justify-center rounded-full bg-[#c24531] px-3.5 text-xs font-bold text-[#fffefa] shadow-sm">
                    {previewBook ? '继续' : '搜书'}
                  </span>
                </div>

                {/* 底部 4 枚大触控胶囊按钮 */}
                <div className="mt-2 grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'shelf', label: '书架', icon: BookMarked },
                      { id: 'search', label: '搜书', icon: Search },
                      { id: 'scraper', label: '抓书', icon: Compass },
                      { id: 'import', label: '导入', icon: FolderPlus },
                    ] as const
                  ).map((btn) => {
                    const Icon = btn.icon;
                    return (
                      <button
                        key={btn.id}
                        type="button"
                        onClick={() => handlePreviewTap(btn.id)}
                        className={`inline-flex min-h-[42px] items-center justify-center gap-1 rounded-[14px] border px-1.5 text-[11.5px] font-bold transition active:scale-95 ${
                          previewNight
                            ? 'border-[#2f3a4d] bg-[#252e3e] text-[#eee9e0] hover:bg-[#2e394d]'
                            : 'border-[#e4ddd0] bg-[#f2ece0] text-[#1c2330] hover:bg-[#e8e0cf]'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 opacity-85" aria-hidden="true" />
                        <span className="whitespace-nowrap">{btn.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => handlePin('card')}
              className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-xs font-semibold text-paper shadow-sm transition hover:bg-brand-hover active:scale-[0.99]"
            >
              <Pin className="h-4 w-4" aria-hidden="true" />
              <span>一键添加「续读快捷卡」到手机桌面</span>
            </button>
          </section>

          {/* 样式二：4×1 极简续读条 */}
          <section className="rounded-2xl border border-paper-line bg-paper-card/80 p-3.5 shadow-card sm:p-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-serif text-sm font-bold text-brand">
                    极简续读条（4×1 紧凑单行）
                  </h3>
                  {status.miniCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#f2f9f6] px-2 py-0.5 text-[10px] font-semibold text-jade ring-1 ring-jade/20">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      已添加 {status.miniCount} 个
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-ink-500">
                  仅占桌面单行高度，左点秒回上次章节，右设「续读 / 搜书 / 导入」独立大按钮
                </p>
              </div>
            </div>

            <div
              className={`rounded-2xl p-3 transition-colors ${
                previewNight
                  ? 'bg-gradient-to-br from-[#0e131b] via-[#151d2a] to-[#0d1219]'
                  : 'bg-gradient-to-br from-[#ebe3d3] via-[#e4dac7] to-[#dad0bc]'
              }`}
            >
              <div
                className={`flex items-center gap-2 rounded-[22px] border px-3 py-2 shadow-float transition-colors ${
                  previewNight
                    ? 'border-[#2f3a4d] bg-[#171c26] text-[#eee9e0]'
                    : 'border-[#e4ddd0] bg-[#faf7f1] text-[#1c2330]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handlePreviewTap(previewBook ? 'continue' : 'search')}
                  className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 text-left"
                >
                  <div className="h-[44px] w-[32px] shrink-0 overflow-hidden rounded shadow-sm">
                    <BookCover
                      book={
                        previewBook || {
                          title: '墨铸阅读',
                          author: '书架',
                        }
                      }
                      compact
                      className="h-full w-full"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-bold">{displayTitle}</div>
                    <div
                      className={`mt-0.5 truncate text-[10.5px] ${
                        previewNight ? 'text-[#98a3b5]' : 'text-[#646e7d]'
                      }`}
                    >
                      {miniSubtitle}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handlePreviewTap(previewBook ? 'continue' : 'search')}
                  className="inline-flex min-h-[38px] shrink-0 items-center justify-center rounded-full bg-[#c24531] px-3 text-[11.5px] font-bold text-[#fffefa] shadow-sm transition active:scale-95"
                >
                  {previewBook ? '续读' : '搜书'}
                </button>

                <button
                  type="button"
                  aria-label="桌面快捷全网搜书"
                  onClick={() => handlePreviewTap('search')}
                  className={`inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[13px] border transition active:scale-95 ${
                    previewNight
                      ? 'border-[#2f3a4d] bg-[#252e3e] text-[#d6cfc2]'
                      : 'border-[#e4ddd0] bg-[#f2ece0] text-[#283548]'
                  }`}
                >
                  <Search className="h-4 w-4" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  aria-label="桌面快捷导入书籍"
                  onClick={() => handlePreviewTap('import')}
                  className={`inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[13px] border transition active:scale-95 ${
                    previewNight
                      ? 'border-[#2f3a4d] bg-[#252e3e] text-[#d6cfc2]'
                      : 'border-[#e4ddd0] bg-[#f2ece0] text-[#283548]'
                  }`}
                >
                  <FolderPlus className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => handlePin('mini')}
              className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-brand/25 bg-paper-card px-4 py-2.5 text-xs font-semibold text-brand shadow-sm transition hover:border-brand/50 hover:bg-paper-soft active:scale-[0.99]"
            >
              <Pin className="h-4 w-4 text-seal" aria-hidden="true" />
              <span>一键添加「极简续读条」到手机桌面</span>
            </button>
          </section>

          {/* 手机系统手动添加与权限说明 */}
          <div className="rounded-2xl border border-paper-line/80 bg-paper-soft/55 px-4 py-3 text-[11.5px] leading-relaxed text-ink-600">
            <div className="font-semibold text-brand">添加小贴士（支持自由缩放与系统深色模式）</div>
            <ul className="mt-1 space-y-1 text-[11px] text-ink-500">
              <li>
                • <strong>一键添加未弹窗？</strong>部分国产系统（小米澎湃/MIUI、华为/荣耀、OPPO、vivo）需在系统应用设置中开启「<strong>桌面快捷方式</strong>」权限。
              </li>
              <li>
                • <strong>桌面手动添加：</strong>在手机主屏幕空白处<strong>长按或双指捏合</strong> → 点击「<strong>小组件 / 微件 / 窗口小工具</strong>」→ 找到「<strong>墨铸阅读</strong>」即可拖入桌面并自由拉动尺寸。
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
