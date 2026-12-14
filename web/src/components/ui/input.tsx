import * as React from 'react';
import { cn } from '../../lib/cn';

/**
 * 输入框。移动端字号强制 16px：iOS Safari 聚焦 <16px 的输入框会自动放大页面，
 * 这是旧版踩过并写进不变量的坑（见计划第 2 节第 8 条）。
 */
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'h-9 w-full rounded-sm border border-line bg-card-muted px-2.5 text-md text-fg outline-none',
        'placeholder:text-fg-faint focus:border-line-strong',
        'mobile:h-11 mobile:text-lg',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';
