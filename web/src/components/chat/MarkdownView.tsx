import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useLabels } from '../../lib/useLabels';
import {
  buildMarkdownHtml,
  readHorizontalScroll,
  restoreHorizontalScroll,
  splitStreamingMarkdown,
} from '../../lib/markdownRender';

/**
 * Markdown 正文。
 *
 * 两个细节必须保留：
 * 1. 流式输出时切成「稳定段 + 尾巴」两段渲染，避免半截列表/围栏整段重排；
 * 2. 重渲染后把 `.markdown-table-scroll` / `<pre>` 的 `scrollLeft` 还原，
 *    否则读者正看着第 6 列，来一个字就被弹回第 1 列。
 */
interface MarkdownViewProps {
  text: string;
  /** 正在流式输出：启用「稳定段 + 尾巴」切分。 */
  streaming?: boolean;
  /** 转义正文里的原始 HTML 标签（如思考文本中的 `<dir>` / `<div>`），代码块不受影响。 */
  escapeRawHtml?: boolean;
  /** 收窄的正文（历史消息、子专家）也用同一套渲染。 */
  className?: string;
}

export const MarkdownView = memo(function MarkdownView({
  text,
  streaming = false,
  escapeRawHtml = false,
  className,
}: MarkdownViewProps) {
  const t = useLabels();
  const bodyRef = useRef<HTMLDivElement>(null);
  const positionsRef = useRef<number[]>([]);

  const { stable, tail } = useMemo(() => {
    const options = escapeRawHtml ? { escapeRawHtml: true } : undefined;
    if (!streaming) return { stable: buildMarkdownHtml(text, t, options), tail: '' };
    const split = splitStreamingMarkdown(text);
    return {
      stable: split.stable ? buildMarkdownHtml(split.stable, t, options) : '',
      tail: split.tail ? buildMarkdownHtml(split.tail, t, options) : '',
    };
  }, [escapeRawHtml, streaming, text, t]);

  // 用户滚动时记位置（捕获阶段，容器内部的滚动也能收到）。
  useEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const onScroll = () => {
      positionsRef.current = readHorizontalScroll(element);
    };
    element.addEventListener('scroll', onScroll, true);
    return () => element.removeEventListener('scroll', onScroll, true);
  }, []);

  // DOM 已被替换，这里把刚才记下的横向位置贴回去（DOM 更新后、绘制前）。
  useLayoutEffect(() => {
    restoreHorizontalScroll(bodyRef.current, positionsRef.current);
  }, [stable, tail]);

  const onCopyClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLButtonElement>('.markdown-code-copy');
    if (!button) return;

    const block = button.closest<HTMLElement>('.markdown-code-block');
    const code = block?.querySelector<HTMLElement>('pre code') || block?.querySelector<HTMLElement>('pre');
    const value = (code?.textContent || '').trim();
    if (!value) return;

    void copyText(value);
    const copyLabel = button.dataset.copyLabel || t.copyMessage;
    const copiedLabel = button.dataset.copiedLabel || t.copied;
    button.classList.add('copied');
    button.title = copiedLabel;
    window.setTimeout(() => {
      button.classList.remove('copied');
      button.title = copyLabel;
    }, 1200);
  };

  return (
    <div
      ref={bodyRef}
      className={`markdown-body ${className || ''}`}
      onClick={onCopyClick}
    >
      {stable ? <div dangerouslySetInnerHTML={{ __html: stable }} /> : null}
      {tail ? <div dangerouslySetInnerHTML={{ __html: tail }} /> : null}
    </div>
  );
});

/** 复制到剪贴板；受限环境（file:// / 无权限）退回 textarea + execCommand。 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 继续走兜底。
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}
