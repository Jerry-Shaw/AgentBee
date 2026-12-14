import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** shadcn/ui 的标准合并：允许调用方覆盖组件自带的类名，而不是两头打架。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
