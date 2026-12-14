import { useStore } from 'zustand';
import { CircleCheck, CircleX, Info, X } from 'lucide-react';
import { dismissToast, toastStore, type ToastTone } from '../../core/toastStore';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';

const TONE_ICON: Record<ToastTone, typeof Info> = {
  success: CircleCheck,
  error: CircleX,
  info: Info,
};

const TONE_COLOR: Record<ToastTone, string> = {
  success: 'text-[var(--state-done)]',
  error: 'text-[var(--state-error)]',
  info: 'text-fg-muted',
};

/**
 * 结果提示（删除 / 重命名的成功与失败）。
 *
 * 自动消失的计时器在 `core/toastStore` 里，这里只负责渲染。
 * 移动端抬到输入条**上方**：`--composer-height` 由 Composer 用 ResizeObserver 维护，
 * 设置页没有 Composer（变量被清掉）时自然落回底部安全区。
 */
export function ToastViewport() {
  const t = useLabels();
  const toasts = useStore(toastStore, (state) => state.toasts);

  if (!toasts.length) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-3 right-3 z-[130] flex w-[min(360px,calc(100vw-24px))] flex-col gap-2 max-[820px]:bottom-[calc(env(safe-area-inset-bottom)+var(--composer-height,0px)+8px)] max-[820px]:left-3 max-[820px]:right-3 max-[820px]:w-auto"
    >
      {toasts.map((toast) => {
        const Icon = TONE_ICON[toast.tone];
        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-2 rounded-card border border-line bg-card px-3 py-2 shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6)]"
          >
            <Icon size={15} className={cn('mt-0.5 shrink-0', TONE_COLOR[toast.tone])} />
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-fg">{toast.message}</p>
            <button
              type="button"
              aria-label={t.dismissToast}
              onClick={() => dismissToast(toast.id)}
              className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-card-muted hover:text-fg"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
