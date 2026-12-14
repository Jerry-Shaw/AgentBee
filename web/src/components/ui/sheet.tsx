import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { DialogOverlay, DialogPortal } from './dialog';

/**
 * 抽屉（移动端会话 / 专家面板）。
 *
 * 基于 Radix Dialog：遮罩点按关闭、Esc 关闭、打开时背景锁滚动、焦点被困在抽屉里。
 *
 * 坐标系与 `AppShell` 的移动端分支**完全一致**（`--app-offset-top` + `--app-height`）：
 * 否则软键盘弹出时抽屉还按 100dvh 铺满，底部会被顶出可视区。
 * 行高与触摸目标由使用方保证 ≥44px（见 SessionList 的 mobile 分支）。
 */
export type SheetSide = 'left' | 'right';

interface SheetContentProps extends DialogPrimitive.DialogContentProps {
  side?: SheetSide;
  title: string;
  /** 标题右侧的操作区（例如「新建会话」）。 */
  action?: React.ReactNode;
}

export function SheetContent({
  className,
  children,
  side = 'left',
  title,
  action,
  ...props
}: SheetContentProps) {
  const t = useLabels();
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        className={cn(
          'fixed top-[var(--app-offset-top,0px)] z-[121] flex w-[min(86vw,320px)] flex-col border-line bg-card text-fg',
          side === 'left' ? 'left-0 border-r' : 'right-0 border-l',
          'pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]',
          className,
        )}
        style={{ height: 'var(--app-height, 100dvh)' }}
        {...props}
      >
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line pl-3 pr-1.5">
          <DialogPrimitive.Title className="truncate text-sm font-medium text-fg">
            {title}
          </DialogPrimitive.Title>
          <div className="flex items-center gap-1">
            {action}
            <DialogPrimitive.Close
              aria-label={t.closeSheet}
              className="inline-flex size-11 items-center justify-center rounded-sm text-fg-muted transition-colors hover:bg-card-muted hover:text-fg"
            >
              <X size={16} />
            </DialogPrimitive.Close>
          </div>
        </div>
        {/*
          flex 容器而不是普通滚动块：子面板（专家会话、文件预览的 iframe）
          自己要 flex-1 撑满高度，这里必须先给一个「有确定高度 + min-h-0」的父级。
          内容超长由子面板内部的滚动区负责，外层只做裁剪，避免出现两层滚动条。
        */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {children}
        </div>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
