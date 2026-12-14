import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '../../lib/cn';

/**
 * 分段标签（Radix Tabs）。
 *
 * 只做视觉：一行 26px 的胶囊，选中态靠 `--surface-muted` + 文字提亮，
 * 不用彩色下划线。设置页用它分四组，右侧工作区**不用**它（那只是静态标题条）。
 */
export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: TabsPrimitive.TabsListProps) {
  return (
    <TabsPrimitive.List
      className={cn('inline-flex items-center gap-1 rounded-sm bg-card-muted p-0.5', className)}
      {...props}
    />
  );
}

export function TabsTrigger({ className, ...props }: TabsPrimitive.TabsTriggerProps) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'inline-flex h-[26px] items-center justify-start gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 text-xs text-fg-muted transition-colors [&_svg]:shrink-0',
        'hover:text-fg data-[state=active]:bg-card data-[state=active]:text-fg data-[state=active]:shadow-[0_1px_0_rgb(0_0_0/0.25)]',
        // 移动端两列铺满：卡片本色和列表底色一样，选中态必须换成 `--surface-muted` 才有对比。
        'mobile:h-11 mobile:whitespace-normal mobile:border mobile:border-transparent mobile:px-2.5 mobile:text-left mobile:text-sm mobile:leading-4',
        'mobile:data-[state=active]:border-line',
        'mobile:data-[state=active]:bg-card-muted mobile:data-[state=active]:shadow-none',
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: TabsPrimitive.TabsContentProps) {
  return (
    <TabsPrimitive.Content
      className={cn('min-w-0 outline-none focus-visible:outline-none', className)}
      {...props}
    />
  );
}
