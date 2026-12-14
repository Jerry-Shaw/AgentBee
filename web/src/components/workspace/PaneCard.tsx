import { forwardRef, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * 右侧浮起的工作区卡片。
 *
 * 和主聊天区**同一套材质**：`rounded-card border border-line bg-card`。
 * 顶部是 36px 的**静态**标题条——只有图标、标题、mono 副标题和操作按钮，
 * 不做 Tab（后端没有多面板的概念，画多标签就是假 UI）。
 */
export const PaneCard = forwardRef<HTMLElement, {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}>(function PaneCard({ icon, title, subtitle, actions, children, className, style }, ref) {
  return (
    <aside
      ref={ref}
      style={style}
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-card border border-line bg-card',
        className,
      )}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line pl-2.5 pr-1">
        {icon ? <span className="shrink-0 text-fg-muted">{icon}</span> : null}
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <strong className="truncate text-[13px] font-medium text-fg" title={title}>{title}</strong>
          {subtitle ? (
            <span className="truncate font-mono text-3xs tabular-nums text-fg-faint" title={subtitle}>
              {subtitle}
            </span>
          ) : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </aside>
  );
});
