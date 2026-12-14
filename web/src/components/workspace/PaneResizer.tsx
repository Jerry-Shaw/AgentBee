import { useRef } from 'react';
import { cn } from '../../lib/cn';
import { clampPaneWidth } from '../../lib/paneWidth';

/**
 * 面板分隔条。
 *
 * 视觉只有 6px（和 shell 的 gutter 一样宽，看起来就是卡片之间的空隙），
 * 但指针命中区左右各多出 3px（合计 12px），鼠标不用瞄得很准。
 * 键盘：←/→ 每次 24px，Home/End 直接到边界。
 */
export function PaneResizer({
  value,
  label,
  onResize,
  onCommit,
}: {
  value: number;
  label: string;
  onResize: (width: number) => void;
  onCommit: (width: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  /** 最后一次落地（并已 clamp）的宽度：pointerup 提交它，而不是可能过期一帧的 prop。 */
  const appliedRef = useRef(value);

  /** 边界按「主卡片 + 分隔条 + 面板」这一行的实际宽度算。 */
  function rowWidth(): number {
    return ref.current?.parentElement?.clientWidth || window.innerWidth;
  }

  function apply(next: number) {
    const clamped = clampPaneWidth(next, rowWidth());
    appliedRef.current = clamped;
    onResize(clamped);
  }

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuetext={`${Math.round(value)}px`}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: value };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        apply(drag.startWidth + drag.startX - event.clientX);
      }}
      onPointerUp={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragRef.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onCommit(appliedRef.current);
      }}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onKeyDown={(event) => {
        const steps: Record<string, number> = { ArrowLeft: 24, ArrowRight: -24 };
        let next: number;
        if (event.key in steps) next = value + steps[event.key];
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = Number.MAX_SAFE_INTEGER;
        else return;
        event.preventDefault();
        // 先算出新值再同时通知：`onCommit(value)` 会把旧宽度写进存储，刷新后又缩回一格。
        const clamped = clampPaneWidth(next, rowWidth());
        onResize(clamped);
        onCommit(clamped);
      }}
      className={cn(
        'group relative w-1.5 shrink-0 cursor-col-resize touch-none select-none',
        'outline-none focus-visible:outline-none',
      )}
      data-testid="pane-resizer"
    >
      {/* 命中区：12px 宽，居中压在这 6px 上。 */}
      <span aria-hidden className="absolute inset-y-0 left-1/2 w-3 -translate-x-1/2" />
      <span
        aria-hidden
        className="absolute inset-y-2 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors group-hover:bg-line-strong group-focus-visible:bg-line-strong"
      />
      <svg aria-hidden="true" viewBox="0 0 16 24" width="16" height="24"
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-fg-faint transition-colors group-hover:text-fg group-focus-visible:text-fg"
        fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 9l-3 3 3 3M12 9l3 3-3 3M8 3v18" />
      </svg>
    </div>
  );
}
