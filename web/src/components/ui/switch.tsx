import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '../../lib/cn';

/**
 * 开关（Radix Switch）。
 *
 * 打开态用反色 `--primary`，不是绿色：绿色在这个界面里只代表「连接正常 / 完成」，
 * 一个设置开关不该借用状态色。移动端放大到 44px 命中区。
 */
export function Switch({ className, ...props }: SwitchPrimitive.SwitchProps) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        'relative inline-flex h-5 w-8 shrink-0 items-center rounded-full border border-line transition-colors',
        'bg-card-muted data-[state=checked]:border-primary data-[state=checked]:bg-primary',
        'disabled:opacity-50 mobile:h-6 mobile:w-10',
        'mobile:after:absolute mobile:after:inset-y-[-11px] mobile:after:inset-x-[-3px]',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'block size-3.5 rounded-full bg-fg-faint transition-transform',
          'translate-x-[2px] data-[state=checked]:translate-x-[14px] data-[state=checked]:bg-primary-fg',
          'mobile:size-4 mobile:translate-x-[3px] mobile:data-[state=checked]:translate-x-[19px]',
        )}
      />
    </SwitchPrimitive.Root>
  );
}
