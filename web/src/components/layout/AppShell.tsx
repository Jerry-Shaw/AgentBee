import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface AppShellProps {
  mobile: boolean;
  sidebar?: ReactNode;
  header: ReactNode;
  children: ReactNode;
  /** 右侧工作区（6px 分隔条 + 浮起卡片），只在桌面出现。 */
  pane?: ReactNode;
}

/**
 * 外壳骨架。
 *
 * 桌面：`--bg` 底 + 6px gutter + 浮起的圆角 10px 主卡片（Orca 的基本形）。
 * 主卡片与右侧工作区在同一行，中间也留 6px——侧栏、主卡片、工作区卡片三块之间
 * 看起来是同一套空隙，而不是"两栏拼贴"。
 *
 * 移动：贴边全屏，高度锁在 `--app-height`（visualViewport 给的可用高度，软键盘弹出时同步收缩），
 *      顶部偏移用 `--app-offset-top`，这两个变量由 `core/viewport.ts` 维护。
 */
export function AppShell({ mobile, sidebar, header, children, pane }: AppShellProps) {
  if (mobile) {
    return (
      <div
        className="mobile-shell fixed inset-x-0 top-[var(--app-offset-top,0px)] flex min-h-0 min-w-0 flex-col overflow-hidden overscroll-none bg-card"
        style={{ height: 'var(--app-height, 100dvh)' }}
      >
        {header}
        {children}
      </div>
    );
  }

  return (
    <div className={cn('flex h-full w-full gap-1.5 bg-shell p-1.5')}>
      {sidebar}
      <div className="flex min-w-0 flex-1 gap-1.5">
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card border border-line bg-card">
          {header}
          {children}
        </main>
        {pane}
      </div>
    </div>
  );
}
