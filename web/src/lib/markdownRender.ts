import { renderMarkdown } from '../core/markdown';
import type { Messages } from '../core/i18n';

/**
 * Markdown → 安全 HTML，外加两件 shadcn 不会帮你做的事：
 * 1. 代码块包一层 `.markdown-code-block` 并塞一个复制按钮（事件委托处理点击）；
 * 2. 宽表格包一层 `.markdown-table-scroll`，横向滚动条留在容器上而不是整页。
 *
 * 这两层包裹**必须保留**：`ChatMessage` 靠它们定位 `scrollLeft`，
 * 流式重渲染时把读者正在看的列位置还原回去（见 `usePreservedScrollLeft`）。
 */
export function buildMarkdownHtml(
  markdown: string,
  labels: Messages,
  options?: { escapeRawHtml?: boolean },
): string {
  const html = renderMarkdown(markdown, false, options);
  if (!/<(?:pre|table)\b/i.test(html)) return html;

  const container = document.createElement('div');
  container.innerHTML = html;

  container.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('markdown-code-block')) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-code-block';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'markdown-code-copy';
    button.title = labels.copyMessage;
    button.setAttribute('aria-label', labels.copyMessage);
    button.dataset.copyLabel = labels.copyMessage;
    button.dataset.copiedLabel = labels.copied;
    button.innerHTML = '<svg class="copy-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg><svg class="check-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m20 6-11 11-5-5"></path></svg>';

    pre.replaceWith(wrapper);
    wrapper.appendChild(button);
    wrapper.appendChild(pre);
    pre.tabIndex = 0;
    pre.setAttribute('role', 'region');
    pre.setAttribute('aria-label', labels.scrollableCode);
  });

  container.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('markdown-table-scroll')) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-table-scroll';
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', labels.scrollableTable);
    table.replaceWith(wrapper);
    wrapper.appendChild(table);

    // 单元格里的正文单独包一层，才能在不挤压表格宽度的前提下让长文换行。
    Array.from(table.rows).forEach((row) => {
      Array.from(row.cells).forEach((cell) => {
        const content = document.createElement('div');
        content.className = 'markdown-table-cell';
        while (cell.firstChild) content.appendChild(cell.firstChild);
        cell.appendChild(content);
      });
    });
  });

  return container.innerHTML;
}

const UNSAFE_STREAMING_BLOCK = /^(\s|[-*+]\s|\d+[.)]\s|\||\$\$)/;

/**
 * 把正在流式输出的 Markdown 切成「稳定段 + 尾巴」。
 *
 * 流式过程中最后一段可能是半截列表 / 表格 / 代码围栏，整段重排会让画面跳动。
 * 这里在最后一个**安全边界**（空行后面不是列表、表格、公式行）处切开：
 * 前段照常渲染并保持 DOM 稳定，尾巴单独渲染成一个块。
 */
export function splitStreamingMarkdown(markdown: string): { stable: string; tail: string } {
  if (!markdown) return { stable: '', tail: '' };

  const lineBreak = markdown.includes('\r\n') ? '\r\n' : '\n';
  const lines = markdown.split(/\r?\n/);
  let fence: { marker: string; size: number } | null = null;
  let splitLine = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const size = fenceMatch[1].length;
      if (!fence) fence = { marker, size };
      else if (marker === fence.marker && size >= fence.size) fence = null;
      continue;
    }
    if (fence || line.trim() !== '') continue;

    let next = index + 1;
    while (next < lines.length && lines[next].trim() === '') next += 1;
    if (next < lines.length && !UNSAFE_STREAMING_BLOCK.test(lines[next])) {
      splitLine = next;
    }
  }

  if (splitLine <= 0) return { stable: '', tail: markdown };
  return {
    stable: lines.slice(0, splitLine).join(lineBreak),
    tail: lines.slice(splitLine).join(lineBreak),
  };
}

/** 流式重渲染会整体替换 v-html：横向滚动位置得自己记、自己还原。 */
const SCROLLABLE_MARKDOWN = '.markdown-table-scroll, .markdown-code-block > pre';

export function readHorizontalScroll(container: HTMLElement | null): number[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>(SCROLLABLE_MARKDOWN),
    (element) => element.scrollLeft,
  );
}

export function restoreHorizontalScroll(container: HTMLElement | null, positions: number[]): void {
  if (!container || !positions.length) return;
  container.querySelectorAll<HTMLElement>(SCROLLABLE_MARKDOWN).forEach((element, index) => {
    const scrollLeft = positions[index];
    if (scrollLeft > 0) element.scrollLeft = scrollLeft;
  });
}
