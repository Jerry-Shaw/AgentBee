import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatSession } from '../protocol/types';
import { createAppStores, startAppConnection } from '../app/appStores';
import { getBasicSettings } from './chatController';
import { getMessages } from './i18n';
import { mergeLocalAndMemoryMessages } from './memoryHistory';
import { clearToasts } from './toastStore';
import { mergeToolOnlyMessages } from '../utils/mergeToolOnlyMessages';
import {
  createWebSocketConnection,
  createWsAgent,
  validateWebSocketUrl,
} from './wsAgentStore';

let stopApp: (() => void) | undefined;
afterEach(() => {
  stopApp?.();
  stopApp = undefined;
  clearToasts();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const CONNECTION_KEY = 'agentbee.wsConnection.v1';
const DEFAULT_URL = 'ws://127.0.0.1:8686';
const OTHER_URL = 'wss://b.invalid/ws';

function setupBrowser({ token = '', deferSend = false, legacyUrl }: {
  token?: string;
  deferSend?: boolean;
  legacyUrl?: string;
} = {}) {
  vi.useFakeTimers();
  const sockets: FakeWebSocket[] = [];
  class FakeWebSocket {
    static readonly CLOSED = 3;
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;

    readonly [Symbol.toStringTag] = 'WebSocket';

    onclose: ((event: CloseEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onopen: (() => void) | null = null;
    readyState = FakeWebSocket.CONNECTING;
    sent: string[] = [];
    closeCode = 1000;
    closeReason = '';

    constructor(readonly url: string, readonly protocols?: string[]) {
      sockets.push(this);
    }

    close(code = 1000, reason = '') {
      this.readyState = FakeWebSocket.CLOSING;
      this.closeCode = code;
      this.closeReason = reason;
    }

    finishClose(code = this.closeCode) {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({ code, reason: this.closeReason, wasClean: code === 1000 } as CloseEvent);
    }

    open() {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    }

    emit(payload: unknown) {
      this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
    }

    send(payload: string) {
      if (this.readyState !== FakeWebSocket.OPEN) throw new Error('Socket is not open');
      this.sent.push(payload);
    }
  }

  let nextId = 0;
  const storage = new Map<string, string>();
  if (token) storage.set('agentbee.wsToken', token);
  if (legacyUrl !== undefined) storage.set('agentbee.lastUrl', legacyUrl);
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('document', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    visibilityState: 'visible',
  });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    clearTimeout,
    crypto: { randomUUID: () => `uuid-${nextId += 1}` },
    location: { protocol: 'http:' },
    removeEventListener: vi.fn(),
    requestAnimationFrame: deferSend ? (callback: () => void) => setTimeout(callback, 16) : undefined,
    setTimeout,
  });
  return { sockets, storage };
}

function startApp(options?: Parameters<typeof setupBrowser>[0]) {
  const browser = setupBrowser(options);
  const stores = createAppStores();
  stopApp = startAppConnection(stores);
  vi.advanceTimersByTime(0);
  return { ...browser, ...stores };
}

/** Isolated transport tests keep references to a small, controlled session list. */
function setupAgent() {
  const { sockets } = setupBrowser();

  let nextId = 0;
  const makeSession = (id: string): ChatSession => ({
    id,
    title: 'Test',
    createdAt: '',
    updatedAt: '',
    messages: [],
  });
  const sessionList: ChatSession[] = [makeSession('session-1')];
  const session = sessionList[0];
  let activeId = session.id;

  function currentSession(): ChatSession {
    return sessionList.find((item) => item.id === activeId) || sessionList[0];
  }

  function createSession(id: string): ChatSession {
    const created = makeSession(id);
    sessionList.push(created);
    return created;
  }

  function switchTo(id: string) {
    activeId = id;
  }

  const addMessage = vi.fn((
    role: ChatMessage['role'],
    content: string,
    extra: Partial<ChatMessage> = {},
    sessionId?: string,
  ) => {
    const message: ChatMessage = {
      id: `local-${nextId += 1}`,
      role,
      content,
      time: '',
      ...extra,
    };
    (sessionId ? findSession(sessionId) : currentSession())?.messages.push(message);
    return message;
  });
  /**
   * 测试用的写入端：**保持会话对象本身不变**（用例里捕获了 `session` 引用），
   * 但按不可变语义换掉 `messages` 数组和目标 message 对象 —— 和真实 store 一致。
   */
  function findSession(sessionId: string): ChatSession | undefined {
    return sessionList.find((item) => item.id === sessionId);
  }
  const sink = {
    appendMessage(sessionId: string, message: ChatMessage) {
      const target = findSession(sessionId);
      if (!target) return false;
      target.messages = [...target.messages, message];
      return true;
    },
    patchMessage(sessionId: string, messageId: string, patch: Partial<ChatMessage>) {
      const target = findSession(sessionId);
      if (!target) return false;
      let touched = false;
      target.messages = target.messages.map((message) => {
        if (message.id !== messageId) return message;
        touched = true;
        return { ...message, ...patch };
      });
      return touched;
    },
    removeMessages(sessionId: string, predicate: (message: ChatMessage) => boolean) {
      const target = findSession(sessionId);
      if (!target) return false;
      const before = target.messages.length;
      target.messages = target.messages.filter((message) => !predicate(message));
      return target.messages.length !== before;
    },
    setMessages(sessionId: string, messages: ChatMessage[]) {
      const target = findSession(sessionId);
      if (!target) return false;
      target.messages = [...messages];
      return true;
    },
    updateMessages(sessionId: string, mapper: (message: ChatMessage) => ChatMessage) {
      const target = findSession(sessionId);
      if (!target) return false;
      target.messages = target.messages.map(mapper);
      return true;
    },
    patchSession(sessionId: string, patch: Partial<ChatSession>) {
      const target = findSession(sessionId);
      if (!target) return false;
      Object.assign(target, patch);
      return true;
    },
    touchSession(sessionId: string) {
      const target = findSession(sessionId);
      if (target) target.updatedAt = new Date().toISOString();
    },
  };

  const agent = createWsAgent({
    activeSession: () => currentSession(),
    addMessage,
    ensureConversationSession: currentSession,
    getSessionById: (id: string) => sessionList.find((item) => item.id === id) || null,
    sink,
    registerSession: vi.fn(),
    scheduleCreateSession: vi.fn(),
  });

  function emit(payload: unknown) {
    sockets[0].emit(payload);
  }

  function sendUserText(text: string): string {
    agent.sendText(text);
    sockets[0].open();
    const last = JSON.parse(sockets[0].sent[sockets[0].sent.length - 1]);
    return last.messageId as string;
  }

  function assistantOf(messageId: string, sessionId: string = activeId) {
    const target = sessionList.find((item) => item.id === sessionId);
    return target?.messages.find((message) => (
      message.role === 'assistant' && message.messageId === messageId
    ));
  }

  return {
    agent,
    assistantOf,
    createSession,
    emit,
    sendUserText,
    session,
    sessionList,
    sockets,
    switchTo,
  };
}

describe('startup connection', () => {
  it.each(['', 'saved-token'])('automatically starts one connection with the saved credentials %j', (token) => {
    const { agent, controller, sessions, sockets } = startApp({ token });

    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe('ws://127.0.0.1:8686');
    expect(sockets[0].protocols).toEqual(token ? [token] : undefined);
    expect(agent.getState()).toMatchObject({ connecting: true, canSend: false });
    expect(sessions.getState().sessions).toEqual([]);

    sockets[0].open();

    expect(agent.getState()).toMatchObject({ connecting: false, canSend: true, connectionError: null });
    expect(controller.getState().sessionLoading).toBe(true);
    expect(sockets[0].sent.map((frame) => JSON.parse(frame).content.act)).toEqual([
      'getConfig', 'getModels', 'listSessions', 'list',
    ]);
  });

  it('lets a manual login replace an automatic attempt and persists the token only after success', () => {
    const { agent, sockets, storage } = startApp();
    sockets[0].finishClose(1006);
    expect(agent.getState().connectionError).toMatchObject({ kind: 'closed', code: 1006 });
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);

    agent.setWsUrl('ws://localhost:8686');
    agent.setWsToken('new-token');
    agent.connect();
    expect(sockets).toHaveLength(3);
    expect(storage.has(CONNECTION_KEY)).toBe(false);
    sockets[1].finishClose(1006);
    expect(agent.getState().connecting).toBe(true);

    expect(sockets[2]).toMatchObject({ url: 'ws://localhost:8686', protocols: ['new-token'] });
    sockets[2].open();
    expect(agent.getState()).toMatchObject({ canSend: true, connectionError: null });
    expect(JSON.parse(storage.get(CONNECTION_KEY)!)).toEqual({ url: 'ws://localhost:8686', token: 'new-token' });
    vi.advanceTimersByTime(15_000);
    expect(sockets).toHaveLength(3);
  });

  it('requires re-entry of a legacy token whose address was stored separately', () => {
    const { agent, sockets, storage } = startApp({ token: 'old-token', legacyUrl: OTHER_URL });
    expect(sockets[0]).toMatchObject({ url: OTHER_URL, protocols: undefined });
    expect(agent.getState().wsToken).toBe('');
    expect(storage.has(CONNECTION_KEY)).toBe(false);
  });

  it('clears the old token on an address change and uses the verified pair during automatic retries', () => {
    const { agent, sockets, storage } = startApp({ token: 'token-a' });
    sockets[0].open();
    const identity = agent.getConnectionIdentity();
    agent.setWsUrl(OTHER_URL);
    expect(agent.getState()).toMatchObject({ wsUrl: OTHER_URL, wsToken: '', connectionUrl: DEFAULT_URL });
    agent.setWsToken('token-b');
    sockets[0].finishClose(1006);
    vi.advanceTimersByTime(0);

    expect(sockets[1]).toMatchObject({ url: DEFAULT_URL, protocols: ['token-a'] });
    sockets[1].open();
    expect(agent.getConnectionIdentity()).toBe(identity);
    expect(agent.getState()).toMatchObject({ wsUrl: OTHER_URL, wsToken: 'token-b', connectionDraftChanged: true });
    expect(JSON.parse(storage.get(CONNECTION_KEY)!)).toEqual({ url: DEFAULT_URL, token: 'token-a' });
  });

  it.each(['failed', 'cancelled'])('keeps the last successful pair on reload after a %s change', (outcome) => {
    const { agent, sockets, storage } = startApp({ token: 'token-a' });
    sockets[0].open();
    agent.setWsUrl(OTHER_URL);
    agent.setWsToken('token-b');
    expect(agent.connect()).toBe(true);
    const unverified = sockets[1];
    expect(unverified).toMatchObject({ url: OTHER_URL, protocols: ['token-b'] });

    if (outcome === 'failed') {
      unverified.finishClose(1006);
      agent.setWsUrl('wss://unsubmitted.invalid/ws');
      agent.setWsToken('unsubmitted-token');
      vi.advanceTimersByTime(0);
      expect(sockets.at(-1)).toMatchObject({ url: OTHER_URL, protocols: ['token-b'] });
    } else {
      agent.cancelConnect(OTHER_URL, 'token-b');
      unverified.open();
      unverified.finishClose();
      vi.advanceTimersByTime(1_000);
      expect(sockets).toHaveLength(2);
      expect(agent.getState()).toMatchObject({ connectionUrl: DEFAULT_URL, autoConnectPaused: true });
    }

    expect(JSON.parse(storage.get(CONNECTION_KEY)!)).toEqual({ url: DEFAULT_URL, token: 'token-a' });
    stopApp?.();
    stopApp = startAppConnection(createAppStores());
    vi.advanceTimersByTime(0);
    expect(sockets.at(-1)).toMatchObject({ url: DEFAULT_URL, protocols: ['token-a'] });
  });

  it('reconnects immediately after a manual disconnect and ignores late close events', () => {
    const { agent, sockets } = startApp();
    const previous = sockets[0];
    previous.open();
    agent.disconnect();
    expect(agent.getState().connecting).toBe(false);

    expect(agent.connect()).toBe(true);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    previous.finishClose();
    vi.advanceTimersByTime(1_000);

    expect(sockets).toHaveLength(2);
    expect(agent.getState()).toMatchObject({ canSend: true, connectionError: null });
  });

  it.each([
    { label: 'server', url: OTHER_URL },
    { label: 'login', url: DEFAULT_URL },
  ])('keeps sessions and config on a matching reconnect but clears them when the $label changes', ({ url }) => {
    const { agent, controller, sessions, sockets } = startApp({ token: 'token-a' });
    const original = sockets[0];
    original.open();
    const identity = agent.getConnectionIdentity();
    original.emit({ type: 'memory', act: 'listSessions', sessions: [{ session_id: 'from-a', session_name: 'A' }] });
    original.emit({
      type: 'memory', act: 'read', session_id: 'from-a', window_type: 0, worker_name: 'AgentBee',
      data: [{ create_id: 87, role: 'user', data: { content: 'A history' } }],
    });
    original.emit({ type: 'setting', act: 'getConfig', status: 'success', content: { agent_llm: { model_id: 'a-model' } } });
    agent.sendText('A conversation');
    const { sessionId, messageId } = JSON.parse(original.sent.at(-1)!);
    original.emit({ type: 'content', sessionId, messageId, data: 'A reply' });
    original.emit({ type: 'end', sessionId, messageId });

    original.finishClose(1006);
    vi.advanceTimersByTime(0);
    sockets[1].open();
    expect(agent.getConnectionIdentity()).toBe(identity);
    expect(controller.getState().memoryRecords[0]?.content).toBe('A history');
    expect(sessions.getSessionById('from-a')?.messages).toContainEqual(expect.objectContaining({ content: 'A reply' }));
    expect(getBasicSettings(controller.getState().agentConfig).modelName).toBe('a-model');

    agent.setWsUrl(url);
    agent.setWsToken('token-b');
    expect(agent.connect()).toBe(true);
    sockets[2].open();

    expect(agent.getConnectionIdentity()).not.toBe(identity);
    expect(controller.getState().memoryRecords).toEqual([]);
    expect(sessions.getSessionById('from-a')).toBeNull();
    expect(getBasicSettings(controller.getState().agentConfig).modelName).not.toBe('a-model');
    expect(sockets[2].sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.sessionId === 'from-a')).toEqual([]);
  });
});

describe('chat with the app stores', () => {
  it('sends each history request ID inside content and only consumes a matching top-level echo', () => {
    const { controller, sockets } = startApp();
    const socket = sockets[0];
    socket.open();
    socket.emit({ type: 'memory', act: 'listSessions', sessions: [{ session_id: 'A', session_name: 'A' }] });
    const latestRead = () => socket.sent.map(frame => JSON.parse(frame)).filter(frame => frame.content?.act === 'read').at(-1);
    const first = latestRead();
    expect(first).toMatchObject({ sessionId: 'A', content: { requestId: expect.any(String), create_id: 0, length: 30 } });
    const reply = (requestId: string, data: unknown[]) => socket.emit({
      type: 'memory', act: 'read', session_id: 'A', window_type: 0, worker_name: 'AgentBee', requestId, data,
    });
    reply(first.content.requestId, Array.from({ length: 30 }, (_, i) => ({
      create_id: 100 + i, role: 'assistant', data: { tools: { id: String(i), name: 'Test' } },
    })));
    const next = latestRead();
    expect(next).toMatchObject({ content: { requestId: expect.any(String), create_id: 100, length: 15 } });
    expect(next.content.requestId).not.toEqual(first.content.requestId);
    reply(first.content.requestId, [{ create_id: 88, role: 'user', data: { content: 'late' } }]);
    expect(controller.getState().memoryRecords).toEqual([]);
    reply(next.content.requestId, [{ create_id: 99, role: 'user', data: { content: 'correct' } }]);
    expect(controller.getState().memoryRecords).toHaveLength(31);
    expect(controller.getState().memoryRecords[0]?.content).toBe('correct');
  });

  it.each(['on a fresh start', 'after deleting the last session'])('streams the first message into a real session %s', (setup) => {
    const { agent, controller, sessions, sockets } = startApp({ deferSend: true });
    const socket = sockets[0];
    socket.open();
    if (setup === 'after deleting the last session') {
      socket.emit({ type: 'memory', act: 'listSessions', sessions: [{ session_id: 'old', session_name: 'Old' }] });
      controller.requestSessionDelete('old');
      controller.confirmSessionDelete();
      socket.emit({ type: 'memory', act: 'deleteSession', status: 'success' });
    } else {
      socket.emit({ type: 'memory', act: 'listSessions', sessions: [] });
    }
    expect(sessions.getState().sessions).toEqual([]);
    const fallbackId = sessions.getActiveSession().id;

    expect(agent.sendText('first question')).toBe(true);
    const realId = sessions.getState().activeSessionId;
    expect(realId).not.toBe(fallbackId);
    expect(sessions.getSessionById(realId)?.messages).toEqual([
      expect.objectContaining({ role: 'user', sendStatus: 'sending' }),
      expect.objectContaining({ role: 'assistant', status: 'loading' }),
    ]);

    vi.advanceTimersByTime(20);
    const chat = JSON.parse(socket.sent.at(-1)!);
    expect(chat).toMatchObject({ type: 'chat', sessionId: realId });
    const marker = { sessionId: realId, messageId: chat.messageId, sender: 'AgentBee', isSubTalk: 0 };
    socket.emit({ ...marker, type: 'content', data: 'First ' });
    socket.emit({ ...marker, type: 'content', data: 'reply' });
    socket.emit({ ...marker, type: 'end' });

    const visible = mergeLocalAndMemoryMessages(controller.getLocalMainMessages(), []);
    expect(visible).toEqual([
      expect.objectContaining({ messageId: chat.messageId, role: 'user', sendStatus: 'sent' }),
      expect.objectContaining({ messageId: chat.messageId, role: 'assistant', content: 'First reply', status: 'done' }),
    ]);
    expect(sessions.getSessionById(fallbackId)).toBeNull();
    expect(agent.getState()).toMatchObject({ hasPendingTurns: false, streamingSessionIds: [] });
  });

  it('matches the unscoped reset reply to its real session while another turn is waiting', () => {
    const { agent, sessions, sockets } = startApp();
    const socket = sockets[0];
    socket.open();
    socket.emit({ type: 'memory', act: 'listSessions', sessions: [] });
    const fallbackId = sessions.getActiveSession().id;

    agent.sendText('/reset');
    const reset = JSON.parse(socket.sent.at(-1)!);
    expect(reset.sessionId).not.toBe(fallbackId);
    expect(reset.content).toEqual([{ type: 'text', text: '/reset' }]);
    const other = sessions.createSession();
    agent.sendText('an unrelated chat');
    socket.emit({ type: 'message', status: 'success', act: 'reset', content: 'Context reset.' });

    expect(sessions.getSessionById(reset.sessionId)?.messages).toEqual([
      expect.objectContaining({ role: 'assistant', content: 'Context reset.', status: 'done' }),
    ]);
    expect(agent.getState().streamingSessionIds).toEqual([other.id]);
  });

  it('settles an edited and resent /reset when PHP replies without routing IDs', () => {
    const { agent, sessions, sockets } = startApp();
    const socket = sockets[0];
    socket.open();
    agent.sendText('original');
    const { sessionId, messageId } = JSON.parse(socket.sent.at(-1)!);
    socket.emit({ type: 'content', sessionId, messageId, data: 'Original reply.' });
    socket.emit({ type: 'end', sessionId, messageId });
    const user = sessions.getActiveSession().messages.find((message) => message.role === 'user')!;

    expect(sessions.updateMessageContent(user.id, '/reset')).toBeTruthy();
    agent.resendEditedText(user.id, '/reset');
    const reset = JSON.parse(socket.sent.at(-1)!);
    expect(reset.content).toEqual([{ type: 'text', text: '/reset' }]);
    const other = sessions.createSession();
    agent.sendText('unrelated chat');
    socket.emit({ type: 'message', status: 'success', act: 'reset', content: 'Context reset.' });

    expect(sessions.getSessionById(sessionId)?.messages).toContainEqual(expect.objectContaining({
      role: 'assistant', content: 'Context reset.', messageId: reset.messageId, status: 'done',
    }));
    expect(agent.getState().streamingSessionIds).toEqual([other.id]);
  });

  it('treats the unscoped idle reply to an attachment-only request as terminal', () => {
    const { agent, sessions, sockets } = startApp();
    const socket = sockets[0];
    socket.open();
    agent.sendText('', [{ id: 'attachment', name: 'empty.txt', size: 0, type: 'text/plain', base64: '' }]);
    socket.emit({ type: 'message', status: 'success', act: 'idle', content: 'Ready for a message.' });

    expect(sessions.getActiveSession().messages).toContainEqual(expect.objectContaining({
      role: 'assistant', content: 'Ready for a message.', status: 'done',
    }));
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it('waits for the pre-ack turn, then sends the queued draft on the replacement socket to its original session', () => {
    const { agent, controller, sessions, sockets } = startApp({ deferSend: true });
    const oldSocket = sockets[0];
    oldSocket.open();
    const first = { session_id: 's1', session_name: 'First' };
    const second = { session_id: 's2', session_name: 'Second' };
    oldSocket.emit({ type: 'memory', act: 'listSessions', sessions: [first, second] });

    controller.selectComposerModel('selected-model');
    expect(JSON.parse(oldSocket.sent.at(-1)!)).toMatchObject({
      type: 'setting', content: { act: 'saveConfig', data: { agent_llm: { model_id: 'selected-model' } } },
    });
    expect(getBasicSettings(controller.getState().agentConfig).modelName).toBe('selected-model');
    agent.sendText('before the save receipt');
    oldSocket.emit({ type: 'setting', act: 'saveConfig', status: 'success', content: 'config-hash' });
    expect(oldSocket.closeReason).toBe('');

    vi.advanceTimersByTime(20);
    const chat = JSON.parse(oldSocket.sent.at(-1)!);
    expect(chat).toMatchObject({ type: 'chat', sessionId: 's1' });
    oldSocket.emit({ type: 'content', sessionId: 's1', messageId: chat.messageId, data: 'Old socket reply' });

    controller.selectSession('s2');
    const dispatched = vi.fn();
    expect(agent.sendText('after the save receipt', [], dispatched)).toBe(true);
    expect(dispatched).not.toHaveBeenCalled();
    expect(oldSocket.closeReason).toBe('');

    oldSocket.emit({ type: 'end', sessionId: 's1', messageId: chat.messageId });
    expect(sessions.getSessionById('s1')?.messages).toContainEqual(expect.objectContaining({
      role: 'assistant', content: 'Old socket reply', status: 'done',
    }));
    expect(oldSocket.closeReason).toBe('Reconnecting');
    expect(controller.getState().memoryLoading).toBe(false);
    controller.selectSession('s1');
    oldSocket.finishClose();
    expect(sockets).toHaveLength(2);

    const replacement = sockets[1];
    replacement.open();
    expect(dispatched).not.toHaveBeenCalled();
    // A list snapshot can arrive ahead of the queued chat's first outbound frame.
    replacement.emit({ type: 'memory', act: 'listSessions', sessions: [first] });
    expect(sessions.getState().activeSessionId).toBe('s1');
    expect(controller.getState().memoryLoading).toBe(true);
    replacement.emit({ type: 'memory', act: 'read', session_id: 's2', window_type: 0, worker_name: 'AgentBee', data: [] });
    expect(controller.getState().memoryLoading).toBe(true);
    replacement.emit({ type: 'memory', act: 'read', session_id: 's1', window_type: 0, worker_name: 'AgentBee', data: [] });
    expect(controller.getState().memoryLoading).toBe(false);

    vi.advanceTimersByTime(20);
    expect(dispatched).toHaveBeenCalledExactlyOnceWith(true);
    const queuedChat = JSON.parse(replacement.sent.at(-1)!);
    expect(queuedChat).toMatchObject({ type: 'chat', sessionId: 's2' });
    replacement.emit({ type: 'content', sessionId: 's2', messageId: queuedChat.messageId, data: 'Replacement reply' });
    replacement.emit({ type: 'end', sessionId: 's2', messageId: queuedChat.messageId });
    expect(sessions.getSessionById('s2')?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', sendStatus: 'sent' }),
      expect.objectContaining({ role: 'assistant', content: 'Replacement reply', status: 'done' }),
    ]));
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it('uses one replacement socket when a draft is submitted during the close handshake', () => {
    const { agent, controller, sessions, sockets } = startApp();
    sockets[0].open();
    controller.selectComposerModel('selected-model');
    sockets[0].emit({ type: 'setting', act: 'saveConfig', status: 'success', content: 'config-hash' });
    const dispatched = vi.fn();
    expect(agent.sendText('while closing', [], dispatched)).toBe(true);
    expect(sockets).toHaveLength(1);
    expect(dispatched).not.toHaveBeenCalled();

    sockets[0].finishClose();
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    expect(dispatched).toHaveBeenCalledExactlyOnceWith(true);
    const chat = JSON.parse(sockets[1].sent.at(-1)!);
    expect(chat).toMatchObject({ type: 'chat', sessionId: sessions.getState().activeSessionId });
    sockets[1].emit({ type: 'content', sessionId: chat.sessionId, messageId: chat.messageId, data: 'Reply' });
    sockets[1].emit({ type: 'end', sessionId: chat.sessionId, messageId: chat.messageId });
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it('blocks additional configuration saves until a delayed model reconnect succeeds', () => {
    const { agent, controller, sockets } = startApp({ token: 'token-a' });
    const socket = sockets[0];
    socket.open();
    const identity = agent.getConnectionIdentity();
    agent.sendText('running');
    const { sessionId, messageId } = JSON.parse(socket.sent.at(-1)!);
    controller.selectComposerModel('model-B');
    socket.emit({ type: 'setting', act: 'saveConfig', status: 'success', content: 'hash-B' });
    expect(agent.getState().reconnectPending).toBe(true);

    agent.setWsUrl(OTHER_URL);
    agent.setWsToken('token-b');
    controller.selectComposerModel('model-C');
    controller.saveServerConfig();
    expect(agent.sendSettingAct('saveConfig', {})).toBe(false);
    expect(getBasicSettings(controller.getState().agentConfig).modelName).toBe('model-B');
    expect(socket.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.content.act === 'saveConfig')).toHaveLength(1);

    socket.emit({ type: 'end', sessionId, messageId });
    socket.finishClose();
    expect(agent.getState().reconnectPending).toBe(true);
    expect(sockets[1]).toMatchObject({ url: DEFAULT_URL, protocols: ['token-a'] });
    sockets[1].open();
    expect(agent.getState().reconnectPending).toBe(false);
    expect(agent.getConnectionIdentity()).toBe(identity);
    controller.selectComposerModel('model-C');
    expect(JSON.parse(sockets[1].sent.at(-1)!)).toMatchObject({
      type: 'setting', content: { act: 'saveConfig', data: { agent_llm: { model_id: 'model-C' } } },
    });
  });

  it.each(['rejected', 'timed out'])('allows retry after a model save is %s', (outcome) => {
    const { controller, sockets } = startApp();
    const socket = sockets[0];
    socket.open();
    socket.emit({ type: 'setting', act: 'getConfig', status: 'success', content: { agent_llm: { model_id: 'original' } } });
    controller.selectComposerModel('selected-model');
    expect(controller.getState().configSaving).toBe(true);

    if (outcome === 'rejected') {
      socket.emit({ type: 'setting', act: 'saveConfig', status: 'error', error: 'Save rejected' });
    } else {
      vi.advanceTimersByTime(15_000);
    }
    expect(controller.getState()).toMatchObject({ configSaving: false, settingStatusTone: 'error' });
    expect(getBasicSettings(controller.getState().agentConfig).modelName).toBe('original');
    expect(socket.closeReason).toBe('');

    controller.selectComposerModel('selected-model');
    expect(controller.getState().configSaving).toBe(true);
    expect(JSON.parse(socket.sent.at(-1)!).content.act).toBe('saveConfig');
  });

  it('emits a read-only reminder after 5 minutes of silence and settles partial replies on disconnect', () => {
    const { agent, sessions, sockets } = startApp();
    const socket = sockets[0];
    socket.open();
    agent.sendText('first');
    const first = JSON.parse(socket.sent.at(-1)!);
    socket.emit({ type: 'content', sessionId: first.sessionId, messageId: first.messageId, data: 'Partial' });
    vi.advanceTimersByTime(5 * 60_000 + 50);
    expect(sessions.getActiveSession().messages).toContainEqual(expect.objectContaining({
      messageId: first.messageId, content: 'Partial', status: 'loading',
    }));
    expect(sessions.getActiveSession().messages).toContainEqual(expect.objectContaining({
      role: 'system', content: getMessages().responseTimeout,
    }));
    expect(agent.getState().hasPendingTurns).toBe(true);

    agent.sendText('second');
    const second = JSON.parse(socket.sent.at(-1)!);
    socket.emit({ type: 'content', sessionId: second.sessionId, messageId: second.messageId, data: 'Interrupted' });
    socket.finishClose(1006);
    expect(sessions.getActiveSession().messages).toContainEqual(expect.objectContaining({
      messageId: first.messageId, content: 'Partial', status: 'stopped',
    }));
    expect(sessions.getActiveSession().messages).toContainEqual(expect.objectContaining({
      messageId: second.messageId, content: 'Interrupted', status: 'stopped',
    }));
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it('settles a failed socket write and keeps an unscoped warning from ending another turn', () => {
    const { agent, sessions, sockets } = startApp();
    const socket = sockets[0];
    socket.open();
    const send = socket.send.bind(socket);
    vi.spyOn(socket, 'send').mockImplementation((frame) => {
      if (JSON.parse(frame).content?.[0]?.text === 'failed write') throw new Error('write failed');
      send(frame);
    });
    agent.sendText('failed write');
    expect(sessions.getActiveSession().messages).toEqual([
      expect.objectContaining({ role: 'user', sendStatus: 'failed' }),
      expect.objectContaining({ role: 'assistant', status: 'error' }),
    ]);
    expect(agent.getState().hasPendingTurns).toBe(false);

    agent.sendText('retry');
    const chat = JSON.parse(socket.sent.at(-1)!);
    socket.emit({ type: 'error', error: 'Attachment warning' });
    expect(agent.getState().hasPendingTurns).toBe(true);
    socket.emit({ type: 'content', sessionId: chat.sessionId, messageId: chat.messageId, data: 'Reply' });
    socket.emit({ type: 'end', sessionId: chat.sessionId, messageId: chat.messageId });
    expect(sessions.getActiveSession().messages).toContainEqual(expect.objectContaining({
      messageId: chat.messageId, content: 'Reply', status: 'done',
    }));
  });
});

describe('close event handling', () => {
  it('keeps an already finished reply when a stale close arrives', () => {
    const { assistantOf, emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('first question');

    emit({ type: 'content', messageId, data: 'first answer' });
    emit({ type: 'end', messageId });
    expect(assistantOf(messageId)?.content).toBe('first answer');
    expect(assistantOf(messageId)?.status).toBe('done');

    // 后端在下一条用户消息前，会对残留的 curr_message_id 补发一次 close。
    const before = session.messages.length;
    emit({ type: 'close', messageId });

    expect(assistantOf(messageId)?.content).toBe('first answer');
    expect(session.messages).toHaveLength(before);
  });

  it('stops an in-flight reply but keeps what already streamed', () => {
    const { assistantOf, emit, sendUserText } = setupAgent();
    const messageId = sendUserText('second question');

    emit({ type: 'content', messageId, data: 'partial answer' });
    // tool_result 会先把缓冲的 content 同步 flush 出来。
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });
    expect(assistantOf(messageId)?.content).toBe('partial answer');

    emit({ type: 'close', messageId });

    expect(assistantOf(messageId)?.content).toBe('partial answer');
    expect(assistantOf(messageId)?.status).toBe('stopped');
  });

  it('still removes an empty reply that never produced anything', () => {
    const { assistantOf, emit, sendUserText } = setupAgent();
    const messageId = sendUserText('third question');

    expect(assistantOf(messageId)).toBeTruthy();
    emit({ type: 'close', messageId });

    expect(assistantOf(messageId)).toBeUndefined();
  });
});

describe('abort event handling', () => {
  // 服务端停止生成后的回执（原样取自后端）：
  // {"create_id":…,"type":"abort","data":{"message":"已停止生成"},"sessionId":…,"messageId":…}
  function abortEvent(messageId: string, sessionId: string) {
    return {
      create_id: 1793170257747867,
      type: 'abort',
      data: { message: '已停止生成' },
      sender: 'Agent',
      isSubTalk: 0,
      workerName: 'Agent',
      workerRole: 'Assistant',
      sessionId,
      messageId,
      WindowName: '蜂小秘 - AgentBee',
    };
  }

  it('finishes the aborted turn as stopped instead of dumping the raw payload', () => {
    const { assistantOf, emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('要停的问题');

    emit({ type: 'content', messageId, data: '流到一半的回答' });
    // tool_result 会先把缓冲的 content 同步 flush 出来。
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });

    const before = session.messages.length;
    emit(abortEvent(messageId, session.id));

    expect(assistantOf(messageId)?.content).toBe('流到一半的回答');
    expect(assistantOf(messageId)?.status).toBe('stopped');
    expect(assistantOf(messageId)?.statusMessage).toBe('已停止生成');
    // 兜底分支会把整包 JSON 当正文再推一条 assistant 消息。
    expect(session.messages).toHaveLength(before);
    expect(assistantOf(messageId)?.content).not.toContain('已停止生成');
  });

  it('keeps an empty turn and shows the server abort message', () => {
    const { assistantOf, emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('立刻停掉');

    expect(assistantOf(messageId)).toBeTruthy();
    emit(abortEvent(messageId, session.id));

    // 不能把空壳删掉：用户点停止后至少要看到「已停止生成」。
    expect(assistantOf(messageId)?.status).toBe('stopped');
    expect(assistantOf(messageId)?.statusMessage).toBe('已停止生成');
  });

  it('closes the single loading turn when the abort messageId does not match', () => {
    const { assistantOf, emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('messageId 对不上');
    emit({ type: 'content', messageId, data: 'partial' });
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });

    emit(abortEvent('different-id', session.id));

    expect(assistantOf(messageId)?.status).toBe('stopped');
    expect(assistantOf(messageId)?.statusMessage).toBe('已停止生成');
  });

  it('ignores an abort receipt after the turn already finished', () => {
    const { assistantOf, emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('已经结束');
    emit({ type: 'content', messageId, data: 'done' });
    emit({ type: 'end', messageId });

    emit(abortEvent(messageId, session.id));

    expect(assistantOf(messageId)?.status).toBe('done');
    expect(assistantOf(messageId)?.statusMessage).toBeUndefined();
  });

  it('renders abort feedback when the turn already ended before the stop click', () => {
    const { agent, assistantOf, emit, sendUserText, session, sockets } = setupAgent();
    const messageId = sendUserText('已经 end 的轮次');
    emit({
      type: 'tool_calls',
      messageId,
      data: [{ id: 'call-1', function: { name: 'Memory-read', arguments: '{}' } }],
    });
    emit({
      type: 'tool_result',
      messageId,
      data: { id: 'call-1', name: 'Memory-read', content: '{}' },
    });
    emit({ type: 'end', messageId });
    expect(assistantOf(messageId)?.status).toBe('done');

    // 用户点停止时这一轮已经被 end 收尾；停止请求要记住目标，回执到达后仍给出反馈。
    agent.stopCurrent();
    const abortPayload = JSON.parse(sockets[0].sent[sockets[0].sent.length - 1]);
    expect(abortPayload).toMatchObject({ type: '/abort', sessionId: session.id, messageId });

    emit(abortEvent(messageId, session.id));
    expect(assistantOf(messageId)?.status).toBe('stopped');
    expect(assistantOf(messageId)?.statusMessage).toBe('已停止生成');
  });

  it('routes the abort receipt to the session that owns the turn', () => {
    const { assistantOf, createSession, emit, sendUserText, session, switchTo } = setupAgent();
    const messageId = sendUserText('第一个会话的问题');
    emit({ type: 'content', messageId, data: 'half' });

    switchTo(createSession('session-2').id);
    emit(abortEvent(messageId, session.id));

    expect(assistantOf(messageId, session.id)?.status).toBe('stopped');
    expect(assistantOf(messageId, 'session-2')).toBeUndefined();
  });
});

describe('error event handling', () => {
  it('shows an upstream error wrapped in data.message and ends the turn', () => {
    const { agent, assistantOf, emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('question');
    emit({ type: 'error', sessionId: session.id, messageId, data: {
      message: { type: 'overloaded_error', message: 'Model is overloaded.' },
    } });

    expect(assistantOf(messageId)).toBeUndefined();
    expect(agent.getState().hasPendingTurns).toBe(false);
    expect(session.messages).toContainEqual(expect.objectContaining({
      role: 'error', content: 'Model is overloaded. (overloaded_error)',
    }));
  });

  it('renders data.message as the error text', () => {
    const { emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('会失败的问题');

    emit({
      type: 'error',
      data: { message: '模型调用失败' },
      sessionId: session.id,
      messageId,
    });

    const error = session.messages.find((item) => item.role === 'error');
    expect(error?.content).toBe('模型调用失败');
  });

  it('renders a string data payload as the error text', () => {
    const { emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('会失败的问题');

    emit({
      type: 'error',
      data: '网络错误',
      sessionId: session.id,
      messageId,
    });

    const error = session.messages.find((item) => item.role === 'error');
    expect(error?.content).toBe('网络错误');
  });
});

describe('stream content without a message id', () => {
  it('does not create a ghost assistant message when no turn is pending', () => {
    const { agent, emit, session, sendUserText } = setupAgent();
    const messageId = sendUserText('question');

    emit({ type: 'content', messageId, data: 'answer' });
    emit({ type: 'end', messageId });

    const settledCount = session.messages.filter((message) => message.role === 'assistant').length;
    expect(agent.getState().hasPendingTurns).toBe(false);

    // 没有 messageId 的零散内容，且此刻没有在等待的轮次。
    emit({ type: 'content', data: 'stray chunk' });
    emit({ type: 'content', messageId: null, data: 'another stray chunk' });

    expect(session.messages.filter((message) => message.role === 'assistant')).toHaveLength(settledCount);
    expect(agent.getState().hasPendingTurns).toBe(false);
  });
});

describe('switching sessions while a turn is streaming', () => {
  it('keeps streaming into the session that started the turn', () => {
    const { agent, assistantOf, createSession, emit, sendUserText, switchTo } = setupAgent();
    const messageId = sendUserText('第一个会话的问题');

    emit({ type: 'content', messageId, data: 'part 1' });
    // tool_result 会把缓冲的 content 同步 flush 出来。
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });
    expect(assistantOf(messageId, 'session-1')?.content).toBe('part 1');
    expect(agent.getState().streamingSessionIds).toEqual(['session-1']);

    // 用户在这一轮还没结束时切到另一个会话。
    const second = createSession('session-2');
    switchTo(second.id);

    emit({ type: 'content', messageId, data: ' part 2' });
    emit({ type: 'end', messageId });

    // 内容必须落回发起这一轮的会话，而不是切过去之后当前的那个。
    expect(assistantOf(messageId, 'session-1')?.content).toBe('part 1 part 2');
    expect(assistantOf(messageId, 'session-1')?.status).toBe('done');
    expect(assistantOf(messageId, 'session-2')).toBeUndefined();
    expect(second.messages.filter((message) => message.role === 'assistant')).toHaveLength(0);
    expect(agent.getState().streamingSessionIds).toEqual([]);
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it('closes the turn in its own session after switching away', () => {
    const { assistantOf, createSession, emit, sendUserText, switchTo } = setupAgent();
    const messageId = sendUserText('第二个会话的问题');

    emit({ type: 'content', messageId, data: 'half' });
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });

    switchTo(createSession('session-2').id);
    emit({ type: 'close', messageId });

    expect(assistantOf(messageId, 'session-1')?.content).toBe('half');
    expect(assistantOf(messageId, 'session-1')?.status).toBe('stopped');
  });

  it('stops the turn of the session it belongs to, not the one on screen', () => {
    const { agent, assistantOf, createSession, emit, sendUserText, sockets, switchTo } = setupAgent();
    const messageId = sendUserText('要停的问题');
    emit({ type: 'content', messageId, data: 'x' });
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });

    switchTo(createSession('session-2').id);
    agent.stopCurrent();

    const abortPayload = JSON.parse(sockets[0].sent[sockets[0].sent.length - 1]);
    expect(abortPayload).toMatchObject({ type: '/abort', sessionId: 'session-1', messageId });
    // 本地不预判停止，等服务端 abort 回执。
    expect(assistantOf(messageId, 'session-1')?.status).toBe('loading');
    emit({ type: 'abort', sessionId: 'session-1', messageId });
    expect(assistantOf(messageId, 'session-1')?.status).toBe('stopped');
  });

  it('keeps the turn loading until the server confirms the abort', () => {
    const { agent, assistantOf, emit, sendUserText, session } = setupAgent();
    const messageId = sendUserText('要停的问题');
    emit({ type: 'content', messageId, data: 'partial' });
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });

    agent.stopCurrent();

    // 回执到达前保持 loading，也不写本地 "Stop request sent." 日志。
    expect(assistantOf(messageId)?.status).toBe('loading');
    expect(session.messages.some((item) => item.content === 'Stop request sent.')).toBe(false);
    expect(agent.getState().hasPendingTurns).toBe(true);

    // 停止请求发出后、回执回来前，服务端仍可能推内容；照常展示。
    emit({ type: 'content', messageId, data: ' still streaming' });
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });
    expect(assistantOf(messageId)?.content).toBe('partial still streaming');
    expect(assistantOf(messageId)?.status).toBe('loading');

    // 最终以服务端 abort 回执为准。
    emit({ type: 'abort', sessionId: session.id, messageId });
    expect(assistantOf(messageId)?.status).toBe('stopped');
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it('sends the chat payload with the session active at send time', () => {
    const { agent, createSession, sendUserText, sessionList, sockets, switchTo } = setupAgent();
    const firstId = sessionList[0].id;

    sendUserText('第一个会话的问题');
    expect(JSON.parse(sockets[0].sent[sockets[0].sent.length - 1]))
      .toMatchObject({ type: 'chat', sessionId: firstId });

    const second = createSession('session-2');
    switchTo(second.id);
    agent.sendText('第二个会话的问题');

    expect(JSON.parse(sockets[0].sent[sockets[0].sent.length - 1]))
      .toMatchObject({ type: 'chat', sessionId: 'session-2' });
    expect(second.messages.filter((item) => item.role === 'user'))
      .toHaveLength(1);
  });

  it('drops events for a turn whose session is gone instead of resurrecting it', () => {
    const { agent, emit, sendUserText, sessionList } = setupAgent();
    const messageId = sendUserText('会被删掉的会话');
    emit({ type: 'content', messageId, data: 'x' });
    emit({ type: 'tool_result', messageId, data: { name: 'X', content: 'ok' } });

    sessionList.splice(0, sessionList.length);

    expect(() => emit({ type: 'content', messageId, data: 'late chunk' })).not.toThrow();
    expect(() => emit({ type: 'end', messageId })).not.toThrow();
    expect(agent.getState().hasPendingTurns).toBe(false);
  });
});

describe('validateWebSocketUrl', () => {
  it('accepts ws and wss URLs on an HTTP page', () => {
    expect(validateWebSocketUrl('ws://127.0.0.1:8686', 'http:')).toBeNull();
    expect(validateWebSocketUrl('wss://agent.example.test/socket', 'http:')).toBeNull();
  });

  it('accepts wss on an HTTPS page', () => {
    expect(validateWebSocketUrl('wss://agent.example.test/socket', 'https:')).toBeNull();
  });

  it('reports malformed and unsupported URLs', () => {
    expect(validateWebSocketUrl('127.0.0.1:8686', 'http:')?.kind).toBe('invalid-url');
    expect(validateWebSocketUrl('https://agent.example.test', 'http:')?.kind).toBe('invalid-url');
  });

  it('reports insecure ws from an HTTPS page as mixed content', () => {
    expect(validateWebSocketUrl('ws://agent.example.test/socket', 'https:')?.kind).toBe('mixed-content');
  });
});

describe('createWebSocketConnection', () => {
  it('omits the subprotocol argument when the token is empty', () => {
    const calls: Array<[string, string | string[] | undefined]> = [];
    class FakeWebSocket {
      constructor(url: string, protocols?: string | string[]) {
        calls.push([url, protocols]);
      }
    }

    createWebSocketConnection(
      'ws://127.0.0.1:8686',
      '   ',
      FakeWebSocket as unknown as typeof WebSocket,
    );

    expect(calls).toEqual([['ws://127.0.0.1:8686', undefined]]);
  });

  it('uses a non-empty token as the WebSocket subprotocol', () => {
    const calls: Array<[string, string | string[] | undefined]> = [];
    class FakeWebSocket {
      constructor(url: string, protocols?: string | string[]) {
        calls.push([url, protocols]);
      }
    }

    createWebSocketConnection(
      'wss://agent.example.test/socket',
      ' token-value ',
      FakeWebSocket as unknown as typeof WebSocket,
    );

    expect(calls).toEqual([['wss://agent.example.test/socket', ['token-value']]]);
  });
});

describe('sendText reconnect dispatch', () => {
  it('opens one connection and sends the queued message only after it is open', () => {
    const { agent, session, sockets } = setupAgent();
    const dispatched = vi.fn();

    expect(agent.sendText('send after reconnect', [], dispatched)).toBe(true);
    expect(sockets).toHaveLength(1);
    expect(session.messages.some((message) => message.role === 'user')).toBe(false);
    expect(dispatched).not.toHaveBeenCalled();

    sockets[0].open();

    expect(dispatched).toHaveBeenCalledOnce();
    expect(dispatched).toHaveBeenCalledWith(true);
    expect(session.messages.some((message) => (
      message.role === 'user' && message.content === 'send after reconnect'
    ))).toBe(true);
    expect(sockets[0].sent).toHaveLength(1);
    expect(JSON.parse(sockets[0].sent[0])).toMatchObject({
      content: [{ type: 'text', text: 'send after reconnect' }],
      sessionId: 'session-1',
      type: 'chat',
    });
  });

  it('releases a waiting draft if the connection never opens', () => {
    const { agent, session } = setupAgent();
    const dispatched = vi.fn();
    expect(agent.sendText('keep this draft', [], dispatched)).toBe(true);

    vi.advanceTimersByTime(60_000);
    expect(dispatched).toHaveBeenCalledExactlyOnceWith(false);
    expect(session.messages.some((message) => message.role === 'user')).toBe(false);
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it.each([
    { url: OTHER_URL, token: '' },
    { url: DEFAULT_URL, token: 'other-token' },
  ])('rejects queued text and attachments when switching to $url with different credentials', ({ url, token }) => {
    const { agent, sockets, storage } = startApp({ token: 'token-a' });
    const dispatched = vi.fn();
    const attachments = [{ id: 'attachment', name: 'draft.txt', size: 5, type: 'text/plain', base64: 'ZHJhZnQ=' }];
    expect(agent.sendText('draft for original login', attachments, dispatched)).toBe(true);
    agent.setWsUrl(url);
    agent.setWsToken(token);
    expect(dispatched).not.toHaveBeenCalled();

    expect(agent.connect()).toBe(true);
    expect(dispatched).toHaveBeenCalledExactlyOnceWith(false);
    sockets[0].finishClose();
    const replacement = sockets[1];
    expect(replacement).toMatchObject({ url, protocols: token ? [token] : undefined });
    replacement.open();

    expect(replacement.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === 'chat')).toEqual([]);
    expect(JSON.parse(storage.get(CONNECTION_KEY)!)).toEqual({ url, token });
  });

  it('keeps a queued draft when the connection changes before deferred serialization', () => {
    const { agent, sockets } = startApp({ token: 'token-a', deferSend: true });
    const dispatched = vi.fn();
    const attachments = [{ id: 'attachment', name: 'draft.txt', size: 5, type: 'text/plain', base64: 'ZHJhZnQ=' }];
    expect(agent.sendText('draft still waiting for the first frame', attachments, dispatched)).toBe(true);
    sockets[0].open();
    expect(dispatched).not.toHaveBeenCalled();

    agent.setWsUrl(OTHER_URL);
    expect(agent.connect()).toBe(true);
    sockets[1].open();
    vi.advanceTimersByTime(20);

    expect(dispatched).toHaveBeenCalledExactlyOnceWith(false);
    for (const socket of sockets) {
      expect(socket.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === 'chat')).toEqual([]);
    }
  });
});

describe('memory history requests', () => {
  it('carries the active session id so the backend can filter by session', () => {
    const { agent, createSession, sendUserText, sockets, switchTo } = setupAgent();
    // 先发一条消息把连接建起来（测试里 window.setTimeout 被打桩，自动重连不会真的跑）。
    sendUserText('warmup');

    expect(agent.readMemory(20)).toBe(true);
    expect(JSON.parse(sockets[0].sent[sockets[0].sent.length - 1])).toMatchObject({
      type: 'memory',
      sessionId: 'session-1',
      content: { act: 'read', create_id: 0, length: 20 },
    });

    // 切到别的会话后必须换成新的 sessionId：后端 `go.php:863` 用它设置
    // `utils->session_id`，`process_memory` 的 read 再据此给 agent_memory 加会话过滤。
    // 漏掉就会返回**全局**历史，新建的会话就会看到旧会话的记录。
    createSession('session-2');
    switchTo('session-2');
    expect(agent.readMemory(20)).toBe(true);
    expect(JSON.parse(sockets[0].sent[sockets[0].sent.length - 1])).toMatchObject({
      sessionId: 'session-2',
    });
  });
});

describe('session rename requests', () => {
  it('puts sessionId at the top level and keeps only session_name in content', () => {
    const { agent, sendUserText, sockets } = setupAgent();
    sendUserText('warmup');

    expect(agent.renameSession('session-1', '我起的名字')).toBe(true);
    const payload = JSON.parse(sockets[0].sent[sockets[0].sent.length - 1]);
    // 目标会话 id 在顶层，后端调用 `process_memory($data_content, $session_id)`
    // 的第二个参数就是它。content 里只放 act 自己的参数。
    expect(payload).toMatchObject({
      type: 'memory',
      sessionId: 'session-1',
      content: { act: 'renameSession', session_name: '我起的名字' },
    });
    expect(payload.content).not.toHaveProperty('sessionId');
  });

  it('refuses to send an empty session id or an empty name', () => {
    const { agent, sendUserText, sockets } = setupAgent();
    sendUserText('warmup');
    const before = sockets[0].sent.length;

    expect(agent.renameSession('', '名字')).toBe(false);
    expect(agent.renameSession('   ', '名字')).toBe(false);
    expect(agent.renameSession('session-1', '   ')).toBe(false);
    expect(sockets[0].sent).toHaveLength(before);
  });
});

describe('session delete requests', () => {
  it('puts the target sessionId at the top level, not in content', () => {
    const { agent, sendUserText, sockets } = setupAgent();
    sendUserText('warmup');

    expect(agent.deleteSession('session-9')).toBe(true);
    const payload = JSON.parse(sockets[0].sent[sockets[0].sent.length - 1]);
    expect(payload).toMatchObject({
      type: 'memory',
      sessionId: 'session-9',
      content: { act: 'deleteSession' },
    });
    expect(payload.content).not.toHaveProperty('sessionId');
  });

  it('carries the active session id on listSessions too', () => {
    const { agent, sendUserText, sockets } = setupAgent();
    sendUserText('warmup');

    expect(agent.listSessions()).toBe(true);
    // listSessions 本身不按会话过滤，但顶层不带 sessionId 会把后端的
    // `utils->session_id` 清空，所以照样带上当前会话。
    expect(JSON.parse(sockets[0].sent[sockets[0].sent.length - 1])).toMatchObject({
      type: 'memory',
      sessionId: 'session-1',
      content: { act: 'listSessions' },
    });
  });
});
describe('session isolation for broadcast events', () => {
  it.each(['sessionId', 'session_id'])('routes foreign turns using %s without changing the active conversation', (field) => {
    const { assistantOf, createSession, emit, sendUserText, session } = setupAgent();
    sendUserText('local question');
    const second = createSession('session-2');
    const before = session.messages.length;
    const route = { [field]: second.id, messageId: 'broadcast-turn' };
    emit({ ...route, type: 'content', data: 'remote answer' });
    emit({ ...route, type: 'think', data: 'remote thought' });
    emit({ ...route, type: 'tool_result', data: { content: 'ok' } });
    emit({ ...route, type: 'end' });
    expect(assistantOf('broadcast-turn', second.id)).toMatchObject({
      content: 'remote answer', think: 'remote thought', status: 'done',
    });
    expect(assistantOf('broadcast-turn', second.id)?.toolEvents).toHaveLength(1);
    expect(session.messages).toHaveLength(before);
    emit({ ...route, type: 'error', error: 'remote failure' });
    expect(second.messages.some((item) => item.role === 'error')).toBe(true);
    expect(session.messages).toHaveLength(before);
  });

  it('drops unknown sessions and unowned message IDs', () => {
    const { assistantOf, emit, sendUserText, session } = setupAgent();
    const localId = sendUserText('local');
    const before = session.messages.length;
    for (const route of [
      { sessionId: 'missing', messageId: 'foreign' },
      { messageId: 'unknown' },
      { sessionId: 'missing', messageId: localId },
    ]) {
      emit({ ...route, type: 'content', data: 'wrong' });
      emit({ ...route, type: 'error', error: 'wrong' });
      emit({ ...route, type: 'end' });
    }
    expect(session.messages).toHaveLength(before);
    expect(assistantOf(localId)?.content).toBe('');
    expect(assistantOf(localId)?.status).toBe('loading');
  });

  it('resolves missing message IDs only within the declared session', () => {
    const { agent, assistantOf, createSession, emit, sendUserText, switchTo } = setupAgent();
    const first = sendUserText('first');
    switchTo(createSession('session-2').id);
    const second = sendUserText('second');
    emit({ type: 'content', data: 'ambiguous' });
    emit({ type: 'end' });
    expect(agent.getState().hasPendingTurns).toBe(true);
    emit({ type: 'content', sessionId: 'session-1', data: 'first answer' });
    emit({ type: 'end', sessionId: 'session-1' });
    expect(assistantOf(first, 'session-1')?.content).toBe('first answer');
    expect(assistantOf(second)?.content).toBe('');
    expect(assistantOf(second)?.status).toBe('loading');
  });

  it('rejects conflicting session IDs and keeps late events in their original session', () => {
    const { assistantOf, createSession, emit, sendUserText, switchTo } = setupAgent();
    const messageId = sendUserText('first');
    createSession('session-2');
    emit({ type: 'content', sessionId: 'session-2', messageId, data: 'wrong' });
    emit({ type: 'content', sessionId: 'session-1', messageId, data: 'answer' });
    emit({ type: 'end', sessionId: 'session-1', messageId });
    switchTo('session-2');
    emit({ type: 'content', messageId, data: ' late' });
    emit({ type: 'end', messageId });
    expect(assistantOf(messageId, 'session-1')?.content).toBe('answer late');
    expect(assistantOf(messageId, 'session-2')).toBeUndefined();
  });
});

describe('multi-device feedback messages', () => {
  /** 后端 `buildFeedback` + `core->sendMessage` 实际发出的形状。 */
  function feedbackEvent(overrides: Record<string, unknown> = {}) {
    return {
      create_id: 1792397194956378,
      sender: 'User',
      isSubTalk: 0,
      workerName: 'Agent',
      workerRole: 'User',
      sessionId: 'session-1',
      messageId: 'feedback-1',
      WindowName: 'Agent',
      type: 'feedback',
      data: '测试',
      ...overrides,
    };
  }

  it('renders a feedback broadcast as a user message instead of a raw JSON assistant bubble', () => {
    const { agent, emit, session } = setupAgent();
    agent.connect();

    emit(feedbackEvent());

    const message = session.messages.find((item) => item.messageId === 'feedback-1');
    expect(message).toMatchObject({ role: 'user', content: '测试', sender: 'User' });
    // 兜底分支会把整包 JSON 当正文推一条 assistant 消息，这里必须没有。
    expect(session.messages.some((item) => item.role === 'assistant')).toBe(false);
    // 它不是在本地发起的一轮对话，不能留下加载态或超时收尾。
    expect(agent.getState().hasPendingTurns).toBe(false);
  });

  it('routes feedback into the session that owns it without touching the active one', () => {
    const { agent, createSession, emit, session } = setupAgent();
    agent.connect();
    const second = createSession('session-2');

    emit(feedbackEvent({ sessionId: second.id, messageId: 'feedback-2', data: 'from phone' }));

    expect(second.messages.find((item) => item.messageId === 'feedback-2')).toMatchObject({
      role: 'user',
      content: 'from phone',
    });
    expect(session.messages.some((item) => item.messageId === 'feedback-2')).toBe(false);
  });

  it('drops feedback for unknown sessions and ignores duplicate deliveries', () => {
    const { agent, emit, session } = setupAgent();
    agent.connect();

    emit(feedbackEvent({ sessionId: 'missing', messageId: 'feedback-3' }));
    expect(session.messages.some((item) => item.messageId === 'feedback-3')).toBe(false);

    emit(feedbackEvent());
    emit(feedbackEvent());
    expect(session.messages.filter((item) => item.messageId === 'feedback-1')).toHaveLength(1);
  });
});

describe('Web 0.1.161 回归修复', () => {
  function setupOnlineApp() {
    const app = startApp({ token: 'secret-token' });
    const socket = app.sockets[0];
    socket.open();
    socket.emit({ type: 'memory', act: 'listSessions', sessions: [{ session_id: 's1', session_name: 'Private session' }] });
    socket.emit({ type: 'setting', act: 'getConfig', status: 'success', content: { agent_llm: { api_key: 'synthetic-key', model_id: 'test-model' } } });
    socket.emit({
      type: 'memory',
      act: 'read',
      session_id: 's1',
      window_type: 0,
      worker_name: 'AgentBee',
      data: [{ create_id: 123, role: 'user', message_id: 'old-turn', data: { content: '继续' } }],
    });
    const sent = () => socket.sent.map((frame) => JSON.parse(frame));
    const listReq = sent().filter((p) => p.type === 'plugin' && p.content.act === 'list').at(-1)?.content;
    socket.emit({
      type: 'plugin',
      act: 'list',
      requestId: listReq.requestId,
      status: 'success',
      content: [{ id: 'toolsets:Demo', name: 'Demo', kind: 'toolset', enabled: true, toggleable: true, config: 'required', configured: true }],
    });
    return { ...app, socket, sent };
  }

  it('clears sessions, history, config, plugins, identity and bumps logoutRevision on disconnect, without breaking auto-reconnect', () => {
    const { agent, controller, plugins, sessions, sockets, socket } = setupOnlineApp();
    const beforeIdentity = agent.getConnectionIdentity();
    expect(beforeIdentity).not.toBeNull();
    expect(agent.getState().logoutRevision).toBe(0);

    // Network drop + auto-reconnect to the same target preserves identity and sessions.
    socket.finishClose(1006);
    vi.advanceTimersByTime(1_000);
    sockets.at(-1)!.open();
    expect(agent.getConnectionIdentity()).toBe(beforeIdentity);
    expect(sessions.getState().sessions).toHaveLength(1);
    expect(agent.getState().logoutRevision).toBe(0);

    // Explicit logout clears everything and forces a new identity even on same-URL empty-token reconnect.
    agent.disconnect();
    expect(agent.getState()).toMatchObject({ wsToken: '', logoutRevision: 1 });
    expect(sessions.getState().sessions).toHaveLength(0);
    expect(controller.getState().memoryRecords).toHaveLength(0);
    expect(getBasicSettings(controller.getState().agentConfig).apiKey).toBe('');
    expect(plugins.getState().plugins).toEqual([]);

    expect(agent.connect()).toBe(true);
    sockets.at(-1)!.open();
    expect(agent.getConnectionIdentity()).not.toBe(beforeIdentity);
    expect(sessions.getState().sessions).toHaveLength(0);
    expect(getBasicSettings(controller.getState().agentConfig).apiKey).toBe('');
  });

  it('isolates plugin config business id and nested config object from the protocol envelope', () => {
    const { plugins, socket, sent } = setupOnlineApp();
    plugins.selectPlugin('toolsets:Demo');
    const getReq = sent().filter((p) => p.type === 'plugin' && p.content.act === 'getConfig').at(-1)?.content;

    const businessConfig = { id: 'business-id', config: { nested: true }, label: 'top-level' };
    socket.emit({
      type: 'plugin',
      act: 'getConfig',
      id: 'toolsets:Demo',
      requestId: getReq.requestId,
      status: 'success',
      content: { config: businessConfig },
    });

    vi.advanceTimersByTime(12_001);
    const draft = plugins.getState().configDrafts['toolsets:Demo'];
    expect(draft).toMatchObject({ loaded: true, loading: false, readError: '' });
    expect(JSON.parse(draft.json)).toEqual(businessConfig);
  });

  it('does not merge or delete distinct messageId messages that share identical content', () => {
    const { agent, controller, sessions, socket } = setupOnlineApp();
    agent.sendText('继续');

    const visible = mergeLocalAndMemoryMessages(
      sessions.getActiveSession().messages,
      controller.getState().memoryRecords,
    );
    const userMsgs = visible.filter((m) => m.role === 'user' && m.content === '继续');
    expect(userMsgs).toHaveLength(2);
    expect(new Set(userMsgs.map((m) => m.messageId)).size).toBe(2);

    const localId = sessions.getActiveSession().messages.find((m) => m.role === 'user')!.id;
    controller.deleteMemoryMessage(123);
    socket.emit({ type: 'memory', act: 'delete', status: 'success', deleted_id: 123 });
    expect(sessions.getActiveSession().messages.some((m) => m.id === localId)).toBe(true);
    expect(controller.getState().memoryRecords).toHaveLength(0);
  });

  it('settles turn 1 without removing a queued turn 2 loading bubble or clearing its pending state', () => {
    const { agent, assistantOf, emit, sendUserText, session } = setupAgent();
    const firstId = sendUserText('first question');
    emit({ type: 'tool_calls', sessionId: session.id, messageId: firstId, data: { id: 'c1', name: 'Read', arguments: '{}' } });
    emit({ type: 'content', sessionId: session.id, messageId: 'first-tool-reply', data: 'first answer' });

    const secondId = sendUserText('second question');
    expect(assistantOf(secondId)?.status).toBe('loading');

    emit({ type: 'end', sessionId: session.id, messageId: 'first-tool-reply' });

    expect(assistantOf('first-tool-reply')?.status).toBe('done');
    expect(assistantOf(firstId)?.status).toBe('done');
    expect(assistantOf(secondId)?.status).toBe('loading');
    expect(agent.getState().hasPendingTurns).toBe(true);
    expect(agent.getState().streamingSessionIds).toContain(session.id);
  });

  it('does not emit a duplicate connectionClosed system message on disconnect', () => {
    const { agent, sessions, sockets } = startApp();
    agent.connect();
    const socket = sockets.at(-1)!;
    socket.open();
    agent.sendText('question');
    socket.finishClose(1006);

    const systemContents = sessions.getActiveSession().messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content);
    expect(systemContents.some((content) => content.includes('Connection closed. code=1006'))).toBe(true);
    expect(systemContents.some((content) => content.includes('WebSocket 连接已关闭。'))).toBe(false);
    expect(agent.getState().hasPendingTurns).toBe(false);
  });
});

describe('global read-only silence reminder', () => {
  function conversationMessages(messages: ChatMessage[]) {
    return messages.filter((message) => (
      message.isSubTalk !== 1 && !(message.role === 'system' && !message.isRemoteHistory)
    ));
  }

  function timeoutReminders(messages: ChatMessage[]) {
    return messages.filter((message) => (
      message.role === 'system' && message.content === getMessages().responseTimeout
    ));
  }

  it('keeps multi-step tool loops exceeding 5 minutes intact without splitting M1 from M2..M4', () => {
    const { agent, assistantOf, emit, sendUserText, session } = setupAgent();
    const m1 = sendUserText('run a long multi-step task');

    // t = 10s: M1 streams think + tool_calls + tool_result
    vi.advanceTimersByTime(10_000);
    emit({ type: 'think', sessionId: session.id, messageId: m1, data: 'Thought 1' });
    emit({ type: 'tool_calls', sessionId: session.id, messageId: m1, data: [{ id: 'c1', function: { name: 'Step1', arguments: '{}' } }] });
    emit({ type: 'tool_result', sessionId: session.id, messageId: m1, data: { id: 'c1', name: 'Step1', content: 'ok-1' } });

    // t = 3m: M2 streams think + tool_calls + tool_result
    vi.advanceTimersByTime(2 * 60_000 + 50_000);
    emit({ type: 'think', sessionId: session.id, messageId: 'M2', data: 'Thought 2' });
    emit({ type: 'tool_calls', sessionId: session.id, messageId: 'M2', data: [{ id: 'c2', function: { name: 'Step2', arguments: '{}' } }] });
    emit({ type: 'tool_result', sessionId: session.id, messageId: 'M2', data: { id: 'c2', name: 'Step2', content: 'ok-2' } });

    // t = 4m30s: M3 streams think + tool_calls + tool_result
    vi.advanceTimersByTime(1 * 60_000 + 30_000);
    emit({ type: 'think', sessionId: session.id, messageId: 'M3', data: 'Thought 3' });
    emit({ type: 'tool_calls', sessionId: session.id, messageId: 'M3', data: [{ id: 'c3', function: { name: 'Step3', arguments: '{}' } }] });
    emit({ type: 'tool_result', sessionId: session.id, messageId: 'M3', data: { id: 'c3', name: 'Step3', content: 'ok-3' } });

    // t = 5m40s (total > 5m since M1): M1 must still be loading with zero reminders
    vi.advanceTimersByTime(1 * 60_000 + 10_000);
    expect(timeoutReminders(session.messages)).toHaveLength(0);
    expect(assistantOf(m1)?.status).toBe('loading');

    // M4 streams think + content + end
    emit({ type: 'think', sessionId: session.id, messageId: 'M4', data: 'Thought 4' });
    emit({ type: 'content', sessionId: session.id, messageId: 'M4', data: 'All steps complete.' });
    emit({ type: 'end', sessionId: session.id, messageId: 'M4' });

    expect(timeoutReminders(session.messages)).toHaveLength(0);
    expect(assistantOf(m1)?.status).toBe('done');
    expect(assistantOf('M2')?.status).toBe('done');
    expect(assistantOf('M3')?.status).toBe('done');
    expect(assistantOf('M4')?.status).toBe('done');
    expect(agent.getState().hasPendingTurns).toBe(false);

    const merged = mergeToolOnlyMessages(conversationMessages(session.messages));
    const mergedAssistants = merged.filter((message) => message.role === 'assistant');
    expect(mergedAssistants).toHaveLength(1);
    expect(mergedAssistants[0].content).toBe('All steps complete.');
    expect(mergedAssistants[0].think).toContain('Thought 1');
    expect(mergedAssistants[0].think).toContain('Thought 2');
    expect(mergedAssistants[0].think).toContain('Thought 3');
    expect(mergedAssistants[0].think).toContain('Thought 4');
  });

  it('emits a single read-only reminder after 5 minutes of complete silence and recovers cleanly when M2 arrives', () => {
    const { agent, assistantOf, emit, sendUserText, session } = setupAgent();
    const m1 = sendUserText('wait through silence');

    emit({ type: 'think', sessionId: session.id, messageId: m1, data: 'Step 1' });
    vi.advanceTimersByTime(50);
    expect(assistantOf(m1)?.think).toBe('Step 1');

    // 5 full minutes of complete silence
    vi.advanceTimersByTime(5 * 60_000);
    expect(timeoutReminders(session.messages)).toHaveLength(1);
    expect(assistantOf(m1)?.status).toBe('loading');
    expect(agent.getState().hasPendingTurns).toBe(true);

    // Another 5 silent minutes must NOT emit a duplicate reminder
    vi.advanceTimersByTime(5 * 60_000);
    expect(timeoutReminders(session.messages)).toHaveLength(1);
    expect(assistantOf(m1)?.status).toBe('loading');
    expect(agent.getState().hasPendingTurns).toBe(true);

    // Late recovery: M2 arrives with think + content + end
    emit({ type: 'think', sessionId: session.id, messageId: 'M2', data: 'Step 2' });
    emit({ type: 'content', sessionId: session.id, messageId: 'M2', data: 'Final' });
    emit({ type: 'end', sessionId: session.id, messageId: 'M2' });

    expect(assistantOf(m1)?.status).toBe('done');
    expect(assistantOf('M2')?.status).toBe('done');
    expect(agent.getState().hasPendingTurns).toBe(false);

    const merged = mergeToolOnlyMessages(conversationMessages(session.messages));
    const mergedAssistants = merged.filter((message) => message.role === 'assistant');
    expect(mergedAssistants).toHaveLength(1);
    expect(mergedAssistants[0].think).toBe('Step 1\n\nStep 2');
    expect(mergedAssistants[0].content).toBe('Final');
  });

  it('preserves a queued turn on session B while session A streams for over 5 minutes', () => {
    const { agent, assistantOf, createSession, emit, sendUserText, session: sessionA, switchTo } = setupAgent();
    const turnA = sendUserText('long stream on session A');

    const sessionB = createSession('session-2');
    switchTo(sessionB.id);
    const turnB = sendUserText('queued question on session B');
    expect(assistantOf(turnB, sessionB.id)?.status).toBe('loading');

    // Session A receives stream chunks every 2 minutes across 6 minutes while Session B stays silent
    vi.advanceTimersByTime(2 * 60_000);
    emit({ type: 'content', sessionId: sessionA.id, messageId: turnA, data: 'Part 1. ' });

    vi.advanceTimersByTime(2 * 60_000);
    emit({ type: 'content', sessionId: sessionA.id, messageId: turnA, data: 'Part 2. ' });

    vi.advanceTimersByTime(2 * 60_000);
    emit({ type: 'content', sessionId: sessionA.id, messageId: turnA, data: 'Part 3.' });
    emit({ type: 'end', sessionId: sessionA.id, messageId: turnA });

    expect(timeoutReminders(sessionA.messages)).toHaveLength(0);
    expect(timeoutReminders(sessionB.messages)).toHaveLength(0);
    expect(assistantOf(turnA, sessionA.id)).toMatchObject({ content: 'Part 1. Part 2. Part 3.', status: 'done' });
    expect(assistantOf(turnB, sessionB.id)).toMatchObject({ content: '', status: 'loading' });
    expect(agent.getState().hasPendingTurns).toBe(true);

    // Session B now receives its stream and finishes normally
    emit({ type: 'content', sessionId: sessionB.id, messageId: turnB, data: 'Answer for B' });
    emit({ type: 'end', sessionId: sessionB.id, messageId: turnB });

    expect(assistantOf(turnB, sessionB.id)).toMatchObject({ content: 'Answer for B', status: 'done' });
    expect(agent.getState().hasPendingTurns).toBe(false);
    expect(timeoutReminders(sessionA.messages)).toHaveLength(0);
    expect(timeoutReminders(sessionB.messages)).toHaveLength(0);
  });
});
