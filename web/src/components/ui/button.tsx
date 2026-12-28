import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

/**
 * 按钮基元。
 *
 * `default` 是**反色**按钮（暗色近白底 / 亮色近黑底）：这是 Orca 的规矩，
 * 主操作靠对比度而不是靠彩色。状态的黄/橙/绿只出现在圆点和文字上。
 */
const buttonVariants = cva(
  // Jerry (95620e6): 增加 active:scale-[0.97] 按压缩放与按压色阶反馈。
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm font-medium transition-colors duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-fg hover:opacity-90 active:opacity-80',
        secondary: 'bg-card-muted text-fg hover:bg-card-active active:bg-card-active',
        outline: 'border border-line bg-transparent text-fg hover:bg-card-muted active:bg-card-active',
        ghost: 'bg-transparent text-fg-muted hover:bg-card-muted hover:text-fg active:bg-card-active',
        danger: 'bg-transparent text-[var(--state-error)] hover:bg-[color-mix(in_srgb,var(--state-error)_14%,transparent)] active:bg-[color-mix(in_srgb,var(--state-error)_20%,transparent)]',
      },
      size: {
        sm: 'h-7 px-2.5 text-xs',
        md: 'h-8 px-3 text-sm',
        lg: 'h-9 px-4 text-sm mobile:h-11 mobile:px-3',
        icon: 'size-7 rounded-sm',
        'icon-lg': 'size-8 rounded-sm',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type = 'button', ...props }, ref) => {
    const Component = asChild ? Slot : 'button';
    return (
      <Component
        ref={ref}
        type={asChild ? undefined : type}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';
