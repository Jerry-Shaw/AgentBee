import { describe, expect, it } from 'vitest';
import { extractContentLocalPaths } from './artifacts';
import { resolveFileUrl } from './fileUrl';

const WORKSPACE_URL = 'https://agentbee.example.test/files/workspace/';
const IMAGE_PATH = 'ImageMaker/session-42/2026-12/14_12345678.png';
const IMAGE_URL = `${WORKSPACE_URL}${IMAGE_PATH}`;

describe('ImageMaker workspace paths', () => {
  it.each([
    { platform: 'POSIX', workspacePath: '/Users/bee/workspace/', separator: '/' },
    { platform: 'Windows', workspacePath: 'D:\\Agent Bee\\workspace\\', separator: '\\' },
    { platform: 'UNC', workspacePath: '\\\\nas\\bee\\workspace\\', separator: '\\' },
  ])('resolves a $platform session image under a workspace with a trailing separator', ({ workspacePath, separator }) => {
    const relativePath = IMAGE_PATH.replaceAll('/', separator);
    const path = `${workspacePath}${relativePath}`;
    const context = { workspacePath, workspaceUrl: WORKSPACE_URL };

    expect(resolveFileUrl({ path }, context)).toBe(IMAGE_URL);
    expect(resolveFileUrl({ path: relativePath }, context)).toBe(IMAGE_URL);

    const paths = extractContentLocalPaths('图片保存在`' + path + '`。');
    expect(paths).toMatchObject([{
      name: '14_12345678.png',
      mimeType: 'image/png',
      path,
      source: 'path',
    }]);
  });

  it('resolves ImageMaker paths when the workspace is the POSIX filesystem root', () => {
    expect(resolveFileUrl({ path: `/${IMAGE_PATH}` }, {
      workspacePath: '/',
      workspaceUrl: WORKSPACE_URL,
    })).toBe(IMAGE_URL);
  });

  it('leaves paths in a sibling directory as local file URLs', () => {
    const path = `/Users/bee/workspace2/${IMAGE_PATH}`;
    expect(resolveFileUrl({ path }, {
      workspacePath: '/Users/bee/workspace/',
      workspaceUrl: WORKSPACE_URL,
    })).toBe(`file://${path}`);
  });
});
