import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../protocol/types';
import { buildSubAgentSummaries, childHistoryKey, collectChildMessages } from './subAgents';

function message(overrides: Partial<ChatMessage>): ChatMessage {
  return { id: 'm', role: 'assistant', content: '', time: '', ...overrides };
}

describe('buildSubAgentSummaries', () => {
  it('keeps the backend group order and counts local messages per worker', () => {
    const summaries = buildSubAgentSummaries(['researcher', 'writer'], [
      message({ id: '1', WindowName: 'writer', status: 'loading', time: '10:00' }),
      message({ id: '2', WindowName: 'writer', status: 'done', time: '10:02' }),
      message({ id: '3', WindowName: 'researcher', status: 'done', time: '10:01' }),
    ]);

    expect(summaries.map((item) => item.name)).toEqual(['researcher', 'writer']);
    expect(summaries[0]).toEqual({ name: 'researcher', count: 1, lastActive: '10:01', status: 'done' });
    expect(summaries[1]).toEqual({ name: 'writer', count: 2, lastActive: '10:02', status: 'done' });
  });

  it('discovers workers that only exist in messages (no group yet)', () => {
    expect(buildSubAgentSummaries([], [message({ id: '1', WindowName: 'code-reviewer' })]))
      .toEqual([{ name: 'code-reviewer', count: 1, lastActive: '', status: '' }]);
  });

  it('ignores blank names and keeps a group entry with zero messages', () => {
    const summaries = buildSubAgentSummaries(['', '  ', 'planner'], [
      message({ id: '1', WindowName: '   ' }),
      message({ id: '2' }),
    ]);
    expect(summaries).toEqual([{ name: 'planner', count: 0, lastActive: '', status: '' }]);
  });

  it('does not duplicate a name that is both in the group and in messages', () => {
    const summaries = buildSubAgentSummaries(['planner'], [
      message({ id: '1', WindowName: 'planner', time: '09:00' }),
    ]);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].count).toBe(1);
  });
});

describe('childHistoryKey', () => {
  it('matches the controller key format', () => {
    // 必须与 chatController 内部 `JSON.stringify([sessionId, worker])` 一致，
    // 否则面板会一直读不到自己的 childHistory。
    expect(childHistoryKey('s1', 'planner')).toBe('["s1","planner"]');
    // 自己拼的键也能和它相等（面板就是这么用的）。
    expect(JSON.stringify(['s1', 'planner'])).toBe(childHistoryKey('s1', 'planner'));
  });
});

describe('collectChildMessages', () => {
  it('filters by worker name and tolerates missing WindowName', () => {
    const messages = [
      message({ id: '1', WindowName: 'writer' }),
      message({ id: '2', WindowName: 'writer 2' }),
      message({ id: '3' }),
    ];
    expect(collectChildMessages(messages, 'writer').map((item) => item.id)).toEqual(['1']);
  });
});
