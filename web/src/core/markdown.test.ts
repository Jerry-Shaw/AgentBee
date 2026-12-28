import { describe, expect, it, vi } from 'vitest';

const sanitizeSpy = vi.fn((html: string, _options?: unknown) => html);

vi.mock('dompurify', () => ({
  default: {
    sanitize: (html: string, options?: unknown) => sanitizeSpy(html, options),
  },
}));

import { renderInlineMarkdown, renderMarkdown } from './markdown';

describe('renderInlineMarkdown', () => {
  it('escapes raw block and void HTML tags so they stay literal text in single-line summaries', () => {
    sanitizeSpy.mockClear();
    const html = renderInlineMarkdown('Cannot create temp file in <dir>, tried <p>para</p><br><div>box</div><ul><li>item</li></ul>');
    expect(html).not.toMatch(/<(?:dir|p|br|div|ul|li)\b/i);
    expect(html).toContain('&lt;dir&gt;');
    expect(html).toContain('&lt;p&gt;');
    expect(html).toContain('&lt;br&gt;');
    expect(html).toContain('&lt;div&gt;');
    expect(html).toContain('&lt;ul&gt;');
    expect(html).toContain('&lt;li&gt;');
    expect(sanitizeSpy).toHaveBeenCalledWith(expect.any(String), {
      ALLOWED_TAGS: ['strong', 'em', 'b', 'i', 'code', 'del', 's', 'mark', 'sup', 'sub'],
      ALLOWED_ATTR: [],
    });
  });

  it('preserves inline markdown formatting, inline code, and Chinese cjkStrong', () => {
    const html = renderInlineMarkdown('**重要：** 检查 `<dir>` 与 `tempnam` 和 *slope*');
    expect(html).toContain('<strong>重要：</strong>');
    expect(html).toContain('<code>&lt;dir&gt;</code>');
    expect(html).toContain('<code>tempnam</code>');
    expect(html).toContain('<em>slope</em>');
  });

  it('does not swallow plain comparison operators and escapes unsafe tags before DOMPurify', () => {
    const comparison = renderInlineMarkdown('a < 5 and b > 3');
    expect(comparison).toContain('&lt; 5');
    expect(comparison).toContain('&gt; 3');

    const unsafe = renderInlineMarkdown('<script>alert(1)</script><a href="https://x.test">link</a><img src="x" onerror="alert(1)">');
    expect(unsafe).not.toMatch(/<(?:script|a|img)\b/i);
    expect(unsafe).toContain('&lt;script&gt;');
    expect(unsafe).toContain('&lt;a href=');
    expect(unsafe).toContain('&lt;img src=');
  });
});

describe('renderMarkdown with escapeRawHtml', () => {
  it('keeps inline <dir> literal in one paragraph and escapes standalone block tags', () => {
    const input = [
      'tempnam returns "Cannot create temp file in <dir>" without a reason.',
      '',
      '<p>block</p>',
      '<br>',
      '<div>box</div>',
    ].join('\n');
    const html = renderMarkdown(input, false, { escapeRawHtml: true });
    expect(html).toContain('<p>tempnam returns &quot;Cannot create temp file in &lt;dir&gt;&quot; without a reason.</p>');
    expect(html).not.toMatch(/<(?:dir|br|div)\b/i);
    expect(html).toContain('&lt;p&gt;block&lt;/p&gt;');
    expect(html).toContain('&lt;br&gt;');
    expect(html).toContain('&lt;div&gt;box&lt;/div&gt;');
  });

  it('does not double-escape code spans or fenced code blocks', () => {
    const input = 'Use `<dir>` here:\n\n```php\n$msg = "in <dir>";\n```';
    const html = renderMarkdown(input, false, { escapeRawHtml: true });
    expect(html).toContain('<code>&lt;dir&gt;</code>');
    expect(html).toContain('$msg = &quot;in &lt;dir&gt;&quot;;');
    expect(html).not.toContain('&amp;lt;');
    expect(html).not.toContain('&amp;gt;');
  });

  it('keeps default renderMarkdown behavior unchanged', () => {
    const html = renderMarkdown('a<br>b');
    expect(html).toContain('<br>');
  });
});
