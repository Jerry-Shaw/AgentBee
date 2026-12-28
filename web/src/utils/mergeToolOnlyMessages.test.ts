import { describe, expect, it } from 'vitest';
import { mergeToolOnlyMessages } from './mergeToolOnlyMessages';
import { groupToolMessages } from '../core/memoryHistory';
import type { ChatMessage } from '../protocol/types';

const message = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role: 'assistant', content: '', time: '', WindowName: 'workerA', sender: 'workerA', ...patch,
});
const tool = (id: string, patch: Partial<ChatMessage> = {}) => message(id, {
  toolEvents: [{
    id, kind: 'tool_calls', name: 'test', summary: '', data: '', time: '',
  }],
  ...patch,
});

describe('child window tool grouping', () => {
  it('merges into the following non-main reply despite distinct record/message IDs', () => {
    const items = [tool('t'), message('main', { sender: 'AgentBee', content: 'main' }),
      message('reply', { content: 'answer', messageId: 'reply-id' })];
    const result = mergeToolOnlyMessages(items, { childWindow: true });
    expect(result.map(item => item.id)).toEqual(['main', 'reply']);
    expect(result[0].toolEvents).toBeUndefined();
    expect(result[1].toolEvents?.map(item => item.id)).toEqual(['t']);
    expect(items[2].toolEvents).toBeUndefined();
  });
  it('does not cross a user boundary', () => {
    const result = mergeToolOnlyMessages([tool('t'), message('u', { role: 'user' }),
      message('r', { content: 'answer' })], { childWindow: true });
    expect(result.map(item => item.id)).toEqual(['t', 'u', 'r']);
    expect(result[2].toolEvents).toBeUndefined();
  });
  it('does not cross windows', () => {
    const result = mergeToolOnlyMessages([tool('t'), message('r', { WindowName: 'workerB', content: 'answer' })], { childWindow: true });
    expect(result).toHaveLength(2);
    expect(result[1].toolEvents).toBeUndefined();
  });
  it('preserves trailing tools without a following reply', () => {
    const result = mergeToolOnlyMessages([tool('t')], { childWindow: true });
    expect(result[0].toolEvents?.[0].id).toBe('t');
  });
  it('keeps main window context checks unchanged', () => {
    const result = mergeToolOnlyMessages([tool('t'), message('r', { sender: 'other', content: 'answer' })]);
    expect(result).toHaveLength(2);
  });
});

describe('multi-step thinking and tool merging', () => {
  const mainMessage = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage => ({
    id, role: 'assistant', content: '', time: '', sender: 'AgentBee', isSubTalk: 0, ...patch,
  });
  const mainTool = (id: string, patch: Partial<ChatMessage> = {}) => mainMessage(id, {
    toolEvents: [{
      id, kind: 'tool_calls', name: id, summary: '', data: '', time: '',
    }],
    ...patch,
  });

  it('merges consecutive think + tool steps into the final reply in chronological order', () => {
    const items = [
      mainTool('t1', { think: 'Step 1', time: '11:35:32', memoryCreateId: 101 }),
      mainTool('t2', { think: 'Step 2', time: '11:35:39', memoryCreateId: 102 }),
      mainTool('t3', { think: '  Step 3  ', time: '11:35:48', memoryCreateId: 103 }),
      mainMessage('final', { think: 'Final thought', content: '456', time: '11:35:56' }),
    ];

    const merged = mergeToolOnlyMessages(items);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('final');
    expect(merged[0].think).toBe('Step 1\n\nStep 2\n\nStep 3\n\nFinal thought');
    expect(merged[0].toolEvents?.map(event => [event.id, event.memoryCreateId])).toEqual([
      ['t1', 101],
      ['t2', 102],
      ['t3', 103],
    ]);

    const grouped = groupToolMessages(items);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].id).toBe('final');
    expect(grouped[0].think).toBe('Step 1\n\nStep 2\n\nStep 3\n\nFinal thought');
    expect(grouped[0].toolEvents?.map(event => event.id)).toEqual(['t1', 't2', 't3']);
  });

  it('merges trailing in-flight think + tool into a loading think step preserving latest metadata', () => {
    const items = [
      mainTool('t1', { think: 'First thought', time: '11:35:32', status: 'done' }),
      mainMessage('t2', { think: 'Thinking now', time: '11:35:39', status: 'loading' }),
    ];

    const merged = mergeToolOnlyMessages(items);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: 't2',
      time: '11:35:39',
      status: 'loading',
      think: 'First thought\n\nThinking now',
    });
    expect(merged[0].toolEvents?.map(event => event.id)).toEqual(['t1']);

    const grouped = groupToolMessages(items);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({
      id: 't2',
      time: '11:35:39',
      status: 'loading',
      think: 'First thought\n\nThinking now',
    });
    expect(grouped[0].toolEvents?.map(event => event.id)).toEqual(['t1']);
  });

  it('does not merge across an assistant step with visible content', () => {
    const items = [
      mainTool('t1', { think: 'Step 1', content: 'Intermediate answer' }),
      mainMessage('final', { think: 'Step 2', content: 'Final answer' }),
    ];

    const merged = mergeToolOnlyMessages(items);
    expect(merged.map(item => item.id)).toEqual(['t1', 'final']);
    expect(merged[1].think).toBe('Step 2');
    expect(merged[1].toolEvents).toBeUndefined();

    const grouped = groupToolMessages(items);
    expect(grouped.map(item => item.id)).toEqual(['t1', 'final']);
    expect(grouped[1].think).toBe('Step 2');
    expect(grouped[1].toolEvents).toBeUndefined();
  });

  it('still breaks merge runs on user and error boundaries', () => {
    const items = [
      mainTool('t1', { think: 'Before user' }),
      { id: 'u1', role: 'user' as const, content: 'hi', time: '' },
      mainTool('t2', { think: 'Before error' }),
      { id: 'e1', role: 'error' as const, content: 'boom', time: '' },
      mainMessage('final', { think: 'After error', content: 'recovered' }),
    ];

    expect(mergeToolOnlyMessages(items).map(item => item.id)).toEqual(['t1', 'u1', 't2', 'e1', 'final']);
    expect(groupToolMessages(items).map(item => item.id)).toEqual(['t1', 'u1', 't2', 'e1', 'final']);
  });

  it('keeps think and toolEvents undefined when none exist in the group', () => {
    const merged = mergeToolOnlyMessages([
      mainTool('t1'),
      mainMessage('final', { content: 'ok' }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].think).toBeUndefined();
    expect(merged[0].toolEvents?.map(event => event.id)).toEqual(['t1']);

    const thinkOnly = mergeToolOnlyMessages([
      mainMessage('r1', { think: 'Thinking' }),
      mainMessage('final', { content: 'ok' }),
    ]);
    expect(thinkOnly).toHaveLength(1);
    expect(thinkOnly[0].think).toBe('Thinking');
    expect(thinkOnly[0].toolEvents).toBeUndefined();
  });

  it('keeps renderKey anchored to the first message id from think-only through tools and final reply', () => {
    const step1 = mainMessage('t1', { think: 'Initial thought', status: 'loading' });
    const step1WithTool = mainTool('t1', { think: 'Initial thought', status: 'loading' });
    const step2WithTool = mainTool('t2', { think: 'Next thought', status: 'loading' });
    const finalReply = mainMessage('final', { think: 'Done thinking', content: 'Answer', status: 'done' });

    const stage1 = mergeToolOnlyMessages([step1]);
    const stage2 = mergeToolOnlyMessages([step1WithTool]);
    const stage3 = mergeToolOnlyMessages([step1WithTool, step2WithTool]);
    const stage4 = mergeToolOnlyMessages([step1WithTool, step2WithTool, finalReply]);

    expect(stage1[0].renderKey || stage1[0].id).toBe('t1');
    expect(stage2[0].renderKey || stage2[0].id).toBe('t1');
    expect(stage3[0].renderKey || stage3[0].id).toBe('t1');
    expect(stage4[0].renderKey || stage4[0].id).toBe('t1');
    expect(stage4[0].id).toBe('final');

    const groupedStage3 = groupToolMessages([step1WithTool, step2WithTool]);
    const groupedStage4 = groupToolMessages([step1WithTool, step2WithTool, finalReply]);
    expect(groupedStage3[0].renderKey || groupedStage3[0].id).toBe('t1');
    expect(groupedStage4[0].renderKey || groupedStage4[0].id).toBe('t1');
    expect(groupedStage4[0].id).toBe('final');
  });
});