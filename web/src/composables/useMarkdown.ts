import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.use({
  gfm: true,
  breaks: false,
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
});

export function useMarkdown() {
  function renderMarkdown(markdown: string, breaks = false): string {
    return DOMPurify.sanitize(marked.parse(markdown || '', { async: false, breaks }));
  }

  function renderInlineMarkdown(markdown: string): string {
    return DOMPurify.sanitize(marked.parseInline(markdown || '', { async: false }), {
      FORBID_TAGS: ['a', 'img', 'button', 'input'],
    });
  }

  return { renderMarkdown, renderInlineMarkdown };
}
