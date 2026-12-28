import { useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';
import { renderInlineMarkdown } from '../../core/markdown';

/**
 * 统一的折叠行（思考 / 工具 / 系统日志都用它）。
 *
 * Orca 的规矩：收起态是一行紧凑条（icon 14 + 标题 13 + mono 摘要 11 + chevron），
 * 展开态统一在 1px 左边线内缩进——不再各带一套背景色。
 */
interface FoldBlockProps {
  icon: ReactNode;
  title: string;
  /** 收起时的单行摘要；给 `markdown` 时会渲染成行内 markdown（加粗等）。 */
  summary?: string;
  /** 摘要按 Markdown 渲染（思考过程用）。 */
  markdown?: boolean;
  /** 展开后的正文。 */
  children?: ReactNode;
  /** 标题右侧的状态文字（失败 / 耗时）。 */
  badge?: ReactNode;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  className?: string;
}

const SUMMARY_MAX_CHARS = 320;

export function FoldBlock({
  icon,
  title,
  summary,
  markdown = false,
  children,
  badge,
  defaultOpen = false,
  onToggle,
  className,
}: FoldBlockProps) {
  const [open, setOpen] = useState(defaultOpen);

  // 收起态只截取前段文本解析，避免超长思考在流式期间每帧全文重跑 marked + DOMPurify。
  const summaryPreview = useMemo(() => {
    if (open || !summary) return '';
    return summary.slice(0, SUMMARY_MAX_CHARS);
  }, [open, summary]);

  const summaryHtml = useMemo(() => {
    if (!summaryPreview || !markdown) return '';
    return summaryPreview
      .split(/\r?\n[ \t]*\r?\n+/)
      .map((part) => part.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map((part) => renderInlineMarkdown(part))
      .join(' ');
  }, [markdown, summaryPreview]);

  const plainSummary = useMemo(() => summaryPreview.replace(/\s+/g, ' ').trim(), [summaryPreview]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    onToggle?.(next);
  };

  return (
    <section className={cn('min-w-0', className)}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex h-8 w-full min-w-0 items-center gap-2 overflow-hidden rounded-sm px-1 text-left transition-colors hover:bg-card-muted"
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-fg-faint">
          {icon}
        </span>
        <span className="min-w-0 truncate text-sm text-fg-muted" title={title}>{title}</span>
        {!open && plainSummary ? (
          markdown && summaryHtml ? (
            <span
              className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-faint [&_strong]:font-semibold [&_strong]:text-fg-muted"
              dangerouslySetInnerHTML={{ __html: summaryHtml }}
            />
          ) : (
            <span className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-faint">
              {plainSummary}
            </span>
          )
        ) : null}
        {badge ? <span className="shrink-0">{badge}</span> : null}
        <ChevronRight
          size={13}
          aria-hidden
          className={cn('ml-auto shrink-0 text-fg-faint transition-transform', open && 'rotate-90')}
        />
      </button>
      {open && children ? (
        <div className="ml-1 mt-1 min-w-0 border-l border-line-strong pl-3 text-sm text-fg-muted">
          {children}
        </div>
      ) : null}
    </section>
  );
}
