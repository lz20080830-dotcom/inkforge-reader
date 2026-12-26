import { createPortal } from 'react-dom';
import { RotateCcw, X } from 'lucide-react';
import { DEFAULT_SCRAPE_SETTINGS } from '../lib/scrapeSettings';

interface ResetScrapeSettingsModalProps {
  onCancel: () => void;
  onConfirm: () => void;
}

export function ResetScrapeSettingsModal({ onCancel, onConfirm }: ResetScrapeSettingsModalProps) {
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/35 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
      onClick={onCancel}
    >
      <div
        className="animate-slide-up safe-bottom w-full max-w-sm rounded-t-3xl border border-paper-line bg-[#fffefa] p-5 shadow-float sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-seal-soft text-seal">
              <RotateCcw className="h-4 w-4" />
            </span>
            <h3 className="font-serif text-base font-bold text-brand">还原初始设置</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-ink-400 transition hover:bg-paper-soft hover:text-brand"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-ink-600">
          确定将抓书与搜书参数全部恢复为默认值吗？当前正在进行的后台任务会立即按新参数运行：
        </p>

        <ul className="mt-3 space-y-1.5 rounded-xl border border-paper-line bg-paper/70 px-3.5 py-3 text-xs text-ink-700">
          <li>
            • 抓书速度：<strong className="font-mono text-brand">{DEFAULT_SCRAPE_SETTINGS.concurrency} 线程</strong> · 间隔{' '}
            <strong className="font-mono text-brand">{DEFAULT_SCRAPE_SETTINGS.delayMs} ms</strong>
          </li>
          <li>
            • 后台排队：同时下载 <strong className="font-mono text-brand">{DEFAULT_SCRAPE_SETTINGS.maxConcurrentBooks} 本</strong>
          </li>
          <li>
            • 搜书设置：<strong className="font-mono text-brand">{DEFAULT_SCRAPE_SETTINGS.searchConcurrency} 线程</strong> · 间隔{' '}
            <strong className="font-mono text-brand">{DEFAULT_SCRAPE_SETTINGS.searchDelayMs} ms</strong> · 自动连续搜索全部书源
          </li>
          <li>• 识别选项：自动编码 · 自动识别类型 · 封面 / 章号整理 / 净化均开启</li>
        </ul>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-paper-line px-4 py-2 text-xs font-medium text-ink-600 transition hover:bg-paper-soft"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-xl bg-seal px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-seal-hover"
          >
            确认还原
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
