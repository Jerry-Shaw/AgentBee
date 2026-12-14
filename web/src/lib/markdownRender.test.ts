import { describe, expect, it } from 'vitest';
import { splitStreamingMarkdown } from './markdownRender';

/**
 * 流式切分的唯一目的：别让半截列表/表格把整段重排。
 * 判断标准只看「稳定段 + 尾巴」拼回去是否等于原文，以及切点是否落在安全边界。
 */
describe('splitStreamingMarkdown', () => {
  it('returns the whole text as tail when there is no safe boundary yet', () => {
    expect(splitStreamingMarkdown('第一行')).toEqual({ stable: '', tail: '第一行' });
    expect(splitStreamingMarkdown('')).toEqual({ stable: '', tail: '' });
  });

  it('splits at the last blank line before a new paragraph', () => {
    const markdown = ['第一段', '', '', '第二段'].join('\n');
    const { stable, tail } = splitStreamingMarkdown(markdown);

    expect(stable).toContain('第一段');
    expect(tail).toBe('第二段');
  });

  it('never splits before a list, table, quote or block math line', () => {
    const withList = ['第一段', '', '- 列表项'].join('\n');
    expect(splitStreamingMarkdown(withList).tail).toContain('- 列表项');

    const withTable = ['第一段', '', '| a | b |'].join('\n');
    expect(splitStreamingMarkdown(withTable).tail).toContain('| a | b |');
  });

  it('ignores blank lines inside a fenced code block', () => {
    const markdown = ['```ts', 'const a = 1;', '', 'const b = 2;', '```', '', '结尾'].join('\n');
    const { stable, tail } = splitStreamingMarkdown(markdown);

    // 围栏内的空行不是边界；切点只能落在围栏结束之后。
    expect(stable).toContain('```ts');
    expect(stable).toContain('const b = 2;');
    expect(tail).toBe('结尾');
  });

  it('keeps the original text when rejoining stable and tail', () => {
    const markdown = ['## 标题', '', '正文', '', '- 一', '- 二'].join('\n');
    const { stable, tail } = splitStreamingMarkdown(markdown);
    const rejoined = tail ? `${stable}\n\n${tail}` : stable;

    expect(rejoined.replace(/\n{3,}/g, '\n\n')).toBe(markdown.replace(/\n{3,}/g, '\n\n'));
  });
});
