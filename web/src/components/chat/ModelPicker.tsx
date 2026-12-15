import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Cpu } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';

/**
 * 模型选择器：26px 的 mono Pill（移动端 44px 高 / 16px 字号，避免 iOS 聚焦缩放）。
 *
 * 用 Radix Popover 而不是原生 select：原生 select 在暗色下没法把每一项做成
 * 等宽字体 + 勾选态，而且移动端会弹系统菜单把输入框顶飞。
 */
interface ModelPickerProps {
  models: string[];
  value: string;
  disabled?: boolean;
  mobile?: boolean;
  onSelect: (modelName: string) => void;
}

export function ModelPicker({ models, value, disabled = false, mobile = false, onSelect }: ModelPickerProps) {
  const t = useLabels();
  const [open, setOpen] = useState(false);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        disabled={disabled}
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-line bg-card px-2 text-fg-muted transition-colors',
          'hover:bg-card-muted hover:text-fg disabled:opacity-45',
          mobile ? 'h-9 min-w-0 max-w-[10rem] text-[calc(var(--text-lg)*0.82)]' : 'h-[26px] max-w-[14rem] text-2xs',
          'font-mono',
        )}
        title={value || t.noModelsAvailable}
      >
        <Cpu size={12} className="shrink-0" />
        <span className="truncate">{value || t.modelName}</span>
        <ChevronDown size={12} className="shrink-0 opacity-70" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={6}
          className="z-[140] max-h-[280px] w-[min(320px,calc(100vw-24px))] overflow-y-auto rounded-card border border-line bg-card p-1 shadow-[0_18px_48px_-8px_rgba(0,0,0,0.65)]"
        >
          {models.length ? (
            models.map((model) => (
              <button
                key={model}
                type="button"
                onClick={() => {
                  onSelect(model);
                  setOpen(false);
                }}
                className="flex min-h-8 w-full items-center gap-2 rounded-sm px-2 py-1 text-left font-mono text-2xs text-fg-muted hover:bg-card-muted hover:text-fg max-[820px]:min-h-11 max-[820px]:text-lg"
              >
                <span className="min-w-0 flex-1 truncate">{model}</span>
                {model === value ? <Check size={13} className="shrink-0 text-fg" /> : null}
              </button>
            ))
          ) : (
            <p className="px-2 py-3 text-2xs text-fg-faint">{t.noModelsAvailable}</p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
