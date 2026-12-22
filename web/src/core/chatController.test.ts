import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MemoryRecord, ServerMessage } from '../protocol/types';
import { getMessages, setLocale } from './i18n';
import { clearToasts, toastStore } from './toastStore';
import { createSessionStore } from './sessionStore';
import { createChatController } from './chatController';
import type { WsAgent } from './wsAgentStore';

/**
 * 业务编排层的闭环测试。
 *
 * 刻意用**真实的 sessionStore**（而不是假数组）跑：历史合并、删除、重命名回滚这些逻辑
 * 只有和真实的引用语义配合起来才是可用的，用假对象测会漏掉「改完没通知」的问题。
 * WebSocket 那一层才是假的——本文件只验证「收到回执之后业务上发生了什么」。
 */
const storage = new Map<string, string>();

type MemoryRequest = {
  length: number;
  createId: number;
  target: { sessionId?: string; window_type?: 0 | 1; worker_name?: string; requestId?: string };
};

function setup() {
  const sessions = createSessionStore({ defaultTitle: () => '新对话' });
  sessions.applyRemoteSessions([
    { session_id: 's1', session_name: '会话一', create_time: '2026-09-14 10:00:00' },
  ]);

  const memoryRequests: MemoryRequest[] = [];
  const agent = {
    canSend: () => true,
    getState: () => ({ streamingSessionIds: [] }),
    readMemory: vi.fn((length: number, createId: number, target: MemoryRequest['target']) => {
      memoryRequests.push({ length, createId, target });
      return true;
    }),
    deleteMemory: vi.fn((createId: number) => {
      sent.push({ act: 'delete', create_id: createId });
      return true;
    }),
    listSessions: vi.fn(() => true),
    deleteSession: vi.fn(() => true),
    renameSession: vi.fn(() => true),
    deleteChatGroup: vi.fn(() => true),
    sendSettingAct: vi.fn(() => true),
    sendSystemAct: vi.fn(() => true),
    reconnect: vi.fn(),
  };
  const sent: Array<Record<string, unknown>> = [];

  const controller = createChatController({
    agent: agent as unknown as WsAgent,
    sessions,
  });

  return { agent, controller, memoryRequests, sent, sessions };
}

/** 一条 memory/read 回执（后端把 content 展开到顶层）。 */
function readReceipt(records: Array<Record<string, unknown>>, extra: Partial<ServerMessage> = {}): ServerMessage {
  return {
    type: 'memory',
    act: 'read',
    window_type: 0,
    worker_name: 'AgentBee',
    session_id: 's1',
    data: records,
    total: records.length,
    ...extra,
  } as ServerMessage;
}

function toolPage(firstId: number, length: number) {
  return Array.from({ length }, (_, index) => ({
    create_id: firstId + index,
    role: 'tool',
    content: '工具结果',
  }));
}

function memoryIds(records: MemoryRecord[]) {
  return records.map((record) => record.create_id);
}

beforeEach(() => {
  vi.useFakeTimers();
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('navigator', { language: 'zh-CN', onLine: true });
  vi.stubGlobal('window', { clearTimeout, setTimeout });
  setLocale('zh');
  clearToasts();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('记忆分页', () => {
  it('requests the latest page with the active session and applies the response', () => {
    const { controller, memoryRequests, sessions } = setup();
    sessions.switchSession('s1');

    expect(controller.requestMemoryRead('latest')).toBe(true);
    expect(memoryRequests[0]).toMatchObject({
      length: 30,
      createId: 0,
      target: { sessionId: 's1', window_type: 0, worker_name: 'AgentBee' },
    });
    // 同一会话已经在读最新页时，共用这次请求。
    expect(controller.getState().memoryReadMode).toBe('latest');
    expect(controller.getState().memoryLoading).toBe(true);
    expect(controller.requestMemoryRead('latest')).toBe(false);

    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 111, role: 'user', content: '早的问题', create_time: '2026-09-14 10:00:00' },
      { create_id: 112, role: 'assistant', content: '早的回答', create_time: '2026-09-14 10:00:01' },
    ]));

    expect(controller.getState().memoryRecords.map((record) => record.create_id)).toEqual([111, 112]);
    expect(controller.getState().memoryReadMode).toBeNull();
    expect(memoryRequests).toHaveLength(1);
    expect(controller.getState().memoryLoading).toBe(false);
    expect(controller.getState().memoryHasMore).toBe(false);
    expect(controller.getState().memoryError).toBe('');
  });

  it('drops a response whose session was switched away', () => {
    const { controller, sessions } = setup();
    sessions.switchSession('s1');
    sessions.createSession();
    sessions.switchSession('s1');
    controller.requestMemoryRead('latest');

    // 用户在这一页回来之前切走了。
    const another = sessions.createSession();
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 111, role: 'user', content: '早的问题', create_time: '' },
    ]));

    // 上一个会话的历史绝不能画进新会话。
    expect(controller.getState().memoryRecords).toEqual([]);
    expect(controller.getState().memoryReadMode).toBe('latest');
    expect(sessions.getState().activeSessionId).toBe(another.id);
  });

  it('requests one page before the oldest loaded record', () => {
    const { controller, memoryRequests, sessions } = setup();
    sessions.switchSession('s1');
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 111, role: 'user', content: 'a', create_time: '' },
      { create_id: 112, role: 'user', content: 'b', create_time: '' },
    ], { total: 5 }));

    expect(controller.getState().memoryHasMore).toBe(true);
    expect(controller.requestMemoryHistory()).toBe(true);
    expect(memoryRequests[1]).toMatchObject({ length: 15, createId: 111 });
  });

  it('routes a child window response into its own history bucket', () => {
    const { controller, sessions } = setup();
    sessions.switchSession('s1');
    controller.selectSubAgent('worker-a');

    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 201, role: 'user', content: '子问题', create_time: '', worker_name: 'worker-a' },
    ], { window_type: 1, worker_name: 'worker-a' }));

    const key = JSON.stringify(['s1', 'worker-a']);
    expect(controller.getState().childHistories[key].records.map((record) => record.create_id))
      .toEqual([201]);
  });
});

describe('历史批处理', () => {
  it('continues latest reads across tool-only pages and publishes the full batch once', () => {
    const { controller, memoryRequests } = setup();
    expect(controller.requestMemoryRead('latest')).toBe(true);
    const renderedIds: number[][] = [];
    const unsubscribe = controller.store.subscribe((state, previous) => {
      if (state.memoryRecords !== previous.memoryRecords) {
        renderedIds.push(memoryIds(state.memoryRecords));
      }
    });

    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 30), { total: undefined }));
    controller.handleMemoryMessage('read', readReceipt([
      ...toolPage(86, 13),
      { create_id: 99, role: 'assistant', content: ' \n ' },
      ...toolPage(100, 1),
    ], { total: undefined }));

    const target = { sessionId: 's1', window_type: 0, worker_name: 'AgentBee', requestId: expect.any(String) };
    expect(memoryRequests).toEqual([
      { length: 30, createId: 0, target },
      { length: 15, createId: 100, target },
      { length: 15, createId: 86, target },
    ]);
    expect(renderedIds).toEqual([]);
    expect(controller.getState()).toMatchObject({
      memoryRecords: [], memoryReadMode: 'latest', memoryLoading: true, historyLoadedSessionId: '',
    });

    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 85, role: 'assistant', content: '正文' },
    ], { total: 2 }));

    const expectedIds = Array.from({ length: 45 }, (_, index) => 85 + index);
    expect(renderedIds).toEqual([expectedIds]);
    expect(controller.getState()).toMatchObject({
      memoryReadMode: null, memoryLoading: false, memoryHasMore: true, historyLoadedSessionId: 's1',
    });
    unsubscribe();
  });

  it('continues older reads and merges the distinct records before the existing history', () => {
    const { controller, memoryRequests } = setup();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 111, role: 'user', content: '新问题' },
      { create_id: 112, role: 'assistant', content: '新回答' },
    ], { total: 8 }));
    const existingRecords = controller.getState().memoryRecords;

    expect(controller.requestMemoryHistory()).toBe(true);
    controller.handleMemoryMessage('read', readReceipt(toolPage(109, 3).reverse(), { total: 6 }));
    expect(controller.getState().memoryRecords).toBe(existingRecords);
    controller.handleMemoryMessage('read', readReceipt(toolPage(107, 3).reverse(), { total: 4 }));
    expect(controller.getState().memoryRecords).toBe(existingRecords);
    expect(controller.getState()).toMatchObject({ memoryReadMode: 'older', memoryLoading: true });
    expect(memoryRequests.slice(1).map(({ length, createId }) => [length, createId]))
      .toEqual([[15, 111], [15, 109], [15, 107]]);

    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 106, role: 'user', content: '旧问题' },
      { create_id: 105, role: 'assistant', content: '旧回复' },
    ]));

    expect(memoryIds(controller.getState().memoryRecords)).toEqual([105, 106, 107, 108, 109, 110, 111, 112]);
    expect(controller.getState()).toMatchObject({
      memoryReadMode: null, memoryLoading: false, memoryHasMore: false,
    });
  });

  it.each([
    { reason: 'the page reaches total', records: toolPage(98, 2), total: 2, expectedIds: [98, 99, 100, 101] },
    { reason: 'an empty page has no more records', records: [], total: undefined, expectedIds: [100, 101] },
    { reason: 'the cursor stalls', records: toolPage(100, 2), total: 5, expectedIds: [100, 101] },
  ])('commits a tool-only batch when $reason', ({ records, total, expectedIds }) => {
    const { controller, memoryRequests } = setup();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 2), { total: 5 }));
    expect(controller.getState().memoryRecords).toEqual([]);

    controller.handleMemoryMessage('read', readReceipt(records, { total }));

    expect(memoryRequests).toHaveLength(2);
    expect(memoryIds(controller.getState().memoryRecords)).toEqual(expectedIds);
    expect(controller.getState()).toMatchObject({
      memoryReadMode: null, memoryLoading: false, memoryHasMore: false, historyLoadedSessionId: 's1',
    });
  });

  it('discards the staged pages when an older read fails', () => {
    const { controller, memoryRequests } = setup();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 111, role: 'assistant', content: '已加载的回复' },
    ], { total: 5 }));
    const existingRecords = controller.getState().memoryRecords;

    controller.requestMemoryHistory();
    controller.handleMemoryMessage('read', readReceipt(toolPage(109, 2), { total: 4 }));
    controller.handleMemoryMessage('read', readReceipt(toolPage(105, 3), {
      status: 'error', error: '历史读取失败', total: 5,
    }));

    expect(memoryRequests).toHaveLength(3);
    expect(controller.getState().memoryRecords).toBe(existingRecords);
    expect(controller.getState()).toMatchObject({ memoryReadMode: null, memoryLoading: false });
    expect(controller.getState().memoryError).toContain('历史读取失败');

    expect(controller.requestMemoryHistory()).toBe(true);
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 108, role: 'user', content: '重试成功' }]));
    expect(memoryIds(controller.getState().memoryRecords)).toEqual([108, 111]);
    expect(controller.getState().memoryError).toBe('');
  });

  it.each(['timeout', 'disconnect'] as const)('discards the batch and late receipt after %s', (reason) => {
    const { controller, memoryRequests } = setup();
    controller.requestMemoryRead('latest');
    vi.advanceTimersByTime(10_000);
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 2), { total: 5 }));

    if (reason === 'timeout') {
      // The continuation receives a full timeout of its own.
      vi.advanceTimersByTime(14_999);
      expect(controller.getState().memoryReadMode).toBe('latest');
      vi.advanceTimersByTime(1);
    } else {
      controller.onDisconnected();
      vi.advanceTimersByTime(15_000);
    }

    controller.handleMemoryMessage('read', readReceipt([{ create_id: 99, role: 'user', content: '迟到的回执' }]));
    expect(memoryRequests).toHaveLength(2);
    expect(controller.getState()).toMatchObject({
      memoryRecords: [], memoryReadMode: null, memoryLoading: false, historyLoadedSessionId: '',
      memoryError: reason === 'timeout' ? getMessages().memoryReadTimeout : '',
    });

    expect(controller.requestMemoryRead('latest')).toBe(true);
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 105, role: 'user', content: '新请求' }]));
    expect(memoryIds(controller.getState().memoryRecords)).toEqual([105]);
  });

  it('discards a switched-away batch and preserves the new session batch across late receipts', () => {
    const { controller, memoryRequests, sessions } = setup();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 2), { total: 5 }));
    const lateReceipt = readReceipt([{ create_id: 99, role: 'user', content: '旧会话' }]);

    const another = sessions.createSession();
    controller.handleMemoryMessage('read', lateReceipt);
    expect(controller.getState()).toMatchObject({ memoryRecords: [], memoryReadMode: 'latest' });

    controller.syncActiveHistoryIfNeeded();
    controller.handleMemoryMessage('read', readReceipt(toolPage(200, 2), { session_id: another.id, total: 5 }));
    controller.handleMemoryMessage('read', lateReceipt);
    expect(controller.getState()).toMatchObject({ memoryRecords: [], memoryReadMode: 'latest', memoryLoading: true });

    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 199, role: 'user', content: '新会话' },
    ], { session_id: another.id }));
    expect(memoryRequests.map(({ createId, target }) => [target.sessionId, createId]))
      .toEqual([['s1', 0], ['s1', 100], [another.id, 0], [another.id, 200]]);
    expect(memoryIds(controller.getState().memoryRecords)).toEqual([199, 200, 201]);
    expect(controller.getState().historyLoadedSessionId).toBe(another.id);
  });

  it('rejects history requests while busy without queueing another older page', () => {
    const { controller, memoryRequests } = setup();
    controller.requestMemoryRead('latest');
    expect(controller.requestMemoryHistory()).toBe(false);
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 2), { total: 5 }));
    expect(controller.requestMemoryHistory()).toBe(false);
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 99, role: 'assistant', content: '正文' },
    ], { total: 2 }));

    expect(memoryRequests).toHaveLength(2);
    expect(controller.getState()).toMatchObject({ memoryReadMode: null, memoryHasMore: true });
    expect(controller.requestMemoryHistory()).toBe(true);
    expect(controller.requestMemoryHistory()).toBe(false);
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 98, role: 'user', content: '更早的问题' },
    ], { total: 2 }));
    expect(memoryRequests).toHaveLength(3);
    expect(controller.getState().memoryReadMode).toBeNull();
  });

  it.each(['timeout', 'switch'] as const)('waits for an untagged continuation after %s before rereading', (reason) => {
    const { controller, sessions, memoryRequests } = setup();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 30), { total: undefined }));
    if (reason === 'timeout') {
      vi.advanceTimersByTime(15_000);
      expect(controller.retryMemoryHistory()).toBe(true);
    } else {
      sessions.createSession();
      controller.syncActiveHistoryIfNeeded();
      sessions.switchSession('s1');
      controller.syncActiveHistoryIfNeeded();
    }
    const cursors = () => memoryRequests.filter(({ target }) => target.sessionId === 's1').map(r => r.createId);
    expect(cursors()).toEqual([0, 100]);
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 99, role: 'user', content: '旧页' }]));
    expect(controller.getState().memoryRecords).toEqual([]);
    expect(cursors()).toEqual([0, 100, 0]);
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 132, role: 'assistant', content: '新页' }]));
    expect(memoryIds(controller.getState().memoryRecords)).toEqual([132]);
  });

  it('recovers a lost legacy read only on the matching list round trip', () => {
    const { controller, agent } = setup();
    controller.requestSessionRead();
    controller.requestMemoryRead('latest');
    vi.advanceTimersByTime(15_000);
    controller.retryMemoryHistory();
    expect(agent.listSessions).toHaveBeenCalledTimes(2);
    controller.handleMemoryMessage('listSessions', {
      type: 'memory', data: [{ session_id: 's1', session_name: '会话一' }],
    });
    expect(agent.readMemory).toHaveBeenCalledTimes(1);
    controller.handleMemoryMessage('listSessions', { type: 'memory', data: [] });
    expect(agent.readMemory).toHaveBeenCalledTimes(2);
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 132, role: 'assistant', content: '新页' }]));
    expect(memoryIds(controller.getState().memoryRecords)).toEqual([132]);
  });

  it('requires the correct ID for each page once the server echoes IDs, until disconnect', () => {
    const { controller, memoryRequests, agent } = setup();
    controller.requestMemoryRead('latest');
    const first = memoryRequests[0].target.requestId;
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 2), { total: 3, requestId: first }));
    const second = memoryRequests[1].target.requestId;
    expect(second).not.toBe(first);
    vi.advanceTimersByTime(15_000);
    controller.retryMemoryHistory();
    expect(agent.listSessions).not.toHaveBeenCalled();
    const current = memoryRequests[2].target.requestId;
    expect(current).not.toBe(second);
    const rows = [{ create_id: 101, role: 'user', content: '正文' }];
    for (const requestId of [first, second, undefined]) {
      controller.handleMemoryMessage('read', readReceipt(rows, { requestId }));
      expect(controller.getState().memoryRecords).toEqual([]);
    }
    controller.handleMemoryMessage('read', readReceipt(rows, { requestId: current }));
    expect(memoryIds(controller.getState().memoryRecords)).toEqual([101]);
    controller.onDisconnected();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt([]));
    expect(controller.getState().memoryRecords).toEqual([]);
  });

  it.each(['older', 'latest'] as const)('keeps the last snapshot on a failed %s continuation and retries from its original cursor', (mode) => {
    const { controller, agent } = setup();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 111, role: 'user', content: '已有正文' }], { total: 8 }));
    const previous = controller.getState().memoryRecords;
    controller.requestMemoryRead(mode);
    agent.readMemory.mockReturnValueOnce(false);
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 3), { total: 10 }));
    expect(controller.getState().memoryRecords).toBe(previous);
    expect(controller.getState()).toMatchObject({
      memoryError: getMessages().memoryReadFailed, memoryLoading: false, memoryReadMode: null,
    });
    expect(controller.retryMemoryHistory()).toBe(true);
    expect(agent.readMemory).toHaveBeenLastCalledWith(mode === 'latest' ? 30 : 15, mode === 'latest' ? 0 : 111, expect.any(Object));
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 99, role: 'user', content: '重试成功' }]));
    expect(memoryIds(controller.getState().memoryRecords)).toEqual(mode === 'latest' ? [99] : [99, 111]);
  });

  it('discards an unreadable continuation instead of publishing an incomplete latest page', () => {
    const { controller } = setup();
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt(toolPage(100, 30), { total: undefined }));
    controller.handleMemoryMessage('read', readReceipt([{ role: 'user', content: '缺少记录编号' }]));
    expect(controller.getState()).toMatchObject({
      memoryError: getMessages().memoryReadFailed, memoryLoading: false, memoryReadMode: null,
      historyLoadedSessionId: '', memoryRecords: [],
    });
    expect(controller.retryMemoryHistory()).toBe(true);
    controller.handleMemoryMessage('read', readReceipt([{ create_id: 131, role: 'user', content: '完整记录' }]));
    expect(memoryIds(controller.getState().memoryRecords)).toEqual([131]);
  });

  it('tracks the loaded session through successful reads, reset, and reconnect', () => {
    const { controller, memoryRequests } = setup();
    const receipt = readReceipt([{ create_id: 111, role: 'user', content: '问题' }]);

    expect(controller.getState().historyLoadedSessionId).toBe('');
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', receipt);
    expect(controller.getState().historyLoadedSessionId).toBe('s1');

    controller.resetMemoryHistory();
    expect(controller.getState().historyLoadedSessionId).toBe('');
    controller.syncActiveHistoryIfNeeded();
    controller.handleMemoryMessage('read', receipt);
    expect(controller.getState().historyLoadedSessionId).toBe('s1');

    controller.onDisconnected();
    controller.onConnected();
    expect(controller.getState().historyLoadedSessionId).toBe('');
    controller.handleSessionMessage('listSessions', {
      data: [{ session_id: 's1', session_name: '会话一' }],
    });
    expect(memoryRequests).toHaveLength(3);
    expect(controller.getState().historyLoadedSessionId).toBe('');
    controller.handleMemoryMessage('read', receipt);
    expect(controller.getState().historyLoadedSessionId).toBe('s1');
  });
});

describe('记忆删除', () => {
  it('removes the record and its local message on success', () => {
    const { controller, sessions, sent } = setup();
    sessions.switchSession('s1');
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 111, role: 'user', content: '要删的', create_time: '' },
    ]));
    // 本地也挂了一条同源消息（流式期间先渲染过）。
    sessions.addMessage('user', '要删的', { memoryCreateId: 111 } as Partial<ChatMessage>);

    controller.deleteMemoryMessage(111);
    expect(sent[0]).toMatchObject({ act: 'delete', create_id: 111 });

    controller.handleMemoryMessage('delete', {
      type: 'memory',
      act: 'delete',
      status: 'success',
      deleted_id: 111,
    } as ServerMessage);

    expect(controller.getState().memoryRecords).toEqual([]);
    expect(sessions.getSessionById('s1')?.messages.some((message) => message.memoryCreateId === 111))
      .toBe(false);
    expect(controller.getState().memoryError).toBe('');
  });

  it('keeps the record and surfaces the error when the server refuses', () => {
    const { controller, sessions } = setup();
    sessions.switchSession('s1');
    controller.requestMemoryRead('latest');
    controller.handleMemoryMessage('read', readReceipt([
      { create_id: 111, role: 'user', content: '删不掉', create_time: '' },
    ]));
    controller.deleteMemoryMessage(111);

    controller.handleMemoryMessage('delete', {
      type: 'memory',
      act: 'delete',
      status: 'error',
      deleted_id: 111,
      error: '没有权限',
    } as ServerMessage);

    expect(controller.getState().memoryRecords).toHaveLength(1);
    expect(controller.getState().memoryError).toContain('没有权限');
  });
});

describe('会话回执', () => {
  it('applies the remote list on listSessions', () => {
    const { controller } = setup();

    controller.handleSessionMessage('listSessions', {
      type: 'memory',
      act: 'listSessions',
      data: [
        { session_id: 's2', session_name: '服务端的会话' },
        { session_id: 's1', session_name: '会话一' },
      ],
    } as ServerMessage);

    expect(controller.getState().sessionLoading).toBe(false);
    expect(controller.getState().sessionError).toBe('');
  });

  it('removes the session only after the server confirms the delete', () => {
    const { controller, sessions } = setup();
    controller.requestSessionDelete('s1');
    expect(controller.getState().sessionDeleteCandidateId).toBe('s1');

    controller.confirmSessionDelete();
    expect(sessions.getSessionById('s1')).toBeTruthy();

    controller.handleSessionMessage('deleteSession', {
      type: 'memory', act: 'deleteSession', status: 'success',
    } as ServerMessage);

    expect(sessions.getSessionById('s1')).toBeNull();
    expect(controller.getState().sessionDeleteCandidateId).toBeNull();
    const toasts = toastStore.getState().toasts;
    expect(toasts[toasts.length - 1]?.tone).toBe('success');
  });

  it('keeps the session and reports the failure when delete fails', () => {
    const { controller, sessions } = setup();
    controller.requestSessionDelete('s1');
    controller.confirmSessionDelete();

    controller.handleSessionMessage('deleteSession', {
      type: 'memory', act: 'deleteSession', status: 'error', error: '缺少会话ID',
    } as ServerMessage);

    expect(sessions.getSessionById('s1')).toBeTruthy();
    expect(controller.getState().sessionDeleteCandidateId).toBeNull();
    const toasts = toastStore.getState().toasts;
    const toast = toasts[toasts.length - 1];
    expect(toast?.tone).toBe('error');
    expect(toast?.message).toContain('缺少会话ID');
  });

  it('rolls the title back when the backend rename fails', () => {
    const { controller, sessions } = setup();
    const before = sessions.getSessionById('s1')?.title;

    controller.renameSession('s1', '我改的名字');
    expect(sessions.getSessionById('s1')?.title).toBe('我改的名字');
    expect(sessions.getSessionById('s1')?.titleEdited).toBe(true);

    controller.handleSessionMessage('renameSession', {
      type: 'memory', act: 'renameSession', status: 'error', error: '后端不认',
    } as ServerMessage);

    expect(sessions.getSessionById('s1')?.title).toBe(before);
    expect(sessions.getSessionById('s1')?.titleEdited).toBeUndefined();
  });

  it('treats an act-less memory error as a failed rename', () => {
    const { controller, sessions } = setup();
    const before = sessions.getSessionById('s1')?.title;
    controller.renameSession('s1', '我改的名字');

    // 后端 default 分支不带 act：正是「发出一个后端不认识的 act」的表现。
    controller.handleMemoryMessage('', {
      type: 'memory', status: 'error', error: 'unknown act',
    } as ServerMessage);

    expect(sessions.getSessionById('s1')?.title).toBe(before);
  });
});

describe('专家分组', () => {
  it('stores the group list after dedupe and trim', () => {
    const { controller } = setup();

    controller.handleMemoryMessage('listChatGroups', {
      type: 'memory',
      act: 'listChatGroups',
      sessionId: 's1',
      data: ['worker-a', 'worker-a', '  ', 'worker-b'],
    } as ServerMessage);

    expect(controller.getState().subAgentGroups.s1).toEqual(['worker-a', 'worker-b']);
  });

  it('removes the expert messages and group entry after a confirmed delete', () => {
    const { controller, sessions } = setup();
    controller.handleMemoryMessage('listChatGroups', {
      type: 'memory', act: 'listChatGroups', sessionId: 's1', data: ['worker-a'],
    } as ServerMessage);
    sessions.addMessage('user', '子问题', { WindowName: 'worker-a', isSubTalk: 1 } as Partial<ChatMessage>);
    sessions.addMessage('assistant', '主回答');

    controller.deleteSubAgent('worker-a');
    controller.handleMemoryMessage('deleteChatGroup', {
      type: 'memory',
      act: 'deleteChatGroup',
      session_id: 's1',
      worker_name: 'worker-a',
      data: true,
    } as ServerMessage);

    expect(sessions.getSessionById('s1')?.messages.some((message) => message.WindowName === 'worker-a'))
      .toBe(false);
    // 主对话的消息不能被误删。
    expect(sessions.getSessionById('s1')?.messages.some((message) => message.content === '主回答'))
      .toBe(true);
    expect(controller.getState().subAgentGroups.s1).toEqual([]);
  });
});

describe('后端版本', () => {
  it('requests, parses, and resets serverVersion without clobbering settingStatus', () => {
    const { agent, controller } = setup();
    controller.setSettingStatus('kept-status');

    expect(controller.requestServerVersion()).toBe(true);
    expect(agent.sendSystemAct).toHaveBeenCalledWith('getVersion');

    controller.handleSystemMessage('', '', {
      type: 'system',
      frontend: 'v0.1.170',
      backend: 'v3.0.0',
    });

    expect(controller.getState().serverVersion).toEqual({
      backend: 'v3.0.0',
      frontend: 'v0.1.170',
      agent: '',
      nervsys: '',
    });
    expect(controller.getState().settingStatus).toBe('kept-status');

    controller.handleSystemMessage('', '', {
      type: 'system',
      AGENT: 'AgentBee v3.0.0',
      Nervsys: 'Nervsys v8.3.2',
    });

    expect(controller.getState().serverVersion).toEqual({
      backend: '',
      frontend: '',
      agent: 'AgentBee v3.0.0',
      nervsys: 'Nervsys v8.3.2',
    });
    expect(controller.getState().settingStatus).toBe('kept-status');

    controller.resetServerState();
    expect(controller.getState().serverVersion).toBeNull();
  });
});
