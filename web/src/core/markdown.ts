import DOMPurify from 'dompurify';
import { Marked, type MarkedExtension } from 'marked';

/**
 * Markdown 渲染。**框架无关**：不 import vue / react，视图层直接调这两个函数。
 *
 * 用独立的 `Marked` 实例而不是 `marked.use()` 改全局：旧 Vue 版还在用全局实例，
 * 两代代码在同一个进程里同时存在时（迁移期）不会互相把 cjkStrong 扩展注册两遍。
 */
const cjkStrongExtension: MarkedExtension = {
  extensions: [{
    name: 'cjkStrong',
    level: 'inline',
    start(src) {
      // Only interrupt plain text at an exact pair, not *** or longer runs.
      const match = /(?<![\\*])\*\*(?!\*)/.exec(src);
      return match?.index;
    },
    tokenizer(src) {
      // Keep nested emphasis, escapes, code, HTML and multiline spans on the
      // standard parser path. Unclosed streaming fragments remain plain text.
      const match = /^\*\*(?!\*)([^*`\\<>\r\n]+)\*\*(?!\*)/.exec(src);
      if (!match) return;
      const text = match[1];
      if (!text || /^\s|\s$/u.test(text)) return;
      if (!/\p{Script=Han}/u.test(text)) return;
      // Narrow compatibility for Chinese prose with punctuation at a bold
      // boundary, which CommonMark may otherwise leave as literal asterisks.
      if (!/^\p{P}|\p{P}$/u.test(text)) return;
      return {
        type: 'cjkStrong',
        raw: match[0],
        text,
        tokens: this.lexer.inlineTokens(text),
      };
    },
    renderer(token) {
      return `<strong>${this.parser.parseInline(token.tokens || [])}</strong>`;
    },
  }],
};

const marked = new Marked();
marked.setOptions({ gfm: true, breaks: false });
marked.use(cjkStrongExtension);

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const escapeRawHtmlExtension: MarkedExtension = {
  extensions: [{
    name: 'escapeRawHtml',
    level: 'inline',
    start(src) {
      const idx = src.indexOf('<');
      return idx >= 0 ? idx : undefined;
    },
    tokenizer(src) {
      // 匹配单行 HTML 标签/注释（如 <dir>、</dir>、<br/>、<a href="...">），不吞普通 "< 5" 比较。
      const match = /^<!--[\s\S]*?-->|^<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/.exec(src);
      if (!match) return;
      return {
        type: 'escapeRawHtml',
        raw: match[0],
        text: match[0],
      };
    },
    renderer(token) {
      return escapeHtml(String(token.text || ''));
    },
  }],
};

// 摘要专用实例：把原文里的 <dir>/<p>/<br> 等原生 HTML 当作普通文本转义，
// 避免块级标签混进单行摘要按钮后撑破 h-8 布局。
const inlineMarked = new Marked();
inlineMarked.setOptions({ gfm: true, breaks: false });
inlineMarked.use(cjkStrongExtension);
inlineMarked.use(escapeRawHtmlExtension);
inlineMarked.use({
  renderer: {
    html(token) {
      return escapeHtml(token.text);
    },
  },
});

// 展开思考专用实例：保留 Markdown 结构与代码块，仅把正文里的原始 HTML 标签转义为字面文本。
const plainHtmlMarked = new Marked();
plainHtmlMarked.setOptions({ gfm: true, breaks: false });
plainHtmlMarked.use(cjkStrongExtension);
plainHtmlMarked.use(escapeRawHtmlExtension);
plainHtmlMarked.use({
  renderer: {
    html(token) {
      return token.block ? `<p>${escapeHtml(token.text.trim())}</p>\n` : escapeHtml(token.text);
    },
  },
});

const INLINE_ALLOWED_TAGS = ['strong', 'em', 'b', 'i', 'code', 'del', 's', 'mark', 'sup', 'sub'];

export function renderMarkdown(
  markdown: string,
  breaks = false,
  options?: { escapeRawHtml?: boolean },
): string {
  const parser = options?.escapeRawHtml ? plainHtmlMarked : marked;
  return DOMPurify.sanitize(parser.parse(markdown || '', { async: false, breaks }));
}

export function renderInlineMarkdown(markdown: string): string {
  return DOMPurify.sanitize(inlineMarked.parseInline(markdown || '', { async: false }), {
    ALLOWED_TAGS: INLINE_ALLOWED_TAGS,
    ALLOWED_ATTR: [],
  });
}
