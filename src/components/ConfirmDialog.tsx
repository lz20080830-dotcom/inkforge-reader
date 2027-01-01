import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, X } from 'lucide-react';

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'brand';
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'danger',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 p-0 backdrop-blur-[1.5px] sm:items-center sm:p-4"
      onClick={onCancel}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="inkforge-confirm-title"
        aria-describedby="inkforge-confirm-desc"
        onClick={(e) => e.stopPropagation()}
        className="animate-slide-up safe-bottom w-full max-w-sm rounded-t-3xl border border-paper-line bg-[#fffefa] p-5 text-ink-900 shadow-float sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                tone === 'danger' ? 'bg-seal-soft text-seal' : 'bg-brand-soft text-brand'
              }`}
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </span>
            <h3
              id="inkforge-confirm-title"
              className="font-serif text-base font-bold text-brand"
            >
              {title}
            </h3>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={onCancel}
            className="rounded-lg p-1 text-ink-400 transition hover:bg-paper-soft hover:text-brand"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p
          id="inkforge-confirm-desc"
          className="mt-3 text-xs leading-relaxed text-ink-600 sm:text-[13px]"
        >
          {message}
        </p>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-paper-line bg-paper-card px-4 py-2 text-xs font-medium text-ink-600 transition hover:bg-paper-soft"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-xl px-4 py-2 text-xs font-medium text-white shadow-sm transition ${
              tone === 'danger'
                ? 'bg-seal hover:bg-seal-hover'
                : 'bg-brand hover:bg-brand-hover'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
