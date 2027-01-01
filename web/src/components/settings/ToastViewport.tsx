import { useLayoutEffect, useRef, type RefObject } from 'react';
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
 * 仅移动聊天页有提示时监听输入栏。高度已含底部安全区，不再向根节点写样式。
 */
export function ToastViewport({ composerRef }: { composerRef?: RefObject<HTMLElement | null> | null }) {
  const t = useLabels();
  const toasts = useStore(toastStore, (state) => state.toasts);

  const stackRef = useRef<HTMLDivElement>(null);
  const visible = toasts.length > 0;
  useLayoutEffect(() => {
    const stack = stackRef.current;
    const composer = composerRef?.current;
    if (!visible || !stack || !composer) return;

    const update = (height: number) => {
      const value = `${Math.round(height)}px`;
      if (stack.style.getPropertyValue('--toast-clearance') !== value) {
        stack.style.setProperty('--toast-clearance', value);
      }
    };
    const measure = () => update(composer.offsetHeight);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(([entry]) => {
      if (entry) update(entry.borderBoxSize?.[0]?.blockSize ?? composer.offsetHeight);
    });
    if (observer) observer.observe(composer, { box: 'border-box' });
    else {
      measure();
      window.addEventListener('resize', measure);
    }
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener('resize', measure);
      stack.style.removeProperty('--toast-clearance');
    };
  }, [composerRef, visible]);

  if (!visible) return null;

  return (
    <div
      ref={stackRef}
      role="status"
      aria-live="polite"
      className="toast-viewport pointer-events-none fixed bottom-3 right-3 z-[130] flex w-[min(360px,calc(100vw-24px))] flex-col gap-2 max-[820px]:left-3 max-[820px]:right-3 max-[820px]:w-auto"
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
