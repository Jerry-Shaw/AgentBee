import { createStore } from 'zustand/vanilla';
import type {
  ChatAttachment,
  ChatMessage,
  ChatSession,
  ClientAttachment,
  ClientMessage,
  ClientPluginAct,
  ClientPluginRequest,
  ClientSessionAct,
  ClientSettingAct,
  ClientSystemAct,
  ServerMessage,
} from '../protocol/types';
import {
  getMessageId,
  getServerType,
  normalizePayload,
  normalizeServerError,
  normalizeImageEvent,
  normalizeFileEvent,
  normalizeToolEvent,
  parseServerMessage,
} from '../protocol/normalizers';
import { makeId, nowTime } from './sessionStore';
import type { SessionMutationSink, SessionStore } from './sessionStore';
import { getMessages } from './i18n';
import { RESET_COMMAND } from '../utils/commands';

/**
 * WebSocket 会话状态机。**框架无关**：不 import vue / react。
 *
 * 这是 99 个 commit 的护城河所在，逐条对应第 2 节不变量清单：
 * 1. `pendingTurns` / `turnSessionIds` 决定「流式内容落到哪个会话」——切会话时不能丢；
 * 2. `/abort` 只发请求，收尾等服务端 `abort` 回执；
 * 3. `close` 不可信（可能指向早已结束的轮次），按「已结束就忽略、有产出就 stopped、空壳才删」处理；
 * 4. 出站 `sessionId` **一律顶层**；
 * 5. 没有归属的零散内容直接丢弃，不允许退回当前会话、也不许造空 assistant 气泡。
 *
 * 状态分两类：
 * - **可渲染状态**进 store（React 通过 selector 订阅）；
 * - 机器内部（socket / 定时器 / Map / 请求序号）留在闭包里，它们不该触发重渲染。
 */
const NO_RESPONSE_TIMEOUT_MS = 5 * 60_000;
const AUTO_CONNECT_WINDOW_MS = 60_000;
const AUTO_CONNECT_BASE_RETRY_MS = 1000;
const AUTO_CONNECT_MAX_RETRY_MS = 15_000;
const CONNECTION_TIMEOUT_MS = 15_000;
const FOREGROUND_RECONNECT_THRESHOLD_MS = 30_000;
const STREAM_FLUSH_MS = 50;
const STOP_REQUEST_TTL_MS = 15_000;
const DEFAULT_WS_URL = 'ws://127.0.0.1:8686';
const WS_CONNECTION_STORAGE_KEY = 'agentbee.wsConnection.v1';
const LEGACY_WS_URL_STORAGE_KEY = 'agentbee.lastUrl';
const LEGACY_WS_TOKEN_STORAGE_KEY = 'agentbee.wsToken';
const QUEUED_TARGET_CHANGED = 'The waiting message was not sent because the server or login changed.';
/** 会话请求走哪个 type；后端目前只在 process_memory 里实现了这两个 act。 */
const SESSION_REQUEST_TYPE: 'memory' | 'session' = 'memory';

export type ConnectionIssueKind =
  | 'closed'
  | 'initialization'
  | 'invalid-url'
  | 'mixed-content'
  | 'network'
  | 'offline'
  | 'timeout';

export interface ConnectionIssue {
  code?: number;
  detail?: string;
  kind: ConnectionIssueKind;
  occurredAt: number;
  reason?: string;
  url: string;
  wasClean?: boolean;
}

export type ConnectionState =
  | 'connected'
  | 'connecting'
  | 'idle'
  | 'offline'
  | 'paused'
  | 'retrying';

interface PendingStreamUpdate {
  content: string;
  think: string;
  message?: ServerMessage;
}

interface ConnectionTarget {
  url: string;
  token: string;
}

interface QueuedTextSend {
  attachments: ClientAttachment[];
  onDispatched?: (dispatched: boolean) => void;
  sessionId: string;
  target: ConnectionTarget;
  text: string;
}

/**
 * 一轮对话的归属。messageId → 这条 assistant 消息所在会话。
 * 有了它，用户在流式输出期间切到别的会话，后续事件仍能落回原来的会话。
 */
interface PendingTurn {
  sessionId: string;
  onDispatched?: (dispatched: boolean) => void;
  // The PHP server broadcasts reset/idle replies without either routing ID.
  replyAct?: 'reset' | 'idle';
}

/** 用户点击停止后等待服务端 abort 回执的本地目标。 */
interface StopRequest {
  messageId: string;
  requestedAt: number;
}

export interface WsAgentState {
  wsUrl: string;
  wsToken: string;
  connectionUrl: string;
  connectionDraftChanged: boolean;
  connected: boolean;
  connecting: boolean;
  connectionError: ConnectionIssue | null;
  autoConnectPaused: boolean;
  reconnectPending: boolean;
  retryScheduled: boolean;
  isOnline: boolean;
  /** 连接可用（connected 且 socket 处于 OPEN）：界面据此启用发送。 */
  canSend: boolean;
  hasPendingTurns: boolean;
  /** 正在流式输出的会话 id：侧栏打「生成中」标记，但不阻止切换。 */
  streamingSessionIds: string[];
  connectionState: ConnectionState;
  logoutRevision: number;
}

export interface WsAgentOptions {
  activeSession: () => ChatSession | null;
  addMessage: SessionStore['addMessage'];
  ensureConversationSession: () => ChatSession;
  /** 按 id 找会话；找不到（比如已被删除）时返回 null，宁可丢弃也不写错会话。 */
  getSessionById?: (sessionId: string) => ChatSession | null;
  /**
   * 所有消息写入都走这里（必须是不可变写，见 `SessionMutationSink`）。
   * 状态机**不再**原地改 `session.messages`：React + Zustand 靠引用变化重渲染，
   * 原地 push / `+=` 会让界面停在旧内容上。
   */
  sink: SessionMutationSink;
  onSettingMessage?: (act: string, content: unknown, msg: ServerMessage) => void;
  onSystemMessage?: (act: string, content: unknown, msg: ServerMessage) => void;
  onPluginMessage?: (act: string, content: unknown, msg: ServerMessage) => void;
  onMemoryMessage?: (act: string, msg: ServerMessage) => void;
  onSessionMessage?: (act: string, msg: ServerMessage) => void;
  onLoggedOut?: () => void;
  registerSession: () => void;
  scheduleCreateSession: () => void;
}

export function createWsAgent(options: WsAgentOptions) {
  const streamReceivedTimes = new WeakMap<ServerMessage, string>();
  let verifiedTarget = loadConnectionTarget();
  let connectionTarget = verifiedTarget;
  let connectionIdentity: object | null = null;

  const store = createStore<WsAgentState>(() => ({
    wsUrl: connectionTarget.url,
    wsToken: connectionTarget.token,
    connectionUrl: connectionTarget.url,
    connectionDraftChanged: false,
    connected: false,
    connecting: false,
    connectionError: null,
    autoConnectPaused: false,
    reconnectPending: false,
    retryScheduled: false,
    isOnline: navigator.onLine,
    canSend: false,
    hasPendingTurns: false,
    streamingSessionIds: [],
    connectionState: 'idle',
    logoutRevision: 0,
  }));

  const st = () => store.getState();

  let socket: WebSocket | null = null;
  const pendingTurns = new Map<string, PendingTurn>();
  // 保留已结束轮次的归属，迟到事件也不能回退到当前会话。
  const turnSessionIds = new Map<string, string>();
  // 定时任务的 ID 可能每包都变。只保留近期的迟到包路由，活跃轮次另由 pendingTurns 持有。
  function rememberTurn(messageId: string, sessionId: string) {
    if (turnSessionIds.has(messageId)) return;
    if (turnSessionIds.size >= 4096) {
      const oldest = turnSessionIds.keys().next();
      if (!oldest.done) turnSessionIds.delete(oldest.value);
    }
    turnSessionIds.set(messageId, sessionId);
  }
  // 用户点击停止后，服务端 abort 回执可能晚于 end 到达；按会话记住要收尾的那一轮。
  const stopRequests = new Map<string, StopRequest>();
  let noResponseTimer: number | null = null;
  const pendingStreamUpdates = new Map<string, PendingStreamUpdate>();
  let streamFlushTimer: number | null = null;
  let autoRetryTimer: number | null = null;
  let connectionTimer: number | null = null;
  let manualDisconnect = false;
  let currentConnectIsAuto = false;
  let autoConnectAttempts = 0;
  let autoConnectStartedAt = 0;
  let connectionRequested = false;
  let hiddenAt: number | null = null;
  let queuedTextSend: QueuedTextSend | null = null;
  let queuedSendTimer: number | null = null;
  // listChatGroups has no response correlation ID: keep exactly one request in flight.
  let groupsRequestSessionId = '';
  let queuedGroupsSessionId = '';
  let started = false;

  function canSendNow(source: WsAgentState = st()): boolean {
    return source.connected && socket?.readyState === WebSocket.OPEN;
  }

  function computeConnectionState(source: WsAgentState = st()): ConnectionState {
    if (source.connected) return 'connected';
    if (!source.isOnline) return 'offline';
    if (source.connecting) return currentConnectIsAuto ? 'retrying' : 'connecting';
    if (source.retryScheduled) return 'retrying';
    if (source.autoConnectPaused) return 'paused';
    return 'idle';
  }

  /** 写连接类字段：顺带重算 canSend / connectionState，避免两处各写一份。 */
  function patch(next: Partial<WsAgentState>) {
    const merged = { ...st(), ...next };
    store.setState({
      ...next,
      connectionUrl: connectionTarget.url,
      connectionDraftChanged: !sameConnectionTarget(connectionTarget, readConnectionDraft(merged)),
      canSend: canSendNow(merged),
      connectionState: computeConnectionState(merged),
    });
  }

  const liveMain = new Set<string>();

  /** pendingTurns 变了之后调：侧栏的黄点、发送禁用态都从这里来。 */
  function syncTurns() {
    const ids = new Set<string>();
    pendingTurns.forEach((turn) => {
      if (turn?.sessionId) ids.add(turn.sessionId);
    });
    const current = st().streamingSessionIds;
    if (st().hasPendingTurns !== (pendingTurns.size > 0)
      || current.length !== ids.size || current.some((id) => !ids.has(id))) {
      store.setState({ hasPendingTurns: pendingTurns.size > 0, streamingSessionIds: Array.from(ids) });
    }
    if (!pendingTurns.size) clearNoResponseTimer();
    reconnectWhenIdle();
  }

  function setWsUrl(value: string) {
    const token = isSameWebSocketUrl(st().wsUrl, value) ? st().wsToken : '';
    patch({ wsUrl: value, wsToken: token });
    clearConnectionError();
  }

  function setWsToken(value: string) {
    patch({ wsToken: value });
    clearConnectionError();
  }

  function connect(): boolean {
    const target = readConnectionDraft(st());
    const validationIssue = validateWebSocketUrl(target.url);
    if (validationIssue) {
      reportInvalidConnection(validationIssue);
      return false;
    }

    const switched = !sameConnectionTarget(connectionTarget, target);
    if (!switched && socket) {
      if (socket.readyState === WebSocket.OPEN || st().reconnectPending) return true;
      if (socket.readyState === WebSocket.CONNECTING) {
        currentConnectIsAuto = false;
        patch({ connectionError: null });
        return true;
      }
    }

    connectionRequested = true;
    manualDisconnect = false;
    clearAutoRetryTimer();
    connectionTarget = target;
    const previous = detachSocket();
    closeSocket(previous, 'Switching connection');
    if (previous || switched) {
      patch({ connected: false, connecting: false, reconnectPending: false });
    }
    if (previous) finishAllPendingWithoutResponse();
    if (switched) {
      clearPendingTurns();
      rejectQueuedTextSend(QUEUED_TARGET_CHANGED);
    }
    const started = openConnection(false);
    if (!started) rejectQueuedTextSend();
    return started;
  }

  function openConnection(automatic: boolean): boolean {
    if (socket) return true;
    const target = connectionTarget;
    const { url, token } = target;
    connectionRequested = true;
    manualDisconnect = false;
    if (!automatic) {
      autoConnectAttempts = 0;
      autoConnectStartedAt = 0;
    }
    clearAutoRetryTimer();
    const validationIssue = validateWebSocketUrl(url);
    if (validationIssue) {
      patch({ connecting: false, reconnectPending: false });
      reportInvalidConnection(validationIssue);
      if (automatic) pauseAutoConnect('Auto connection stopped because the WebSocket URL is invalid. Waiting for manual connection.');
      return false;
    }

    if (!navigator.onLine) {
      patch({ isOnline: false, connecting: false, connectionError: makeConnectionIssue('offline', url) });
      return true;
    }

    currentConnectIsAuto = automatic;
    patch({ connecting: true, isOnline: true, autoConnectPaused: false, connectionError: automatic ? st().connectionError : null });
    options.addMessage('system', `Connecting to ${url}`);
    let nextSocket: WebSocket;
    try {
      nextSocket = createWebSocketConnection(url, token);
      socket = nextSocket;
    } catch {
      patch({
        connecting: false,
        reconnectPending: false,
        connectionError: makeConnectionIssue('initialization', url),
      });
      socket = null;
      options.addMessage('error', 'WebSocket connection could not be initialized. Check the URL and token.');
      if (automatic) pauseAutoConnect('Auto connection stopped because the WebSocket token is invalid. Waiting for manual connection.');
      return false;
    }

    let opened = false;
    let timedOut = false;
    nextSocket.onopen = () => {
      if (socket !== nextSocket) return;
      clearConnectionTimer();
      opened = true;
      if (!connectionIdentity || !sameConnectionTarget(verifiedTarget, target)) connectionIdentity = {};
      verifiedTarget = target;
      saveConnectionTarget(target);
      autoConnectAttempts = 0;
      autoConnectStartedAt = 0;
      patch({
        connected: true,
        connecting: false,
        connectionError: null,
        autoConnectPaused: false,
        reconnectPending: false,
        retryScheduled: false,
      });
      options.addMessage('system', 'WebSocket connected.');
      flushQueuedTextSend();
    };

    nextSocket.onmessage = (event) => {
      if (socket !== nextSocket) return;
      if (typeof event.data === 'string') handleServerMessage(event.data);
    };

    nextSocket.onerror = () => {
      if (socket !== nextSocket || timedOut) return;
      patch({ connectionError: makeConnectionIssue('network', url) });
    };

    nextSocket.onclose = (event) => {
      if (socket !== nextSocket) return;
      detachSocket();
      const planned = opened && st().reconnectPending;
      patch({
        connected: false,
        connecting: planned,
        retryScheduled: false,
        connectionError: !planned ? {
          ...makeConnectionIssue(timedOut ? 'timeout' : 'closed', url),
          code: event.code,
          reason: event.reason || undefined,
          wasClean: event.wasClean,
        } : null,
      });
      const reason = event.reason ? `, reason: ${event.reason}` : '';
      finishAllPendingWithoutResponse();
      if (!planned && !currentConnectIsAuto) {
        options.addMessage('system', `Connection closed. code=${event.code}${reason}`);
      }
      if (manualDisconnect) return;
      if (planned) {
        if (!openConnection(false)) rejectQueuedTextSend();
      } else {
        startAutoConnect(false);
      }
    };
    connectionTimer = window.setTimeout(() => {
      connectionTimer = null;
      if (socket !== nextSocket || nextSocket.readyState !== WebSocket.CONNECTING) return;
      timedOut = true;
      patch({ connectionError: makeConnectionIssue('timeout', url) });
      nextSocket.close();
    }, CONNECTION_TIMEOUT_MS);
    return true;
  }

  function reportInvalidConnection(issue: ConnectionIssue) {
    patch({ connectionError: issue });
    options.addMessage('error', 'Use a valid ws:// or wss:// address for this page.');
  }

  function detachSocket() {
    const previous = socket;
    socket = null;
    clearConnectionTimer();
    clearNoResponseTimer();
    groupsRequestSessionId = '';
    queuedGroupsSessionId = '';
    return previous;
  }

  function clearConnectionTimer() {
    if (connectionTimer === null) return;
    window.clearTimeout(connectionTimer);
    connectionTimer = null;
  }

  function disconnect() {
    verifiedTarget = { ...verifiedTarget, token: '' };
    connectionTarget = { ...connectionTarget, token: '' };
    connectionIdentity = null;
    saveConnectionTarget(verifiedTarget);
    stopConnection(true);
    clearPendingTurns();
    options.onLoggedOut?.();
    patch({ logoutRevision: st().logoutRevision + 1 });
  }

  function stopConnection(clearToken = false) {
    manualDisconnect = true;
    connectionRequested = false;
    closeSocket(detachSocket(), 'User disconnected');
    clearAutoRetryTimer();
    patch({
      ...(clearToken ? { wsToken: '' } : {}),
      autoConnectPaused: true,
      connected: false,
      connecting: false,
      connectionError: null,
      reconnectPending: false,
    });
    finishAllPendingWithoutResponse();
    rejectQueuedTextSend('The waiting message was not sent because the connection was disconnected.');
  }

  function cancelConnect(url: string, token: string) {
    const target = { url: url.trim(), token: token.trim() };
    if (canSendNow() || !sameConnectionTarget(connectionTarget, target)) return;
    const resetDraft = sameConnectionTarget(readConnectionDraft(st()), target);
    stopConnection();
    connectionTarget = verifiedTarget;
    patch(resetDraft ? { wsUrl: verifiedTarget.url, wsToken: verifiedTarget.token } : {});
  }

  function clearConnectionError() {
    if (!st().connecting) patch({ connectionError: null });
  }

  function reconnect() {
    if (st().reconnectPending || socket?.readyState === WebSocket.CONNECTING) return;
    clearAutoRetryTimer();
    connectionRequested = true;
    manualDisconnect = false;
    currentConnectIsAuto = false;
    patch({ autoConnectPaused: false });
    if (!socket) {
      if (!openConnection(false)) rejectQueuedTextSend();
      return;
    }
    patch({ reconnectPending: true });
    reconnectWhenIdle();
  }

  function reconnectWhenIdle() {
    // A save acknowledgement may arrive before the chat frame or while its reply is streaming.
    if (!st().reconnectPending || pendingTurns.size || socket?.readyState !== WebSocket.OPEN) return;
    socket.close(1000, 'Reconnecting');
    patch({ connected: false, connecting: true });
  }

  function startAutoConnect(resetWindow = true) {
    if (manualDisconnect || st().autoConnectPaused || socket || st().retryScheduled) return;
    connectionRequested = true;
    if (document.visibilityState === 'hidden') return;
    const startsNewWindow = resetWindow || !autoConnectStartedAt;
    if (startsNewWindow) {
      autoConnectStartedAt = Date.now();
      autoConnectAttempts = 0;
    }
    scheduleAutoReconnect(startsNewWindow ? 0 : getAutoReconnectDelay());
  }

  function resumeConnection() {
    if (!connectionRequested || manualDisconnect) return;
    const online = navigator.onLine;
    patch({ isOnline: online });
    if (!online) {
      patch({ connectionError: makeConnectionIssue('offline', connectionTarget.url) });
      return;
    }
    if (canSendNow() || st().connecting) return;
    autoConnectStartedAt = Date.now();
    autoConnectAttempts = 0;
    patch({ autoConnectPaused: false });
    scheduleAutoReconnect(0);
  }

  function sendText(
    text: string,
    attachments: ClientAttachment[] = [],
    onDispatched?: (dispatched: boolean) => void,
  ): boolean {
    const trimmed = text.trim();
    if (!trimmed && !attachments.length) {
      onDispatched?.(false);
      return false;
    }

    if (queuedTextSend) {
      options.addMessage('error', 'Another message is already waiting for the connection.');
      onDispatched?.(false);
      return false;
    }

    const target = connectionTarget;
    const sessionId = options.ensureConversationSession().id;
    if (!sameConnectionTarget(connectionTarget, target)) {
      options.addMessage('error', QUEUED_TARGET_CHANGED);
      onDispatched?.(false);
      return false;
    }
    if (canSendNow() && !st().reconnectPending) {
      return dispatchText(sessionId, trimmed, attachments, onDispatched);
    }

    queuedTextSend = {
      attachments: attachments.map((attachment) => ({ ...attachment })),
      onDispatched,
      sessionId,
      target,
      text: trimmed,
    };
    queuedSendTimer = window.setTimeout(() => {
      rejectQueuedTextSend('The waiting message was not sent because the connection timed out.');
    }, AUTO_CONNECT_WINDOW_MS);
    options.addMessage('system', 'Connection unavailable. Connecting before sending.');

    if (socket || st().reconnectPending) return true;

    if (openConnection(false)) return true;
    rejectQueuedTextSend();
    return false;
  }

  function dispatchText(
    sessionId: string,
    text: string,
    attachments: ClientAttachment[],
    onDispatched?: (dispatched: boolean) => void,
  ): boolean {
    const transport = socket;
    if (!canSendNow() || !findSession(sessionId)) {
      onDispatched?.(false);
      return false;
    }

    // 在新用户消息之前提交工具续段，避免缓冲中的上一轮被排到下一轮后面。
    flushPendingStreamUpdates();
    const messageId = makeId();
    // `/reset` 是指令不是聊天内容：照常发出去、照常等后端那句确认，
    // 但不给它在聊天区留一条「/reset」的用户气泡（顺带也不会拿它给会话起标题）。
    if (text !== RESET_COMMAND && !options.addMessage('user', text, {
      attachments: toChatAttachments(attachments),
      messageId,
      sendStatus: 'sending',
    }, sessionId)) {
      onDispatched?.(false);
      return false;
    }

    // The session has already been created by ensureConversationSession(), even for /reset.
    stopRequests.delete(sessionId);
    pendingTurns.set(messageId, { sessionId, onDispatched });
    ensureAssistantMessage(messageId);
    syncTurns();

    const createdAt = new Date().toISOString();
    const transmit = () => {
      if (!pendingTurns.has(messageId)) return false;
      if (!findSession(sessionId)) {
        finishAssistantMessage(messageId, 'error');
        return false;
      }
      return sendTurn(transport, sessionId, messageId, createdAt, text, attachments);
    };
    // Local bubbles must paint before large attachment payloads are serialized.
    // Hidden pages have no animation frames, so they use the immediate path.
    if (document.visibilityState === 'visible' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.setTimeout(transmit, 0));
      return true;
    }
    return transmit();
  }

  function flushQueuedTextSend() {
    if (!canSendNow() || st().reconnectPending || !queuedTextSend) return;
    if (!sameConnectionTarget(queuedTextSend.target, connectionTarget)) {
      rejectQueuedTextSend(QUEUED_TARGET_CHANGED);
      return;
    }
    const queued = takeQueuedTextSend();
    if (!queued) return;
    dispatchText(queued.sessionId, queued.text, queued.attachments, (dispatched) => {
      if (!dispatched) options.addMessage('error', 'The waiting message could not be sent to its session.');
      queued.onDispatched?.(dispatched);
    });
  }

  function rejectQueuedTextSend(message?: string) {
    const queued = takeQueuedTextSend();
    if (!queued) return;
    queued.onDispatched?.(false);
    if (message) options.addMessage('error', message);
  }

  function takeQueuedTextSend() {
    if (queuedSendTimer !== null) window.clearTimeout(queuedSendTimer);
    queuedSendTimer = null;
    const queued = queuedTextSend;
    queuedTextSend = null;
    return queued;
  }

  function sendTurn(
    transport: WebSocket | null,
    sessionId: string,
    messageId: string,
    createdAt: string,
    text: string,
    attachments: ClientAttachment[],
  ): boolean {
    const turn = pendingTurns.get(messageId);
    const onDispatched = turn?.onDispatched;
    if (turn) {
      turn.onDispatched = undefined;
      if (text === RESET_COMMAND) turn.replyAct = 'reset';
      else if (!text) turn.replyAct = 'idle';
    }
    const sent = sendJson({
      sessionId,
      messageId,
      createdAt,
      ...createClientContentPayload(text, attachments),
    }, transport);
    setUserSendStatus(sessionId, messageId, sent ? 'sent' : 'failed');
    if (!sent) finishAssistantMessage(messageId, 'error');
    onDispatched?.(sent);
    return sent;
  }

  function setUserSendStatus(sessionId: string, messageId: string, sendStatus: 'sent' | 'failed') {
    const user = findSession(sessionId)?.messages.find((message) => (
      message.role === 'user' && message.messageId === messageId && message.sendStatus === 'sending'
    ));
    if (user) options.sink.patchMessage(sessionId, user.id, { sendStatus });
  }

  function resendEditedText(userMessageId: string, text: string) {
    const transport = socket;
    if (!canSendNow() || st().reconnectPending) {
      options.addMessage('error', 'Not connected, edited message was not sent.');
      return;
    }

    const trimmed = text.trim();

    const session = options.activeSession();
    if (!session) return;

    const userMessage = session.messages.find((message) => (
      message.id === userMessageId &&
      message.role === 'user'
    ));
    if (!userMessage) return;

    const attachments = toClientAttachments(userMessage.attachments || []);
    if (!trimmed && !attachments.length) return;

    flushPendingStreamUpdates();
    const previousMessageId = userMessage.messageId || null;
    const messageId = makeId();
    if (previousMessageId) {
      removeAssistantForMessage(session.id, previousMessageId);
    }
    options.sink.patchMessage(session.id, userMessage.id, { messageId, sendStatus: 'sending' });
    stopRequests.delete(session.id);
    pendingTurns.set(messageId, { sessionId: session.id });
    ensureAssistantMessage(messageId);
    syncTurns();
    options.sink.touchSession(session.id);
    options.registerSession();

    sendTurn(transport, session.id, messageId, new Date().toISOString(), trimmed, attachments);
  }

  function stopCurrent() {
    if (!canSendNow()) return false;
    // 优先停当前会话正在跑的那一轮；当前会话没有在跑的，就停最近发起的那一轮。
    const pendingMessageId = getActiveSessionPendingMessageId() || getLatestPendingMessageId();
    // 有在途轮次时，归属会话取**那一轮自己的**会话：用户可能已经切走了。
    const session = resolveTurnSession(pendingMessageId).session || options.activeSession();
    if (!session) return false;

    // 没有 pendingTurn 时（比如工具段落的 end 刚把这一轮收尾），
    // 用最近一轮的 messageId 作为停止目标；abort 回执到达时据此找回气泡。
    const targetMessageId = pendingMessageId || getLatestTurnMessageId(session);
    if (targetMessageId) {
      stopRequests.set(session.id, { messageId: targetMessageId, requestedAt: Date.now() });
    }

    // 后端把 `/abort` 当作指令前缀处理（`go.php` 里 `'/abort' === $data['type']`），
    // 不会反射成 `process_abort`；服务端「已停止生成」的回执仍然是 `type: 'abort'`。
    const sent = sendJson({ type: '/abort', sessionId: session.id, messageId: targetMessageId || makeId() });
    if (!sent) stopRequests.delete(session.id);

    // 不在本地收尾：服务端收到 `/abort` 后会回 `type: 'abort'`（或 close/end），
    // 由那条回执决定这一轮是 stopped、done 还是被移除；回执到达前继续展示已经流出的内容。
    return sent;
  }

  function sendSettingAct(act: ClientSettingAct, content?: unknown) {
    if (act === 'saveConfig' && st().reconnectPending) return false;
    if (!canSendNow()) {
      options.addMessage('system', 'Not connected, setting request was not sent.');
      return false;
    }
    return sendJson({
      type: 'setting',
      content: content === undefined ? { act } : { act, data: content },
    });
  }

  function sendSystemAct(act: ClientSystemAct, content?: unknown) {
    if (!canSendNow()) {
      options.addMessage('system', 'Not connected, system request was not sent.');
      return false;
    }
    return sendJson({
      type: 'system',
      content: content === undefined ? { act } : { act, data: content },
    });
  }

  function sendPluginAct(
    act: ClientPluginAct,
    payload: Omit<ClientPluginRequest['content'], 'act'> = {},
  ) {
    if (!canSendNow()) return false;
    return sendJson({
      type: 'plugin',
      content: { ...payload, act },
    });
  }

  function findSession(sessionId: string): ChatSession | null {
    if (options.getSessionById) return options.getSessionById(sessionId);
    const active = options.activeSession();
    return active?.id === sessionId ? active : null;
  }

  /**
   * 出站消息的 **顶层 `sessionId`**，统一从这里取。
   *
   * 后端 `go.php` 的派发是
   * `$this->message->$type_method($data['content'], $data['sessionId'] ?? '')`。
   * `sessionId` 从顶层读取，作为第二个参数传给 `process_*`。
   * 所以：**`sessionId` 一律放顶层，`content` 里只放 act 自己的参数**。
   */
  function currentSessionId(sessionId?: string): string {
    const explicit = (sessionId || '').trim();
    if (explicit) return explicit;
    return options.activeSession()?.id || '';
  }

  function listChatGroups(targetSessionId?: string): boolean {
    const sessionId = currentSessionId(targetSessionId);
    if (!canSendNow() || !sessionId) return false;
    if (groupsRequestSessionId) {
      queuedGroupsSessionId = sessionId;
      return true;
    }
    groupsRequestSessionId = sessionId;
    const sent = sendJson({ type: 'memory', sessionId, content: { act: 'listChatGroups' } });
    if (!sent) groupsRequestSessionId = '';
    return sent;
  }

  /** Shared history request: main window by default; child windows supply their target. */
  function readMemory(
    length = 10,
    createId = 0,
    target: { sessionId?: string; window_type?: 0 | 1; worker_name?: string; requestId?: string } = {},
  ) {
    if (!canSendNow()) {
      options.addMessage('system', 'Not connected, memory history was not loaded.');
      return false;
    }
    const sessionId = currentSessionId(target.sessionId);
    if (!sessionId) return false;
    const windowType = target.window_type ?? 0;
    // Default to the main worker only for the main window; child callers supply the list value.
    const workerName = (target.worker_name ?? (windowType === 0 ? 'AgentBee' : '')).trim();
    if (!workerName) return false;
    return sendJson({
      type: 'memory',
      sessionId,
      content: {
        act: 'read',
        window_type: windowType,
        worker_name: workerName,
        length: Math.max(1, Math.floor(length)),
        create_id: Math.max(0, Math.floor(createId)),
        ...(target.requestId ? { requestId: target.requestId } : {}),
      },
    });
  }

  /**
   * 会话请求。后端（`lib/message.php process_memory`）目前是把 listSessions / deleteSession /
   * renameSession 当作 **memory 类型的一个 act** 实现的，没有独立的 process_session，
   * 所以这里必须发 `type: 'memory'`，否则后端反射不到方法。
   *
   * `sessionId` 走**顶层**：listSessions 带上当前会话（只为统一约定），
   * deleteSession / renameSession 传的是**目标会话**，后端直接读它。
   */
  function sendSessionAct(
    act: ClientSessionAct,
    sessionId?: string,
    content?: Record<string, unknown>,
  ): boolean {
    if (!canSendNow()) {
      options.addMessage('system', 'Not connected, session request was not sent.');
      return false;
    }
    const payload: ClientMessage = SESSION_REQUEST_TYPE === 'session'
      ? { type: 'session', sessionId: currentSessionId(sessionId), content: { ...(content || {}), act } }
      : { type: 'memory', sessionId: currentSessionId(sessionId), content: { ...(content || {}), act } };
    return sendJson(payload);
  }

  function listSessions(): boolean {
    return sendSessionAct('listSessions');
  }

  function deleteSession(sessionId: string): boolean {
    const id = sessionId.trim();
    if (!id) return false;
    // 目标会话 id 放顶层，content 里不带 sessionId。
    return sendSessionAct('deleteSession', id);
  }

  /**
   * 重命名会话：`{ type:'memory', sessionId, content:{ act:'renameSession', session_name } }`。
   * 名字字段用蛇形 `session_name`，对齐后端 `updateSession(session_id, session_name)`。
   */
  function renameSession(sessionId: string, sessionName: string): boolean {
    const id = sessionId.trim();
    const name = sessionName.trim();
    if (!id || !name) return false;
    return sendSessionAct('renameSession', id, { session_name: name });
  }

  function deleteChatGroup(sessionId: string, workerName: string): boolean {
    if (!canSendNow() || !sessionId.trim() || !workerName.trim()) return false;
    return sendJson({
      type: 'memory',
      sessionId,
      content: { act: 'deleteChatGroup', worker_name: workerName },
    });
  }

  function deleteMemory(createId: number) {
    if (!canSendNow()) {
      options.addMessage('system', 'Not connected, memory history was not deleted.');
      return false;
    }
    if (!Number.isSafeInteger(createId) || createId <= 0) return false;
    return sendJson({
      type: 'memory',
      // 后端的 delete 分支不按会话过滤（`create_id` 是主键），但会话相关请求一律带上顶层 sessionId。
      sessionId: currentSessionId(),
      content: { act: 'delete', create_id: createId },
    });
  }

  function clearPendingTurns() {
    clearNoResponseTimer();
    discardPendingStreamUpdates();
    const turns = Array.from(pendingTurns.values());
    pendingTurns.clear();
    turnSessionIds.clear();
    liveMain.clear();
    stopRequests.clear();
    syncTurns();
    turns.forEach((turn) => turn.onDispatched?.(false));
  }

  function removePendingTurn(messageId: string) {
    liveMain.delete(messageId);
    const turn = pendingTurns.get(messageId);
    pendingTurns.delete(messageId);
    turn?.onDispatched?.(false);
  }

  function sendJson(payload: ClientMessage, transport = socket): boolean {
    if (transport !== socket || transport?.readyState !== WebSocket.OPEN) return false;
    try {
      transport.send(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 多端同步：把其他设备广播过来的 `feedback` 落成会话里的一条用户消息。
   *
   * - 只认已存在的会话：未知 session 宁可丢弃，也不写错会话。
   * - 按服务端 `messageId` 去重，重复投递不会出现两条气泡。
   * - 不登记 pendingTurns：这不是本机发起的一轮，不应该触发加载态或超时收尾。
   */
  function appendRemoteFeedbackMessage(msg: ServerMessage) {
    const sessionId = (msg.sessionId || msg.session_id || '').trim();
    if (!sessionId) return;

    const session = findSession(sessionId);
    if (!session) return;

    const messageId = (msg.messageId || '').trim();
    if (messageId && session.messages.some((message) => message.messageId === messageId)) return;

    const content = normalizePayload(msg);
    if (!content.trim()) return;

    flushPendingStreamUpdates();
    const appended = options.sink.appendMessage(session.id, {
      id: makeId(),
      role: 'user',
      content,
      time: nowTime(),
      ...(messageId ? { messageId } : {}),
      ...(typeof msg.sender === 'string' && msg.sender.trim() ? { sender: msg.sender.trim() } : {}),
    });
    // false = 会话已经被删掉：宁可丢弃，也不把它复活。
    if (appended === false) return;

    // 已经有内容了，就不该再被当作「空占位」清掉。
    if (session.keepEmpty) options.sink.patchSession(session.id, { keepEmpty: undefined });
    options.sink.touchSession(session.id);
    options.registerSession();
  }

  function handleServerMessage(raw: string) {
    const parsed = parseServerMessage(raw);
    if (typeof parsed === 'string') {
      // 在收包时绑定唯一在途轮次，不能等缓冲刷新时再猜归属。
      if (pendingTurns.size !== 1) return;
      queueAssistantContent(getLatestPendingMessageId(), parsed);
      return;
    }

    const msg = parsed as ServerMessage;
    const type = getServerType(msg);
    const rawId = getMessageId(msg);
    let messageId = typeof rawId === 'string' ? rawId.trim() || null : null;

    if (type === 'setting') {
      const { act, content } = unwrapActContent(msg);
      const errorMessage = normalizeServerError(msg);
      if (errorMessage) options.addMessage('error', errorMessage);
      options.onSettingMessage?.(act, content, msg);
      return;
    }
    if (type === 'system') {
      const { act, content } = unwrapActContent(msg);
      const errorMessage = normalizeServerError(msg);
      if (errorMessage) options.addMessage('error', errorMessage);
      options.onSystemMessage?.(act, content, msg);
      return;
    }
    if (type === 'plugin') {
      const act = (isRecord(msg.content) ? asString(msg.content.act) : '') || msg.act || '';
      const payload = msg.content !== undefined ? msg.content : msg.data;
      options.onPluginMessage?.(act, payload, msg);
      return;
    }
    if (type === 'memory' || (!type && msg.act === 'listChatGroups')) {
      const { act } = unwrapActContent(msg);
      if (act === 'listChatGroups') {
        const sessionId = msg.sessionId || msg.session_id || groupsRequestSessionId;
        groupsRequestSessionId = '';
        if (sessionId) options.onMemoryMessage?.(act, { ...msg, sessionId });
        const queued = queuedGroupsSessionId;
        queuedGroupsSessionId = '';
        if (queued) listChatGroups(queued);
        return;
      }
      options.onMemoryMessage?.(act, msg);
      return;
    }
    if (type === 'session') {
      const { act } = unwrapActContent(msg);
      options.onSessionMessage?.(act, msg);
      return;
    }
    if (type === 'history') return;
    // 多端同步：其他设备发出的用户消息由后端以 `feedback` 广播过来。
    // 它不是一轮回复，不能走下面的 assistant 兜底分支（否则整包 JSON 会变成气泡）。
    if (type === 'feedback') {
      appendRemoteFeedbackMessage(msg);
      return;
    }
    // 停止回执：按 sessionId/messageId 直接收尾，不依赖通用广播路由，
    // 避免 messageId 对不上时整条回执被吞掉。
    if (type === 'abort') {
      handleAbortMessage(msg);
      return;
    }
    // 广播事件按服务端 session 路由；无 session 的旧协议只能认已知轮次。
    const sessionId = (msg.sessionId || msg.session_id || '').trim();
    const act = type === 'message' ? unwrapActContent(msg).act : '';
    const isImmediateReply = act === 'reset' || act === 'idle';
    if (!sessionId && !messageId && isImmediateReply) {
      messageId = [...pendingTurns].find(([, turn]) => turn.replyAct === act)?.[0] || null;
      if (!messageId) return;
    }
    // Upload and context warnings from go.php have no IDs and are followed by the normal stream.
    if (type === 'error' && !sessionId && !messageId) {
      options.addMessage('error', normalizeServerError(msg));
      return;
    }
    if (sessionId) {
      if (!findSession(sessionId)) {
        if (messageId && pendingTurns.get(messageId)?.sessionId === sessionId) {
          finishAssistantMessage(messageId, 'error');
        }
        return;
      }
      if (!messageId) {
        const candidates = Array.from(pendingTurns.entries())
          .filter(([, turn]) => turn.sessionId === sessionId);
        if (msg.isSubTalk !== 1 && ['end', 'done', 'finish', 'error'].includes(type)) {
          if (type === 'error') options.addMessage('error', normalizeServerError(msg) || normalizePayload(msg), {}, sessionId);
          return finishAssistantMessage(makeId(), type === 'error' ? 'error' : 'done', msg);
        }
        if (candidates.length !== 1) return;
        messageId = candidates[0][0];
      }
      const knownSessionId = pendingTurns.get(messageId)?.sessionId
        || turnSessionIds.get(messageId);
      if (knownSessionId && knownSessionId !== sessionId) return;
      rememberTurn(messageId, sessionId);
    } else {
      if (!messageId) {
        if (pendingTurns.size !== 1) return;
        messageId = getLatestPendingMessageId();
      }
      if (!messageId || (!pendingTurns.has(messageId) && !turnSessionIds.has(messageId))) return;
    }

    streamReceivedTimes.set(msg, nowTime());
    // 主进程发给专家的内容是子窗口的输入，不属于 assistant 回复流。
    if (msg.isSubTalk === 1 && msg.sender === 'AgentBee' && ['content', 'assistant', 'message'].includes(type)) {
      flushPendingStreamUpdates(messageId);
      const text = normalizePayload(msg);
      const turn = resolveTurnSession(messageId);
      if (!turn.session || !turn.messageId || !text) return;
      let input = turn.session.messages.find((message) => (
        message.role === 'user' &&
        message.messageId === turn.messageId &&
        message.isSubTalk === 1 &&
        message.WindowName === msg.WindowName
      ));
      if (!input) {
        input = {
          id: makeId(),
          role: 'user',
          messageId: turn.messageId,
          content: '',
          status: 'done',
          time: nowTime(),
          isSubTalk: 1,
        };
        if (options.sink.appendMessage(turn.session.id, input) === false) return;
      }
      options.sink.patchMessage(turn.session.id, input.id, {
        ...senderMetaPatch(msg),
        content: `${input.content}${text}`,
      });
      options.sink.touchSession(turn.session.id);
      options.scheduleCreateSession();
      refreshNoResponseTimer();
      return;
    }

    if (['content', 'assistant', 'message'].includes(type)) {
      queueAssistantContent(messageId, normalizePayload(msg), msg);
      if (isImmediateReply) {
        return finishAssistantMessage(messageId, msg.status === 'error' ? 'error' : 'done', msg);
      }
      return;
    }
    if (['think', 'thinking', 'status'].includes(type)) return queueAssistantContent(messageId, normalizePayload(msg), msg, 'think');
    // 工具、图片和结束事件可能换 ID，必须先按到达顺序提交前面的文字。
    flushPendingStreamUpdates();
    if (['tool_calls', 'tool_call', 'tool'].includes(type)) return appendAssistantToolEvent(messageId, 'tool_calls', msg);
    if (type === 'tool_result') return appendAssistantToolEvent(messageId, 'tool_result', msg);
    if (type === 'image') return appendAssistantImage(messageId, msg);
    if (['file', 'html', 'document'].includes(type)) return appendAssistantFile(messageId, msg);
    if (type === 'error') {
      const target = resolveTurnSession(messageId).session;
      if (target) {
        options.sink.appendMessage(target.id, {
          id: makeId(), role: 'error', time: nowTime(),
          content: normalizeServerError(msg) || normalizePayload(msg) || 'Server returned an error.',
        });
      }
      return finishAssistantMessage(messageId, 'error', msg);
    }
    if (['end', 'done', 'finish'].includes(type)) return finishAssistantMessage(messageId, 'done', msg);
    // `close` 是服务端「放弃这一轮」的通知，可能指向早已结束的轮次；按保守策略收尾。
    if (type === 'close') return closeAssistantMessage(messageId);

    queueAssistantContent(messageId, JSON.stringify(msg, null, 2), msg);
  }

  function queueAssistantContent(
    messageId: string | null,
    text: string,
    msg?: ServerMessage,
    field: 'content' | 'think' = 'content',
  ) {
    if (!text) return;
    const key = messageId || '__latest__';
    const previous = pendingStreamUpdates.get(key);
    // 同一 ID 的主窗口与专家消息不能共用最后一包的身份。
    if (previous?.message && msg && (previous.message.isSubTalk === 1) !== (msg.isSubTalk === 1)) {
      flushPendingStreamUpdates(key);
    }
    let pending = pendingStreamUpdates.get(key);
    if (!pending) {
      pending = { content: '', think: '' };
      pendingStreamUpdates.set(key, pending);
    }
    pending[field] += text;
    if (msg) pending.message = msg;
    // 收包时只缓冲，不先造空的 assistant。发送新问题、工具和结束事件都会先冲刷缓冲。
    scheduleStreamFlush();
  }

  function scheduleStreamFlush() {
    if (streamFlushTimer !== null) return;
    streamFlushTimer = window.setTimeout(() => {
      streamFlushTimer = null;
      flushPendingStreamUpdates();
    }, STREAM_FLUSH_MS);
  }

  function flushPendingStreamUpdates(messageId?: string | null) {
    const keys = messageId
      ? [messageId]
      : Array.from(pendingStreamUpdates.keys());

    keys.forEach((key) => {
      const pending = pendingStreamUpdates.get(key);
      if (!pending) return;
      pendingStreamUpdates.delete(key);
      const resolvedMessageId = key === '__latest__' ? null : key;
      // 保留正文中的空格/换行，但未知 ID 的纯空白不能单独生成一条消息。
      if (!pending.content.trim() && !pending.think.trim() && resolvedMessageId
        && !pendingTurns.has(resolvedMessageId)
        && !resolveTurnSession(resolvedMessageId).session?.messages.some((item) => (
          item.role === 'assistant' && item.messageId === resolvedMessageId && hasAssistantOutput(item)
        ))) return;
      const turn = ensureAssistantMessage(resolvedMessageId, pending.message, pending);
      if (!turn) return;
      if (!turn.created) {
        options.sink.patchMessage(turn.session.id, turn.assistant.id, {
          ...senderMetaPatch(pending.message),
          ...(pending.content ? { content: turn.assistant.content + pending.content } : {}),
          ...(pending.think ? { think: (turn.assistant.think || '') + pending.think } : {}),
          status: turn.status,
        });
      }
      options.sink.touchSession(turn.session.id);
      options.scheduleCreateSession();
    });

    if (!pendingStreamUpdates.size && streamFlushTimer !== null) {
      window.clearTimeout(streamFlushTimer);
      streamFlushTimer = null;
    }
  }

  function discardPendingStreamUpdates() {
    pendingStreamUpdates.clear();
    if (streamFlushTimer !== null) {
      window.clearTimeout(streamFlushTimer);
      streamFlushTimer = null;
    }
  }

  function ensureAssistantMessage(messageId: string | null, msg?: ServerMessage, initial?: PendingStreamUpdate) {
    const resolvedMessageId = messageId || (pendingTurns.size === 1 ? getLatestPendingMessageId() : null);
    // 既没有 messageId 也没有在等待的轮次：这段内容没有归属。
    // 早先用 makeId() 兜底会凭空造一个空 assistant 气泡，并把它永久留在 pendingTurns 里。
    if (!resolvedMessageId) return null;
    // 归属会话取这一轮发起时记录的那个：流式输出期间切换会话，内容也不会跑错地方。
    const session = resolveTurnSession(resolvedMessageId).session;
    if (!session) return null;
    const isSubTalk = msg?.isSubTalk === 1;

    let assistant = session.messages.find((message) => (
      message.role === 'assistant' &&
      message.messageId === resolvedMessageId &&
      (message.isSubTalk === 1) === isSubTalk
    ));

    // 定时任务可能每个片段换一个 ID，不能因此登记一串永远等不到 end 的本机请求。
    // 同 ID 的用户回复、思考或工具调用后的换 ID 续段继续跟踪。仅有并发请求不算关联。
    const tracked = pendingTurns.has(resolvedMessageId) || (assistant ? assistant.status === 'loading' : (
      session.messages.some((item) => item.role === 'user' && item.messageId === resolvedMessageId)
      || (pendingTurns.size > 0 && session.messages.some((item) => item.role === 'assistant' && item.isSubTalk !== 1
        && item.status === 'loading' && item.messageId && pendingTurns.has(item.messageId)
        && (item.toolEvents?.length || item.think?.trim())))
    ));
    const status: 'loading' | 'done' = tracked ? 'loading' : 'done';
    const isNew = !assistant;
    if (!assistant) {
      const created: ChatMessage = {
        id: makeId(),
        role: 'assistant',
        messageId: resolvedMessageId,
        ...senderMetaPatch(msg),
        content: initial?.content || '',
        think: initial?.think || '',
        toolEvents: [],
        status,
        ...(!msg && tracked ? { localRequest: true } : {}),
        time: msg ? (streamReceivedTimes.get(msg) || nowTime()) : '',
        isSubTalk: isSubTalk ? 1 : 0,
      };
      // false = 会话已被删除：这一轮没有落脚点，直接放弃（绝不复活会话）。
      if (options.sink.appendMessage(session.id, created) === false) return null;
      assistant = created;
    }

    if (tracked && msg && !isSubTalk) {
      if (assistant.status !== 'loading' && !assistant.isRemoteHistory) {
        options.sink.patchMessage(session.id, assistant.id, { status: 'loading' });
      }
      liveMain.add(resolvedMessageId);
    }
    if (msg && !assistant.time && !assistant.isRemoteHistory) {
      const time = streamReceivedTimes.get(msg) || nowTime();
      options.sink.patchMessage(session.id, assistant.id, { time });
      assistant = { ...assistant, time };
    }
    rememberTurn(resolvedMessageId, session.id);
    const result = { session, assistant, messageId: resolvedMessageId, status, created: isNew };
    if (!tracked) return result;
    if (!pendingTurns.has(resolvedMessageId)) {
      pendingTurns.set(resolvedMessageId, { sessionId: session.id });
      syncTurns();
    }
    const turn = pendingTurns.get(resolvedMessageId);
    if (turn && msg && getMessageId(msg)) turn.replyAct = undefined;
    refreshNoResponseTimer();
    return result;
  }

  function appendAssistantToolEvent(messageId: string | null, kind: 'tool_calls' | 'tool_result', msg: ServerMessage) {
    const turn = ensureAssistantMessage(messageId, msg);
    if (!turn) return;
    options.sink.patchMessage(turn.session.id, turn.assistant.id, {
      ...senderMetaPatch(msg),
      toolEvents: [...(turn.assistant.toolEvents || []), normalizeToolEvent(kind, msg, makeId, nowTime)],
      status: turn.status,
    });
    options.sink.touchSession(turn.session.id);
    options.scheduleCreateSession();
  }

  function appendAssistantImage(messageId: string | null, msg: ServerMessage) {
    const image = normalizeImageEvent(msg, makeId, nowTime);
    if (!image) return;

    const turn = ensureAssistantMessage(messageId, msg);
    if (!turn) return;
    options.sink.patchMessage(turn.session.id, turn.assistant.id, {
      ...senderMetaPatch(msg),
      images: [...(turn.assistant.images || []), image],
      status: turn.status,
    });
    options.sink.touchSession(turn.session.id);
    options.scheduleCreateSession();
  }

  function finishAssistantMessage(
    messageId: string | null,
    status: 'done' | 'error' | 'stopped',
    msg?: ServerMessage,
  ) {
    const mainEnd = Boolean(msg && msg.isSubTalk !== 1 && status !== 'stopped');
    flushPendingStreamUpdates(mainEnd ? undefined : messageId);
    const { messageId: resolvedMessageId, session } = resolveTurnSession(messageId);
    // 结束消息可能只带 sessionId、或带的 messageId 与前端 pendingTurns 的 key 对不上
    // （工具轮次后服务端会换成新的 message_id）。这种情况下回退到按 sessionId 定位会话。
    const fallbackSessionId = (msg?.sessionId || msg?.session_id || '').trim();
    const targetSession = session || (fallbackSessionId ? findSession(fallbackSessionId) : null);
    const isSubTalk = msg?.isSubTalk === 1;
    // 要清理的轮次：先放精确解析出的，再对主进程结束消息按当前用户回合段兜底。
    const toClear = new Set<string>();
    if (resolvedMessageId) toClear.add(resolvedMessageId);

    if (targetSession && mainEnd) {
      const messages = targetSession.messages;
      let matchIndex = resolvedMessageId
        ? messages.findIndex((item) => (
          item.role === 'assistant' && item.isSubTalk !== 1 && item.messageId === resolvedMessageId
        ))
        : -1;
      // 已独立展示的推送收到迟到的 end 时，不能结束刚刚发出的用户请求。
      if (matchIndex >= 0 && messages[matchIndex].status !== 'loading'
        && resolvedMessageId && !pendingTurns.has(resolvedMessageId)) return;
      if (matchIndex < 0) {
        // 空推送的未知结束 ID 不能吞掉正在等首包的用户请求。无 ID 的旧协议仍按会话收尾。
        const explicitId = msg && getMessageId(msg);
        matchIndex = messages.findIndex((item) => (
          item.role === 'assistant' && item.isSubTalk !== 1 && item.status === 'loading'
          && (!explicitId || item.toolEvents?.length || item.think?.trim())
        ));
        if (explicitId && matchIndex < 0) return;
      }

      if (matchIndex >= 0) {
        let segmentStart = 0;
        for (let i = matchIndex - 1; i >= 0; i -= 1) {
          if (messages[i].role === 'user' && messages[i].isSubTalk !== 1) {
            segmentStart = i + 1;
            break;
          }
        }
        let segmentEnd = messages.length;
        for (let i = matchIndex + 1; i < messages.length; i += 1) {
          if (messages[i].role === 'user' && messages[i].isSubTalk !== 1) {
            segmentEnd = i;
            break;
          }
        }

        if (segmentStart > 0) {
          const userMsgId = messages[segmentStart - 1].messageId;
          if (userMsgId && pendingTurns.get(userMsgId)?.sessionId === targetSession.id) {
            toClear.add(userMsgId);
          }
        }

        for (let i = segmentStart; i < segmentEnd; i += 1) {
          const item = messages[i];
          if (item.role !== 'assistant' || item.isSubTalk === 1) continue;
          if (item.messageId && pendingTurns.get(item.messageId)?.sessionId === targetSession.id) {
            toClear.add(item.messageId);
          }
          if (item.status !== 'loading') continue;
          if (!hasAssistantOutput(item)) {
            options.sink.removeMessages(targetSession.id, (m) => m.id === item.id);
          } else {
            options.sink.patchMessage(targetSession.id, item.id, {
              ...(item.messageId === resolvedMessageId ? senderMetaPatch(msg) : {}),
              status,
            });
          }
        }

        const hasLaterLoading = messages.slice(segmentEnd).some((item) => (
          item.role === 'assistant' && item.isSubTalk !== 1 && item.status === 'loading'
        ));
        if (!hasLaterLoading) {
          for (const id of liveMain) {
            if (pendingTurns.get(id)?.sessionId === targetSession.id) toClear.add(id);
          }
        }
      } else {
        for (const id of liveMain) {
          if (pendingTurns.get(id)?.sessionId === targetSession.id) toClear.add(id);
        }
      }
      options.sink.touchSession(targetSession.id);
    } else if (targetSession) {
      let assistant = resolvedMessageId
        ? targetSession.messages.find((message) => (
          message.role === 'assistant' && message.messageId === resolvedMessageId
          && (message.isSubTalk === 1) === isSubTalk
        ))
        : undefined;
      // 主进程结束：messageId 对不上时，收尾该会话里唯一一条 loading 的主进程气泡。
      if (!assistant && !isSubTalk) {
        const loading = targetSession.messages.filter((message) => (
          message.role === 'assistant' && message.status === 'loading' && message.isSubTalk !== 1
        ));
        if (loading.length === 1) assistant = loading[0];
      }
      if (assistant?.status === 'loading') {
        options.sink.patchMessage(targetSession.id, assistant.id, { ...senderMetaPatch(msg), status });
      }
      // 主进程结束：精确 messageId 没命中 pendingTurns 时，按会话清掉残留轮次，熄灭黄灯。
      if (!isSubTalk && (!resolvedMessageId || !pendingTurns.has(resolvedMessageId))) {
        pendingTurns.forEach((turn, id) => {
          if (turn?.sessionId === targetSession.id) toClear.add(id);
        });
      }
      options.sink.touchSession(targetSession.id);
    }

    toClear.forEach((id) => {
      liveMain.delete(id);
      removePendingTurn(id);
    });
    syncTurns();
    if (pendingTurns.size) refreshNoResponseTimer();
    options.registerSession();
  }

  function finishAllPendingWithoutResponse() {
    flushPendingStreamUpdates();
    if (!pendingTurns.size) return;

    // 断线信息已由 onclose 的 `Connection closed.` 系统日志及连接状态栏的 `connectionError` 承接，避免重复写入。
    pendingTurns.forEach((_, messageId) => interruptTurn(messageId));
    syncTurns();
    options.registerSession();
  }

  function interruptTurn(messageId: string) {
    const { session } = resolveTurnSession(messageId);
    if (session) {
      setUserSendStatus(session.id, messageId, 'failed');
      const assistant = session.messages.find((message) => (
        message.role === 'assistant' && message.messageId === messageId && message.status === 'loading'
      ));
      if (assistant && hasAssistantOutput(assistant)) {
        // 已有产出：保留这半截回答，只收尾为 stopped；断连提示交给 onclose 系统事件。
        options.sink.updateMessages(session.id, (message) => (
          message.role === 'assistant' && message.messageId === messageId && message.status === 'loading'
            ? { ...message, status: 'stopped' }
            : message
        ));
      } else {
        // 空气泡：直接删掉，避免单独渲染一条空壳。
        options.sink.removeMessages(session.id, (message) => (
          message.role === 'assistant' && message.messageId === messageId && !hasAssistantOutput(message)
        ));
      }
    }
    removePendingTurn(messageId);
  }

  /**
   * 服务端 `abort` 回执：把对应的 assistant 气泡收尾为 stopped。
   *
   * 和 `close` 不同，`abort` 是用户主动停止后的权威回执：
   * - 即使这一轮还没产出内容，也保留气泡并显示服务端返回的「已停止生成」；
   * - 优先按 messageId 精确匹配；匹配不到时，如果目标会话里恰好只有一个 loading
   *   的 assistant，就收尾那一个，避免 messageId 不一致导致回执被吞掉。
   */
  function handleAbortMessage(msg: ServerMessage) {
    const sessionId = (msg.sessionId || msg.session_id || '').trim();
    if (!sessionId) return;

    flushPendingStreamUpdates();
    const session = findSession(sessionId);
    if (!session) return;

    const stopRequest = getActiveStopRequest(session.id);
    const messageId = (msg.messageId || '').trim();
    let assistant = stopRequest
      ? session.messages.find((message) => (
        message.role === 'assistant' && message.messageId === stopRequest.messageId
      ))
      : undefined;

    if (!assistant && messageId) {
      assistant = session.messages.find((message) => (
        message.role === 'assistant' && message.messageId === messageId
      ));
    }

    if (!assistant) {
      const loading = session.messages.filter((message) => (
        message.role === 'assistant' && message.status === 'loading'
      ));
      if (loading.length === 1) assistant = loading[0];
    }

    // 用户点过停止时，即使这一轮已经被 end 提前标成 done，也按回执收尾；
    // 没有停止请求的迟到 abort 仍然忽略，避免把已完成的回复改回去。
    if (!assistant) {
      const statusMessage = extractAbortMessage(msg);
      if (stopRequest && statusMessage) {
        options.sink.appendMessage(session.id, {
          id: makeId(), role: 'system', content: statusMessage, time: nowTime(),
        });
        options.sink.touchSession(session.id);
        options.registerSession();
      }
      stopRequests.delete(session.id);
      return;
    }

    if (assistant.status !== 'loading' && !stopRequest) return;

    const statusMessage = extractAbortMessage(msg);
    // status / statusMessage 一起写：写两次会多一轮订阅通知。
    options.sink.patchMessage(session.id, assistant.id, {
      status: 'stopped',
      ...(statusMessage ? { statusMessage } : {}),
    });

    if (assistant.messageId) {
      removePendingTurn(assistant.messageId);
    }
    stopRequests.delete(session.id);
    syncTurns();
    if (pendingTurns.size) refreshNoResponseTimer();
    options.sink.touchSession(session.id);
    options.registerSession();
  }

  /**
   * 后端 `close` 的语义是「放弃这一轮」，但它并不总是针对正在流式输出的那一轮：
   * go.php 会在处理下一条用户消息前，对残留的 `curr_message_id` 补发一次 close，
   * 一旦那次 flush 失败（或该轮没有 content/think），close 就会指向一个**早已结束并渲染好**的轮次。
   * 所以这里改成保守处理：
   *  - 已结束（done/error/stopped）：什么都不做，close 是过期的
   *  - 仍在 loading 且有内容/思考/工具：按 stopped 收尾，保留已流出的内容
   *  - 仍在 loading 且什么都没产出：没有可保留的东西，移除这个空壳
   */
  function closeAssistantMessage(messageId: string | null) {
    flushPendingStreamUpdates(messageId);
    const { messageId: resolvedMessageId, session } = resolveTurnSession(messageId);
    if (!resolvedMessageId) return;
    if (!session) {
      removePendingTurn(resolvedMessageId);
      syncTurns();
      return;
    }

    const assistant = session.messages.find((message) => (
      message.role === 'assistant' && message.messageId === resolvedMessageId
    ));

    if (assistant && assistant.status !== 'loading') {
      removePendingTurn(resolvedMessageId);
      syncTurns();
      return;
    }

    if (assistant && hasAssistantOutput(assistant)) {
      options.sink.patchMessage(session.id, assistant.id, { status: 'stopped' });
      removePendingTurn(resolvedMessageId);
      syncTurns();
      options.registerSession();
      return;
    }

    options.sink.removeMessages(session.id, (message) => (
      message.role === 'assistant' && message.messageId === resolvedMessageId
    ));
    removePendingTurn(resolvedMessageId);
    syncTurns();
    if (pendingTurns.size) refreshNoResponseTimer();
    options.registerSession();
  }

  function removeAssistantForMessage(sessionId: string, messageId: string) {
    removePendingTurn(messageId);
    syncTurns();
    options.sink.removeMessages(sessionId, (message) => (
      message.role === 'assistant' &&
      message.messageId === messageId
    ));
  }

  function clearNoResponseTimer() {
    if (noResponseTimer === null) return;
    window.clearTimeout(noResponseTimer);
    noResponseTimer = null;
  }

  /**
   * 连接级静默提醒：只要还有在途轮次且连接可用，每次发送或收到任意流式活动时刷新。
   * 满 5 分钟完全无下行活动后，仅写入一条只读系统提示（每段静默最多触发一次），
   * 不中断轮次、不改气泡状态、不清理 pendingTurns。
   */
  function refreshNoResponseTimer() {
    clearNoResponseTimer();
    if (!pendingTurns.size || !canSendNow()) return;
    noResponseTimer = window.setTimeout(() => {
      noResponseTimer = null;
      if (!pendingTurns.size || !canSendNow()) return;
      const targetMessageId = getActiveSessionPendingMessageId() || getLatestPendingMessageId();
      const targetSessionId = resolveTurnSession(targetMessageId).session?.id || '';
      if (targetSessionId) {
        options.addMessage('system', getMessages().responseTimeout, {}, targetSessionId);
      } else {
        options.addMessage('system', getMessages().responseTimeout, {});
      }
    }, NO_RESPONSE_TIMEOUT_MS);
  }

  function scheduleAutoReconnect(delay = getAutoReconnectDelay()) {
    clearAutoRetryTimer();
    if (manualDisconnect || st().autoConnectPaused) return;
    if (document.visibilityState === 'hidden') return;
    if (!navigator.onLine) {
      patch({ isOnline: false, connectionError: makeConnectionIssue('offline', connectionTarget.url) });
      return;
    }

    const now = Date.now();
    if (!autoConnectStartedAt) autoConnectStartedAt = now;
    const remainingMs = AUTO_CONNECT_WINDOW_MS - (now - autoConnectStartedAt);
    if (remainingMs <= 0) {
      pauseAutoConnect('Auto connection stopped after 1 minute of retries. Waiting for manual connection.');
      return;
    }

    const nextDelay = Math.max(0, Math.min(delay, remainingMs));
    patch({ retryScheduled: true });
    autoRetryTimer = window.setTimeout(() => {
      autoRetryTimer = null;
      patch({ retryScheduled: false });
      if (Date.now() - autoConnectStartedAt > AUTO_CONNECT_WINDOW_MS) {
        pauseAutoConnect('Auto connection stopped after 1 minute of retries. Waiting for manual connection.');
        return;
      }
      autoConnectAttempts += 1;
      openConnection(true);
    }, nextDelay);
  }

  function clearAutoRetryTimer() {
    if (st().retryScheduled) patch({ retryScheduled: false });
    if (autoRetryTimer === null) return;
    window.clearTimeout(autoRetryTimer);
    autoRetryTimer = null;
  }

  function getAutoReconnectDelay() {
    const exponent = Math.max(0, autoConnectAttempts - 1);
    return Math.min(AUTO_CONNECT_BASE_RETRY_MS * 2 ** exponent, AUTO_CONNECT_MAX_RETRY_MS);
  }

  function pauseAutoConnect(message: string) {
    autoConnectStartedAt = 0;
    patch({ autoConnectPaused: true, reconnectPending: false });
    clearAutoRetryTimer();
    options.addMessage('system', message);
    rejectQueuedTextSend('The waiting message was not sent because connection retries stopped.');
  }

  function appendAssistantFile(messageId: string | null, msg: ServerMessage) {
    const file = normalizeFileEvent(msg, makeId, nowTime);
    if (!file) {
      queueAssistantContent(messageId, normalizePayload(msg), msg);
      return;
    }

    const turn = ensureAssistantMessage(messageId, msg);
    if (!turn) return;
    options.sink.patchMessage(turn.session.id, turn.assistant.id, {
      ...senderMetaPatch(msg),
      files: [...(turn.assistant.files || []), file],
      status: turn.status,
    });
    options.sink.touchSession(turn.session.id);
    options.scheduleCreateSession();
  }

  function handleOffline() {
    patch({ isOnline: false, connectionError: connectionRequested && !manualDisconnect
      ? makeConnectionIssue('offline', connectionTarget.url)
      : st().connectionError });
    clearAutoRetryTimer();
  }

  function handleOnline() {
    patch({ isOnline: true });
    resumeConnection();
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      flushPendingStreamUpdates();
      options.registerSession();
      hiddenAt = Date.now();
      clearAutoRetryTimer();
      return;
    }

    const hiddenDuration = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    flushPendingStreamUpdates();
    options.registerSession();
    if (!connectionRequested || manualDisconnect) return;
    if (
      canSendNow() &&
      hiddenDuration >= FOREGROUND_RECONNECT_THRESHOLD_MS &&
      !pendingTurns.size
    ) {
      reconnect();
      return;
    }
    resumeConnection();
  }

  function getLatestPendingMessageId(): string | null {
    const ids = Array.from(pendingTurns.keys());
    return ids.length ? ids[ids.length - 1] : null;
  }

  /** 当前会话里最近一轮的 messageId（「停止」优先停用户正在看的这一轮）。 */
  function getActiveSessionPendingMessageId(): string | null {
    const activeId = options.activeSession()?.id;
    if (!activeId) return null;
    let found: string | null = null;
    pendingTurns.forEach((turn, messageId) => {
      if (turn?.sessionId === activeId) found = messageId;
    });
    return found;
  }

  /** 当前会话里最近一条用户消息的 messageId：没有 pendingTurn 时用它作为停止目标。 */
  function getLatestUserMessageId(session: ChatSession): string | null {
    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
      const message = session.messages[index];
      if (message.role === 'user' && message.messageId) return message.messageId;
    }
    return null;
  }

  /** 没有 pendingTurn 时的停止目标：优先最近一条有 assistant 的用户消息，其次最近 assistant。 */
  function getLatestTurnMessageId(session: ChatSession): string | null {
    const userId = getLatestUserMessageId(session);
    if (userId && session.messages.some((message) => (
      message.role === 'assistant' && message.messageId === userId
    ))) {
      return userId;
    }
    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
      const message = session.messages[index];
      if (message.role === 'assistant' && message.messageId) return message.messageId;
    }
    return userId;
  }

  /** 取还没过期的停止请求；超过 TTL 视为迟到，忽略。 */
  function getActiveStopRequest(sessionId: string): StopRequest | null {
    const request = stopRequests.get(sessionId);
    if (!request) return null;
    if (Date.now() - request.requestedAt > STOP_REQUEST_TTL_MS) {
      stopRequests.delete(sessionId);
      return null;
    }
    return request;
  }

  /**
   * 解析一个 messageId 属于哪个会话。
   * 优先用该轮发起时记录的 sessionId——这样流式输出期间切到别的会话，
   * 后续 content/end 仍会落回原会话，而不是写进用户刚切过去的那一个。
   */
  function resolveTurnSession(messageId: string | null): {
    messageId: string | null;
    session: ChatSession | null;
  } {
    const resolvedMessageId = messageId || (pendingTurns.size === 1 ? getLatestPendingMessageId() : null);
    if (!resolvedMessageId) return { messageId: null, session: null };
    const sessionId = pendingTurns.get(resolvedMessageId)?.sessionId
      || turnSessionIds.get(resolvedMessageId);
    const session = sessionId ? findSession(sessionId) : null;
    return { messageId: resolvedMessageId, session };
  }

  /** 服务端身份字段 → 消息 patch。返回 patch 而不是直接改对象，写入统一走 sink。 */
  function senderMetaPatch(msg?: ServerMessage): Partial<ChatMessage> {
    const patch: Partial<ChatMessage> = {};
    if (!msg) return patch;
    if (typeof msg.sender === 'string' && msg.sender.trim()) {
      patch.sender = msg.sender.trim();
    }
    if (typeof msg.workerName === 'string' && msg.workerName.trim()) {
      patch.senderName = msg.workerName.trim();
    }
    if (typeof msg.workerRole === 'string' && msg.workerRole.trim()) {
      patch.senderRole = msg.workerRole.trim();
    }
    if (typeof msg.WindowName === 'string' && msg.WindowName.trim()) {
      patch.WindowName = msg.WindowName.trim();
    }
    if (typeof msg.isSubTalk === 'number') {
      patch.isSubTalk = msg.isSubTalk;
    }
    return patch;
  }

  /** 挂上在线状态与页面可见性监听。React 在 effect 里调用，返回清理函数。 */
  function start(): () => void {
    if (started) return () => undefined;
    started = true;
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      started = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }

  /** 卸载收尾：把在途流刷出来、关掉所有定时器和连接。 */
  function dispose() {
    if (started) {
      // 监听器由 start() 返回的清理函数负责，这里只兜底状态。
      started = false;
    }
    const activeSocket = detachSocket();
    connectionRequested = false;
    manualDisconnect = false;
    hiddenAt = null;
    finishAllPendingWithoutResponse();
    clearPendingTurns();
    clearAutoRetryTimer();
    rejectQueuedTextSend();
    patch({ connected: false, connecting: false, autoConnectPaused: false, reconnectPending: false });
    closeSocket(activeSocket, 'Page unmounted');
  }

  return {
    store,
    getState: st,
    canSend: () => canSendNow(),
    cancelConnect,
    clearConnectionError,
    clearPendingTurns,
    connect,
    deleteChatGroup,
    deleteMemory,
    deleteSession,
    disconnect,
    dispose,
    flushPendingStreamUpdates,
    getConnectionIdentity: (): object | null => canSendNow() ? connectionIdentity : null,
    isConnectedTo: (url: string, token: string) => canSendNow()
      && sameConnectionTarget(connectionTarget, { url: url.trim(), token: token.trim() }),
    listChatGroups,
    listSessions,
    readMemory,
    reconnect,
    renameSession,
    resendEditedText,
    resumeConnection,
    sendPluginAct,
    sendSessionAct,
    sendSettingAct,
    sendSystemAct,
    sendText,
    setWsToken,
    setWsUrl,
    start,
    startAutoConnect,
    stopCurrent,
  };
}

export type WsAgent = ReturnType<typeof createWsAgent>;

function readConnectionDraft({ wsUrl, wsToken }: Pick<WsAgentState, 'wsUrl' | 'wsToken'>): ConnectionTarget {
  return { url: wsUrl.trim(), token: wsToken.trim() };
}

export function isSameWebSocketUrl(first: string, second: string): boolean {
  if (first.trim() === second.trim()) return true;
  try {
    return new URL(first).href === new URL(second).href;
  } catch {
    return false;
  }
}

function sameConnectionTarget(first: ConnectionTarget, second: ConnectionTarget): boolean {
  return first.token === second.token && isSameWebSocketUrl(first.url, second.url);
}

function loadConnectionTarget(): ConnectionTarget {
  try {
    const paired = localStorage.getItem(WS_CONNECTION_STORAGE_KEY);
    if (paired) {
      const target: unknown = JSON.parse(paired);
      if (isRecord(target) && typeof target.url === 'string' && typeof target.token === 'string') {
        return { url: target.url.trim(), token: target.token.trim() };
      }
    }
    const legacyUrl = localStorage.getItem(LEGACY_WS_URL_STORAGE_KEY);
    // The former settings page could overwrite this URL while leaving a different server's token behind.
    const token = paired === null && legacyUrl === null
      ? localStorage.getItem(LEGACY_WS_TOKEN_STORAGE_KEY)?.trim() || ''
      : '';
    return { url: legacyUrl?.trim() || DEFAULT_WS_URL, token };
  } catch {
    return { url: DEFAULT_WS_URL, token: '' };
  }
}

function saveConnectionTarget(target: ConnectionTarget) {
  try {
    localStorage.setItem(WS_CONNECTION_STORAGE_KEY, JSON.stringify(target));
    localStorage.removeItem(LEGACY_WS_TOKEN_STORAGE_KEY);
    localStorage.removeItem(LEGACY_WS_URL_STORAGE_KEY);
  } catch {
    // A browser may disable storage while still allowing a working connection.
  }
}

function closeSocket(socket: WebSocket | null, reason: string) {
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, reason);
}

export function validateWebSocketUrl(
  rawUrl: string,
  pageProtocol = window.location.protocol,
): ConnectionIssue | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return makeConnectionIssue('invalid-url', rawUrl);
  }

  if (!['ws:', 'wss:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || parsed.hash) {
    return makeConnectionIssue('invalid-url', rawUrl);
  }
  if (pageProtocol === 'https:' && parsed.protocol === 'ws:') {
    return makeConnectionIssue('mixed-content', rawUrl);
  }
  return null;
}

export function createWebSocketConnection(
  url: string,
  token: string,
  WebSocketConstructor: typeof WebSocket = WebSocket,
): WebSocket {
  const normalizedToken = token.trim();
  // An empty token is valid: omit the subprotocol list entirely in that case.
  return normalizedToken
    ? new WebSocketConstructor(url, [normalizedToken])
    : new WebSocketConstructor(url);
}

function makeConnectionIssue(
  kind: ConnectionIssueKind,
  url: string,
  detail?: string,
): ConnectionIssue {
  return {
    detail: detail || undefined,
    kind,
    occurredAt: Date.now(),
    url,
  };
}

function unwrapActContent(msg: ServerMessage): { act: string; content: unknown } {
  const content = msg.content;
  if (isRecord(content)) {
    const act = asString(content.act) || msg.act || '';
    const nestedContent = content.data ?? content.config ?? content.models ?? content.result;
    if (nestedContent !== undefined) return { act, content: nestedContent };
    const { act: _act, ...contentWithoutAct } = content;
    return {
      act,
      content: Object.keys(contentWithoutAct).length ? contentWithoutAct : '',
    };
  }

  return {
    act: msg.act || '',
    content: msg.content ?? msg.data ?? msg.message ?? '',
  };
}

function extractAbortMessage(msg: ServerMessage): string {
  if (typeof msg.data === 'string' && msg.data.trim()) return msg.data.trim();
  if (isRecord(msg.data)) {
    const message = asString(msg.data.message).trim();
    if (message) return message;
  }
  return asString(msg.message).trim();
}

function hasAssistantOutput(message: ChatMessage): boolean {
  return Boolean(
    message.content?.trim() ||
    message.think?.trim() ||
    message.images?.length ||
    message.files?.length ||
    message.toolEvents?.length,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toChatAttachments(attachments: ClientAttachment[]): ChatAttachment[] {
  return attachments.map((attachment) => ({
    id: attachment.id,
    name: attachment.name,
    size: attachment.size,
    type: attachment.type,
    base64: attachment.base64,
    ...(attachment.thumbnail ? { thumbnail: attachment.thumbnail } : {}),
  }));
}

function toClientAttachments(attachments: ChatAttachment[]): ClientAttachment[] {
  return attachments.map((attachment) => ({
    id: attachment.id,
    name: attachment.name,
    size: attachment.size,
    type: attachment.type,
    base64: attachment.base64,
    ...(attachment.thumbnail ? { thumbnail: attachment.thumbnail } : {}),
  }));
}

function createClientContentPayload(
  text: string,
  attachments: ClientAttachment[],
): {
  type: 'chat';
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'file'; file: { filename: string; mimeType: string; content: string } }
  >;
} {
  const content = [
    ...(text ? [{ type: 'text' as const, text }] : []),
    ...attachments
      .filter((attachment) => attachment.base64 !== undefined)
      .map((attachment) => ({
        type: 'file' as const,
        file: {
          filename: attachment.name,
          mimeType: attachment.type,
          content: attachment.base64 || '',
        },
      })),
  ];

  return {
    type: 'chat',
    content,
  };
}
