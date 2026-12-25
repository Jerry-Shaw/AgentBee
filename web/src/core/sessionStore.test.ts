import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatSession } from '../protocol/types';
import {
  buildSessionTitle,
  createSessionStore,
  type SessionStoreOptions,
} from './sessionStore';

/**
 * 这些用例从 `composables/useSessions.test.ts` 迁过来，并按**当前**业务规则对齐：
 * - 本地不落盘（`fc79fb9` 刻意删掉了会话 / 流式缓存）→ 原「刷新后还在」类断言改成
 *   「确实不写存储、旧快照一律丢弃」；
 * - 列表顺序**首次以后端数组为准**、之后由本地活动维护 → 原「按时间戳排序」断言改成
 *   后端顺序，并明确「后续刷新不重排」。
 *
 * 另外补了引用不变性用例：React + Zustand 只认引用变化，原地 mutate 会让界面停住。
 */
const storage = new Map<string, string>();

function setup(options: SessionStoreOptions = {}) {
  return createSessionStore(options);
}

type Store = ReturnType<typeof setup>;

function ids(store: Store) {
  return store.getState().sessions.map((session) => session.id);
}

function findMessage(store: Store, sessionId: string, messageId: string): ChatMessage | undefined {
  return store.getSessionById(sessionId)?.messages.find((message) => message.id === messageId);
}

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  let counter = 0;
  vi.stubGlobal('window', {
    clearTimeout: vi.fn(),
    crypto: { randomUUID: () => `uuid-${counter += 1}` },
    setTimeout: vi.fn(() => 1),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildSessionTitle', () => {
  it('uses the first 8 characters of the first message', () => {
    expect(buildSessionTitle('帮我写一个网页')).toBe('帮我写一个网页');
    expect(buildSessionTitle('帮我写一个完整的登录页面')).toBe('帮我写一个完整的…');
  });

  it('collapses whitespace and falls back to a default', () => {
    expect(buildSessionTitle('  前端   预览  ')).toBe('前端 预览');
    expect(buildSessionTitle('   ')).toBe('New conversation');
  });
});

describe('sessionStore basics', () => {
  it('starts with an empty list but still exposes a usable active session', () => {
    const store = setup();
    // 空列表是合法状态：不再凭空造一条「新对话」。
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getState().activeSessionId).toBe('');
    // 界面还要有东西可渲染，所以 activeSession 退回内存兜底。
    expect(store.getActiveSession()).toBeTruthy();
    expect(store.getActiveSession().messages).toHaveLength(0);
  });

  it('uses the i18n placeholder for untitled sessions', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    expect(store.getActiveSession().title).toBe('新对话');
    expect(store.createSession().title).toBe('新对话');

    store.addMessage('user', '   ');
    expect(store.getActiveSession().title).toBe('新对话');
  });

  it('finds a session by id and returns null for unknown ids', () => {
    const store = setup();
    const created = store.createSession();
    expect(store.getSessionById(created.id)?.id).toBe(created.id);
    expect(store.getSessionById('missing')).toBeNull();
    expect(store.getSessionById('')).toBeNull();
  });

  it('keeps messages per session when switching', () => {
    const store = setup();
    // 列表为空时发消息会自动起一条会话。
    store.addMessage('user', '第一条消息');
    const first = store.getState().activeSessionId;
    expect(first).toBeTruthy();
    expect(store.getActiveSession().title).toBe('第一条消息');

    store.createSession();
    const second = store.getState().activeSessionId;
    expect(second).not.toBe(first);
    expect(store.getActiveSession().messages).toHaveLength(0);

    store.addMessage('user', '另一个会话');
    expect(store.getState().sessions).toHaveLength(2);

    store.switchSession(first);
    expect(store.getActiveSession().id).toBe(first);
    expect(store.getActiveSession().messages.map((item) => item.content))
      .toEqual(['第一条消息']);
  });

  it('removes a session and falls back to another one', () => {
    const store = setup();
    store.createSession();
    const first = store.getState().activeSessionId;
    store.createSession();
    const second = store.getState().activeSessionId;

    expect(store.removeSession(second)).toBe(true);
    expect(ids(store)).toEqual([first]);
    expect(store.getState().activeSessionId).toBe(first);
  });

  it('keeps the list empty after the last session is deleted', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.createSession();

    expect(store.removeSession(store.getState().activeSessionId)).toBe(true);
    // 删空就是删空，不再自动补一条，否则「删了刷新又冒出来」会一直复现。
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getState().activeSessionId).toBe('');
    expect(store.getActiveSession().messages).toHaveLength(0);
  });

  it('never writes history to storage', () => {
    const store = setup();
    store.addMessage('user', '问一句');
    store.addMessage('assistant', '答一句');
    store.registerSession();
    store.scheduleCreateSession();

    // 会话与消息一律以后端为准：本地不落盘，免得漏掉 end 的残流在刷新后复活。
    expect(storage.size).toBe(0);
  });

  it('ignores (and clears) legacy snapshots on load', () => {
    storage.set('agentbee.sessions.v3', JSON.stringify([{
      id: 'legacy',
      title: 'conversation',
      createdAt: '',
      updatedAt: '',
      messages: [{ id: 'u', role: 'user', content: 'question', time: '' }],
    }]));
    storage.set('agentbee.sessions.v2', '[]');
    storage.set('agentbee.stream-recovery.v1', '{}');

    const store = setup();
    store.loadSessions();

    // 旧版本存过的内容既不恢复，也不留在存储里。
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getState().activeSessionId).toBe('');
    expect(storage.size).toBe(0);
  });

  it('does not resurrect a session after the list is emptied and reloaded', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.createSession();
    store.addMessage('user', '唯一的一条');
    store.removeSession(store.getState().activeSessionId);
    store.registerSession();

    store.loadSessions();
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getState().activeSessionId).toBe('');
  });
});

describe('remote session sync', () => {
  it('adds remote sessions without touching known ones', () => {
    const store = setup();
    store.addMessage('user', '本地在聊的话题');
    const local = store.getState().activeSessionId;

    store.applyRemoteSessions([
      { session_id: local, session_name: '服务端的名字' },
      { session_id: 'remote-1', session_name: '秦始皇骑北极熊', create_time: '2026-09-14 08:00:00' },
      { session_id: 'remote-1', session_name: '重复项' },
      { session_id: '', session_name: '缺 id' },
    ]);

    expect(ids(store)).toContain('remote-1');
    expect(ids(store).filter((id) => id === 'remote-1')).toHaveLength(1);
    // 本地已有会话的消息不能被清掉。
    expect(store.getActiveSession().messages).toHaveLength(1);
    // 标题以接口为准：后端给了 `session_name` 就用它。
    expect(store.getSessionById(local)?.title).toBe('服务端的名字');
  });

  it('opens the first session of the first listSessions payload', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    expect(store.getState().sessions).toHaveLength(0);

    // 后端 listSessions 的真实形状（ORDER BY create_time DESC）。
    store.applyRemoteSessions([
      { session_id: 'newer', session_name: '新的对话', create_time: '2026-09-14 09:44:05' },
      { session_id: 'older', session_name: '你好', create_time: '2026-09-14 09:44:00' },
    ]);

    expect(ids(store)).toEqual(['newer', 'older']);
    expect(store.getState().activeSessionId).toBe('newer');
    expect(store.getActiveSession().title).toBe('新的对话');
  });

  it('stays empty when the backend has no history', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.applyRemoteSessions([]);
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getState().activeSessionId).toBe('');
  });

  it('drops locally cached sessions the backend no longer returns', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.applyRemoteSessions([
      { session_id: 'keep', session_name: '留着的' },
      { session_id: 'gone', session_name: '被删掉的' },
    ]);

    store.applyRemoteSessions([{ session_id: 'keep', session_name: '留着的' }]);

    expect(ids(store)).toEqual(['keep']);
    expect(store.getState().activeSessionId).toBe('keep');
  });

  it('does not jump away from a session the user already used', () => {
    const store = setup();
    store.addMessage('user', '我刚问的问题');
    const local = store.getState().activeSessionId;

    store.applyRemoteSessions([
      { session_id: 'remote-new', session_name: '后端更新的会话', create_time: '2026-09-14 08:30:00' },
    ]);

    expect(store.getState().activeSessionId).toBe(local);
    expect(store.getActiveSession().messages).toHaveLength(1);
  });

  it('keeps an empty session the user created on purpose', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.addMessage('user', '旧话题');
    const previous = store.getState().activeSessionId;
    const fresh = store.createSession();
    expect(store.getActiveSession().id).toBe(fresh.id);

    store.applyRemoteSessions([
      { session_id: 'remote-1', session_name: '服务端的会话', create_time: '2026-09-14 08:00:00' },
    ]);

    expect(ids(store)).toContain(fresh.id);
    expect(store.getState().activeSessionId).toBe(fresh.id);
    expect(ids(store)).toContain(previous);

    // 一旦在里面说过话，就不再是空壳了。
    store.addMessage('user', '新话题');
    expect(store.getSessionById(fresh.id)?.keepEmpty).toBeUndefined();
  });

  it('does not drag the user back on later refreshes', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    const remote = [
      { session_id: 'newest', session_name: '最近的', create_time: '2026-09-14 10:00:00' },
      { session_id: 'older', session_name: '早一点的', create_time: '2026-09-14 09:00:00' },
    ];
    store.applyRemoteSessions(remote);
    expect(store.getState().activeSessionId).toBe('newest');

    expect(store.switchSession('older')).toBe(true);
    store.applyRemoteSessions(remote);

    expect(store.getState().activeSessionId).toBe('older');
  });

  it('does not drag the user back after they already sent a message', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.applyRemoteSessions([
      { session_id: 'first', session_name: '第一个', create_time: '2026-09-14 10:00:00' },
      { session_id: 'second', session_name: '第二个', create_time: '2026-09-14 09:00:00' },
    ]);
    store.switchSession('second');
    store.addMessage('user', '我在这里说话了');

    store.applyRemoteSessions([
      { session_id: 'first', session_name: '第一个', create_time: '2026-09-14 10:00:00' },
      { session_id: 'second', session_name: '第二个', create_time: '2026-09-14 09:00:00' },
    ]);

    expect(store.getState().activeSessionId).toBe('second');
  });
});

describe('标题的来源', () => {
  it('does not let the first message rename a session the backend named', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.applyRemoteSessions([
      { session_id: 's1', session_name: '后端起的名字', create_time: '2026-09-14 10:00:00' },
    ]);
    expect(store.getActiveSession().title).toBe('后端起的名字');

    store.addMessage('user', '这句话本来会把标题顶掉');
    expect(store.getActiveSession().title).toBe('后端起的名字');
  });

  it('follows the backend name until the user renames the session', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.applyRemoteSessions([{ session_id: 's1', session_name: '旧名字' }]);
    store.applyRemoteSessions([{ session_id: 's1', session_name: '后端改了名' }]);
    expect(store.getState().sessions[0].title).toBe('后端改了名');

    store.renameSession('s1', '我自己起的');
    store.applyRemoteSessions([{ session_id: 's1', session_name: '后端又想改' }]);
    expect(store.getState().sessions[0].title).toBe('我自己起的');
  });
});

describe('列表顺序', () => {
  it('keeps the backend array order on the first sync', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    // 后端返回的顺序就是最终顺序：不再按时间戳重排。
    store.applyRemoteSessions([
      { session_id: 'b', session_name: '第二个', create_time: '2026-09-14 09:00:00', last_time: '2026-09-14 09:00:00' },
      { session_id: 'a', session_name: '第一个', create_time: '2026-09-14 10:00:00', last_time: '2026-09-14 10:00:00' },
    ]);
    expect(ids(store)).toEqual(['b', 'a']);
  });

  it('does not reorder on later refreshes', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    const sameTime = '2026-09-14 10:00:00';
    store.applyRemoteSessions([
      { session_id: 'x', session_name: '甲', create_time: sameTime, last_time: sameTime },
      { session_id: 'y', session_name: '乙', create_time: sameTime, last_time: sameTime },
    ]);
    expect(ids(store)).toEqual(['x', 'y']);

    store.applyRemoteSessions([
      { session_id: 'y', session_name: '乙', create_time: sameTime, last_time: sameTime },
      { session_id: 'x', session_name: '甲', create_time: sameTime, last_time: sameTime },
    ]);
    // 顺序由本地活动维护，刷新不重排（否则用户正在看的那条会被顶走）。
    expect(ids(store)).toEqual(['x', 'y']);
  });

  it('moves a session to the top after it is used', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.applyRemoteSessions([
      { session_id: 'newest', session_name: '最新的', create_time: '2026-09-14 10:00:00' },
      { session_id: 'older', session_name: '早一点的', create_time: '2026-09-14 09:00:00' },
    ]);

    store.switchSession('older');
    store.addMessage('user', '在这里说一句话');

    expect(ids(store)).toEqual(['older', 'newest']);
  });

  it('puts a locally created session in front of the backend ones', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.applyRemoteSessions([
      { session_id: 'r1', session_name: '后端会话', create_time: '2026-09-14 10:00:00' },
    ]);

    const created = store.createSession();
    expect(ids(store)).toEqual([created.id, 'r1']);
  });
});

describe('renameSession', () => {
  it('renames a session and flags the title as manually edited', () => {
    const store = setup();
    store.addMessage('user', '原来叫这个名字');
    const id = store.getState().activeSessionId;

    expect(store.renameSession(id, '  我的   分析报告  ')).toBe('我的 分析报告');
    expect(store.getSessionById(id)?.title).toBe('我的 分析报告');
    expect(store.getSessionById(id)?.titleEdited).toBe(true);
  });

  it('rejects a blank title instead of clearing the old one', () => {
    const store = setup();
    store.addMessage('user', '别把我清空');
    const id = store.getState().activeSessionId;

    expect(store.renameSession(id, '   ')).toBeNull();
    expect(store.renameSession(id, '')).toBeNull();
    expect(store.getSessionById(id)?.title).toBe('别把我清空');
    expect(store.getSessionById(id)?.titleEdited).toBeUndefined();
  });

  it('returns null for an unknown session id', () => {
    const store = setup();
    store.addMessage('user', '存在的一条');
    expect(store.renameSession('missing', '新名字')).toBeNull();
    expect(store.renameSession('', '新名字')).toBeNull();
    expect(store.getState().sessions[0].title).toBe('存在的一条');
  });

  it('truncates and stays idempotent for over-long titles', () => {
    const store = setup();
    store.addMessage('user', '起点');
    const id = store.getState().activeSessionId;
    const long = '一二三四五六七八九十'.repeat(6);

    const trimmed = store.renameSession(id, long);
    expect(trimmed).toHaveLength(40);
    expect(store.renameSession(id, trimmed as string)).toBe(trimmed);
  });

  it('is not overwritten by the backend session_name on reconnect', () => {
    const store = setup();
    store.addMessage('user', '第一句话');
    const id = store.getState().activeSessionId;
    store.renameSession(id, '我起的名字');

    store.applyRemoteSessions([
      { session_id: id, session_name: '第一句话', create_time: '2026-09-14 09:44:00' },
    ]);

    expect(store.getSessionById(id)?.title).toBe('我起的名字');
    // 后端的原名还是要记下来，将来同步改名要以它为准。
    expect(store.getSessionById(id)?.remoteName).toBe('第一句话');
  });

  it('is not overwritten by the first-message auto title', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    const fresh = store.createSession();
    expect(store.renameSession(fresh.id, '先起好名字')).toBe('先起好名字');

    store.addMessage('user', '这句话不该变成标题');
    expect(store.getSessionById(fresh.id)?.title).toBe('先起好名字');
  });

  it('does not reorder the list or touch the timestamp', () => {
    const store = setup();
    store.addMessage('user', '第一个话题');
    const older = store.getState().activeSessionId;
    store.createSession();
    store.addMessage('user', '第二个话题');
    const newer = store.getState().activeSessionId;

    expect(ids(store)).toEqual([newer, older]);
    const before = store.getSessionById(older)?.updatedAt;

    store.renameSession(older, '改个名字');

    expect(ids(store)).toEqual([newer, older]);
    expect(store.getSessionById(older)?.updatedAt).toBe(before);
  });

  it('rolls a failed backend rename back, including the edited flag', () => {
    const store = setup();
    store.addMessage('user', '原来的标题');
    const id = store.getState().activeSessionId;
    const previous = store.getSessionById(id)?.title as string;
    expect(store.getSessionById(id)?.titleEdited).toBeUndefined();

    store.renameSession(id, '改过的名字');
    expect(store.getSessionById(id)?.titleEdited).toBe(true);

    expect(store.restoreSessionTitle(id, previous, false)).toBe(true);
    expect(store.getSessionById(id)?.title).toBe(previous);
    expect(store.getSessionById(id)?.titleEdited).toBeUndefined();
  });

  it('keeps the flag when an earlier rename had already succeeded', () => {
    const store = setup();
    store.addMessage('user', '起点');
    const id = store.getState().activeSessionId;

    store.renameSession(id, '第一次改名');
    store.renameSession(id, '第二次改名');
    store.restoreSessionTitle(id, '第一次改名', true);

    expect(store.getSessionById(id)?.title).toBe('第一次改名');
    expect(store.getSessionById(id)?.titleEdited).toBe(true);
  });
});

describe('connection logs', () => {
  it('does not spawn a session for a system or error log', () => {
    const store = setup({ defaultTitle: () => '新对话' });

    store.addMessage('system', 'WebSocket connected.');
    store.addMessage('error', 'Not connected, system request was not sent.');

    // 不该因此冒出一条空会话；消息落进内存兜底就够（界面照样能显示）。
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getActiveSession().messages).toHaveLength(2);
  });

  it('still opens the most recent session when a log arrives before listSessions', () => {
    const store = setup({ defaultTitle: () => '新对话' });
    store.addMessage('system', 'WebSocket connected.');

    store.applyRemoteSessions([
      { session_id: 'newest', session_name: '刚聊的', create_time: '2026-09-15 10:00:00' },
      { session_id: 'older', session_name: '早一点的', create_time: '2026-09-15 09:00:00' },
    ]);

    // 日志不能把「首次落点」用掉：仍然要定位到最近的一条，且不留下幽灵会话。
    expect(ids(store)).toEqual(['newest', 'older']);
    expect(store.getState().activeSessionId).toBe('newest');
    expect(store.getState().systemEvents.map((event) => event.content)).toContain('WebSocket connected.');
  });

  it('still opens a session for the first user message', () => {
    const store = setup();
    store.addMessage('user', '你好');
    expect(store.getState().sessions).toHaveLength(1);
    expect(store.getActiveSession().title).toBe('你好');
  });

  it('does not reorder sessions or rewrite updatedAt when logging system or error messages', () => {
    const store = setup();
    store.applyRemoteSessions([
      { session_id: 'newest', session_name: '最新会话', create_time: '2026-09-15 10:00:00' },
      { session_id: 'older', session_name: '旧会话', create_time: '2026-09-14 09:00:00' },
    ]);
    store.switchSession('older');
    const beforeUpdatedAt = store.getSessionById('older')?.updatedAt;

    store.addMessage('system', 'Connection closed. code=1006');
    store.addMessage('error', 'Not connected.');

    expect(ids(store)).toEqual(['newest', 'older']);
    expect(store.getSessionById('older')?.updatedAt).toBe(beforeUpdatedAt);
  });
});

describe('引用不变性（React 重渲染的前提）', () => {
  function seed() {
    const store = setup();
    store.applyRemoteSessions([
      { session_id: 's1', session_name: '会话', create_time: '2026-09-14 09:00:00' },
    ]);
    const user = store.addMessage('user', '问题');
    const assistant = store.addMessage('assistant', '答案');
    return { store, sessionId: 's1', userId: user.id, assistantId: assistant.id };
  }

  it('changes the session, messages array and target message when streaming appends', () => {
    const { store, sessionId, assistantId } = seed();
    const before = store.getState();
    const sessionBefore = store.getSessionById(sessionId) as ChatSession;
    const messagesBefore = sessionBefore.messages;
    const targetBefore = findMessage(store, sessionId, assistantId) as ChatMessage;
    const otherBefore = messagesBefore.find((message) => message.id !== assistantId) as ChatMessage;

    store.patchMessage(sessionId, assistantId, {
      content: `${targetBefore.content} + 增量`,
      status: 'loading',
    });

    const after = store.getState();
    const sessionAfter = store.getSessionById(sessionId) as ChatSession;
    expect(after.sessions).not.toBe(before.sessions);       // 列表换引用
    expect(sessionAfter).not.toBe(sessionBefore);           // 会话换引用
    expect(sessionAfter.messages).not.toBe(messagesBefore);  // 消息数组换引用
    const targetAfter = findMessage(store, sessionId, assistantId) as ChatMessage;
    expect(targetAfter).not.toBe(targetBefore);             // 目标消息换引用
    expect(targetAfter.content).toBe('答案 + 增量');
    // 没动的那条消息保持原引用，React.memo 才不会被无谓打断。
    expect(sessionAfter.messages.find((message) => message.id === otherBefore.id)).toBe(otherBefore);
  });

  it('changes the message reference when sendStatus flips', () => {
    const { store, sessionId, userId } = seed();
    const userBefore = findMessage(store, sessionId, userId) as ChatMessage;

    store.patchMessage(sessionId, userId, { sendStatus: 'sent' });

    const userAfter = findMessage(store, sessionId, userId) as ChatMessage;
    expect(userAfter).not.toBe(userBefore);
    expect(userAfter.sendStatus).toBe('sent');
  });

  it('changes references when an empty reply is closed away', () => {
    const { store, sessionId, assistantId } = seed();
    const messagesBefore = (store.getSessionById(sessionId) as ChatSession).messages;

    store.removeMessages(sessionId, (message) => message.id === assistantId);

    const sessionAfter = store.getSessionById(sessionId) as ChatSession;
    expect(sessionAfter.messages).not.toBe(messagesBefore);
    expect(sessionAfter.messages.some((message) => message.id === assistantId)).toBe(false);
  });

  it('refuses writes to a session that was already deleted', () => {
    const { store, sessionId } = seed();
    store.removeSession(sessionId);

    // 迟到的事件不能把会话复活：写入直接失败，列表保持为空。
    expect(store.appendMessage(sessionId, { id: 'late', role: 'assistant', content: 'x', time: '' }))
      .toBe(false);
    expect(store.patchMessage(sessionId, 'whatever', { content: 'x' })).toBe(false);
    expect(store.getState().sessions).toHaveLength(0);
  });
});
