import { createStore } from 'zustand/vanilla';
import type { ChatMessage, ChatSession, MessageRole, RemoteSession } from '../protocol/types';

/**
 * 会话列表与当前落点。**框架无关**：不 import vue / react。
 *
 * 两条硬约束，改之前先读：
 *
 * 1. **业务规则**（99 个 commit 打磨出来的）：空列表是合法状态、后端是会话存在性的权威、
 *    标题只来自 `session_name`、列表顺序首次以后端数组为准。任何一条被"简化"，
 *    都会退回那些老 bug（删了会话刷新又冒出来 / 聊天时被踢回别的会话 / 标题被第一句话改写）。
 * 2. **不可变更新**：这是 React + Zustand 能正确重渲染的前提。
 *    改一条消息必须沿 `sessions -> session -> messages -> message` 逐层浅拷贝，
 *    只改一个字段也要换掉整条路径上的引用；否则 `selector`、`useMemo([session.messages])`、
 *    `React.memo(ChatMessage)` 全都不会更新，界面会停在旧内容上。
 *    所有写入只有一个入口：`commitSession()`。**不要**在别处 `session.messages.push(...)`。
 */
const STORAGE_KEY = 'agentbee.sessions.v3';
const LEGACY_STORAGE_KEY = 'agentbee.sessions.v2';
const SINGLE_SESSION_STORAGE_KEY = 'agentbee.session.v1';
const DEFAULT_TITLE = 'New conversation';
// Legacy recovery data must never be restored as live messages.
const STREAM_STORAGE_KEY = 'agentbee.stream-recovery.v1';
const SAVE_DEBOUNCE_MS = 650;
/** 会话标题取第一句话的前 8 个字，与后端命名规则保持一致。 */
const SESSION_TITLE_LENGTH = 8;
/**
 * 手动重命名允许的长度上限。
 * 比自动标题的 8 字宽很多（自动标题是从第一句话截的，手动是用户自己写的），
 * 但仍要有个上限：侧边栏只有一行，太长只会被省略号吃掉，还会把存储撑大。
 */
export const MAX_SESSION_TITLE_LENGTH = 40;

export interface SessionStoreOptions {
  /** 未起标题时的占位文案（走 i18n）。不传时退回 DEFAULT_TITLE。 */
  defaultTitle?: () => string;
}

export interface SessionState {
  sessions: ChatSession[];
  activeSessionId: string;
  /**
   * 兜底会话：列表为空时给界面一个能渲染的对象。
   * **绝不塞进 `sessions`**——一旦塞进去就会被持久化，刷新后变成凭空多出来的一条。
   */
  fallbackSession: ChatSession;
  /** 本地系统事件（跨 fallbackSession 与真实会话保留，退出/切服时清空）。 */
  systemEvents: ChatMessage[];
}

export function createSessionStore(options: SessionStoreOptions = {}) {
  const store = createStore<SessionState>(() => ({
    sessions: [],
    activeSessionId: '',
    fallbackSession: createEmptySession(resolveDefaultTitle()),
    systemEvents: [],
  }));

  let saveTimer: number | null = null;
  let storageDisabled = false;
  /**
   * 「本次打开还没有落点」。
   *
   * 窗口刚打开时不存在「用户正在某个会话里」这回事，所以第一份 `listSessions` 回来后
   * 应该直接站到列表第一条（按最后活动时间排序，即最近一条），
   * 而不是停在本地缓存里的某条上、更不该凭空造一个新的。
   *
   * 一旦用户自己动过（发消息 / 新建 / 切换 / 删除 / 改名），这个标记立刻作废：
   * 之后再收到 listSessions（手动刷新、断线重连）绝不能把用户从他正在聊的会话里踢走。
   */
  let initialPlacementPending = true;
  /** 后端上一份 `listSessions` 返回的会话顺序；仅首次远端同步用于建立基准顺序。 */
  let remoteOrder: string[] = [];
  let remoteOrderInitialized = false;

  const state = () => store.getState();

  /** 用户自己决定了落点（或已经在某个会话里活动过）：放弃首次自动定位。 */
  function markPlacementDecided() {
    initialPlacementPending = false;
  }

  function resolveDefaultTitle(): string {
    const label = options.defaultTitle?.()?.trim();
    return label || DEFAULT_TITLE;
  }

  /** 占位标题（还没起过名字的会话）：当前语言的占位文案和遗留英文名都算。 */
  function isPlaceholderTitle(title: string): boolean {
    const trimmed = (title || '').trim();
    return !trimmed || trimmed === resolveDefaultTitle() || trimmed === DEFAULT_TITLE;
  }

  /** 「空会话」：一句话都没说过、标题还是占位文案、也没被手动命名过。 */
  function isEmptySession(session: ChatSession): boolean {
    return session.messages.length === 0
      && !session.titleEdited
      && isPlaceholderTitle(session.title);
  }

  /**
   * 不该落盘的空壳：空会话 + 不是后端下发的。
   * 后端下发的空会话（有 `remoteName`）要留着：它代表服务端真实存在的会话。
   */
  function isUnusedEmptySession(session: ChatSession): boolean {
    return !session.remoteName && isEmptySession(session);
  }

  /**
   * 本地兜底出来的「空占位」：不该落盘的空壳 + 不是用户主动新建的。
   * 用户主动点「新建会话」留的空壳（`keepEmpty`）不算在内。
   */
  function isBlankPlaceholderSession(session: ChatSession): boolean {
    return !session.keepEmpty && isUnusedEmptySession(session);
  }

  // ---------------------------------------------------------------------------
  // 写入：全部从这里走（不可变）
  // ---------------------------------------------------------------------------

  /**
   * 替换列表里的某条会话。**每次会话内容变化都必须过这里**：
   * 它负责生成新的 `sessions` 数组和新的 `session` 对象引用。
   * 会话已经不在列表里（被删掉）时静默返回 false —— 迟到的事件绝不能把会话复活。
   */
  function commitSession(nextSession: ChatSession): boolean {
    const list = state().sessions;
    const index = list.findIndex((session) => session.id === nextSession.id);
    if (index < 0) return false;
    const nextList = [...list];
    nextList[index] = nextSession;
    store.setState({ sessions: nextList });
    return true;
  }

  /** 会话级字段（标题 / 时间戳 / keepEmpty…）就地改。 */
  function patchSession(sessionId: string, patch: Partial<ChatSession>): boolean {
    const session = getSessionById(sessionId);
    if (!session) return false;
    return commitSession({ ...session, ...patch });
  }

  /** 往指定会话追加一条消息（复制 messages 数组）。 */
  function appendMessage(sessionId: string, message: ChatMessage): boolean {
    const session = getSessionById(sessionId);
    if (!session) return false;
    return commitSession({ ...session, messages: [...session.messages, message] });
  }

  /** 整批替换消息（复制数组，元素引用保持不变）。 */
  function setMessages(sessionId: string, messages: ChatMessage[]): boolean {
    const session = getSessionById(sessionId);
    if (!session) return false;
    return commitSession({ ...session, messages: [...messages] });
  }

  /**
   * 改一条消息的字段。路径上每一层都换新引用：
   * `messages` 数组 + 目标 `message`，其余消息与其它会话保持原引用（便于 memo 命中）。
   */
  function patchMessage(
    sessionId: string,
    messageId: string,
    patch: Partial<ChatMessage>,
  ): boolean {
    const session = getSessionById(sessionId);
    if (!session) return false;
    let touched = false;
    const messages = session.messages.map((message) => {
      if (message.id !== messageId) return message;
      touched = true;
      return { ...message, ...patch };
    });
    if (!touched) return false;
    return commitSession({ ...session, messages });
  }

  /** 按谓词删除消息（复制数组，被保留的消息保持原引用）。 */
  function removeMessages(
    sessionId: string,
    predicate: (message: ChatMessage) => boolean,
  ): boolean {
    const session = getSessionById(sessionId);
    if (!session) return false;
    const messages = session.messages.filter((message) => !predicate(message));
    if (messages.length === session.messages.length) return false;
    return commitSession({ ...session, messages });
  }

  /**
   * 批量映射消息（保留顺序、替换被改动的元素）。
   * 用于「删除一条历史记录后，把同一轮里剩余的输出重新算一遍」这类操作。
   */
  function updateMessages(
    sessionId: string,
    mapper: (message: ChatMessage) => ChatMessage,
  ): boolean {
    const session = getSessionById(sessionId);
    if (!session) return false;
    return commitSession({ ...session, messages: session.messages.map(mapper) });
  }

  /** 列表级重排：只在本地活动 / 首次同步时用，元素引用保持不变。 */
  function setSessionOrder(nextList: ChatSession[]) {
    store.setState({ sessions: nextList });
  }

  /** 一次会话活动：刷新时间戳，并把它顶到列表最前（顺序由本地活动维护）。 */
  function touchSession(target: ChatSession | string): void {
    const id = typeof target === 'string' ? target : target.id;
    const list = state().sessions;
    const index = list.findIndex((session) => session.id === id);
    if (index < 0) return;
    const touched = { ...list[index], updatedAt: new Date().toISOString() };
    const next = [...list];
    next[index] = touched;
    if (index > 0) {
      next.splice(index, 1);
      next.unshift(touched);
    }
    setSessionOrder(next);
  }

  // ---------------------------------------------------------------------------
  // 读取
  // ---------------------------------------------------------------------------

  /** 当前会话：找不到就退回兜底会话（列表为空时它保证永远有值）。 */
  function getActiveSession(): ChatSession {
    const { sessions, activeSessionId, fallbackSession } = state();
    return sessions.find((session) => session.id === activeSessionId) || fallbackSession;
  }

  /** 按 id 取会话：流式事件要落回「发起这一轮的会话」，而不是切换后的当前会话。 */
  function getSessionById(sessionId: string): ChatSession | null {
    if (!sessionId) return null;
    return state().sessions.find((session) => session.id === sessionId) || null;
  }

  /**
   * 保证 `activeSessionId` 指向列表里真实存在的一项。
   * **列表为空是合法状态**：这时只把 id 清空并退回兜底会话，绝不补一条进列表。
   */
  function ensureSession(): ChatSession {
    const { sessions, activeSessionId, fallbackSession } = state();
    const found = sessions.find((session) => session.id === activeSessionId);
    if (found) return found;
    const nextId = sessions.length ? sessions[0].id : '';
    if (nextId !== activeSessionId) store.setState({ activeSessionId: nextId });
    return sessions[0] || fallbackSession;
  }

  function clearSaveTimer() {
    if (saveTimer === null) return;
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }

  function loadSessions() {
    clearSaveTimer();
    storageDisabled = false;
    remoteOrder = [];
    remoteOrderInitialized = false;
    // 一次新的「打开」：落点重新交给第一份 listSessions 决定。
    initialPlacementPending = true;
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    localStorage.removeItem(SINGLE_SESSION_STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STREAM_STORAGE_KEY);
    // Browser storage is not authoritative for task liveness or deleted history.
    // Start clean; history is loaded from the server, streams stay in page memory.
    store.setState({
      sessions: [],
      activeSessionId: '',
      fallbackSession: createEmptySession(resolveDefaultTitle()),
      systemEvents: [],
    });
    ensureSession();
  }

  /**
   * 历史上这里会持久化聊天记录，后来被刻意移除（会话与消息一律以后端为准）。
   * 保留调用点，但**不要再写 localStorage**：漏掉 end 事件的残流会在刷新后复活。
   */
  function registerSession() {
    if (storageDisabled) return;
    clearSaveTimer();
  }

  function scheduleCreateSession() {
    if (storageDisabled || saveTimer !== null) return;
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      registerSession();
    }, SAVE_DEBOUNCE_MS);
  }

  function clearLocalHistory() {
    storageDisabled = true;
    clearSaveTimer();
    initialPlacementPending = true;
    // 本地历史清掉了，后端的顺序也一并作废：下次 listSessions 回来重新建立。
    remoteOrder = [];
    remoteOrderInitialized = false;
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    localStorage.removeItem(SINGLE_SESSION_STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STREAM_STORAGE_KEY);
    store.setState({
      sessions: [],
      activeSessionId: '',
      fallbackSession: createEmptySession(resolveDefaultTitle()),
      systemEvents: [],
    });
    ensureSession();
  }

  function ensureConversationSession(): ChatSession {
    markPlacementDecided();
    return getSessionById(state().activeSessionId) || createSession();
  }

  function addMessage(role: MessageRole, content: string, extra?: Partial<ChatMessage>): ChatMessage;
  function addMessage(role: MessageRole, content: string, extra: Partial<ChatMessage>, sessionId: string): ChatMessage | null;
  function addMessage(role: MessageRole, content: string, extra: Partial<ChatMessage> = {}, sessionId?: string) {
    const isConversation = role === 'user' || role === 'assistant';
    const current = sessionId ? getSessionById(sessionId)
      : isConversation ? ensureConversationSession() : getActiveSession();
    if (!current) return null;
    if (isConversation) markPlacementDecided();

    const message: ChatMessage = {
      id: makeId(),
      role,
      content: content || '',
      time: nowTime(),
      ...extra,
    };

    // 已经有内容了，就不该再被当作「空占位」清掉。
    const base = current.keepEmpty ? omitKeepEmpty(current) : current;
    const withMessage: ChatSession = { ...base, messages: [...base.messages, message] };
    const titled = applyFirstMessageTitle(withMessage, message, resolveDefaultTitle());

    if (commitSession(titled)) {
      if (isConversation) touchSession(titled.id);
    } else {
      // 兜底会话不在列表里：改它必须换掉 `fallbackSession` 引用，否则界面不会重渲染。
      store.setState({ fallbackSession: titled });
    }
    if (role === 'system' && !extra.isRemoteHistory) {
      store.setState({ systemEvents: [...state().systemEvents, message].slice(-50) });
    }
    scheduleCreateSession();
    return message;
  }

  function updateMessageContent(messageId: string, content: string): ChatMessage | null {
    const session = getActiveSession();
    const message = session.messages.find((item) => item.id === messageId);
    if (!message || message.role !== 'user') return null;

    if (state().sessions.some((item) => item.id === session.id)) {
      patchMessage(session.id, messageId, { content });
      patchSession(session.id, { updatedAt: new Date().toISOString() });
    }
    registerSession();
    return { ...message, content };
  }

  /**
   * 新建会话：sessionId 由前端生成，后端收到第一条消息后自动入库。
   * 标 `keepEmpty`：这是用户主动要的空会话，拿到历史列表时不能被当成占位清掉。
   */
  function createSession(): ChatSession {
    markPlacementDecided();
    const session = createEmptySession(resolveDefaultTitle(), true);
    store.setState((current) => ({
      sessions: [session, ...current.sessions],
      activeSessionId: session.id,
    }));
    registerSession();
    return session;
  }

  function switchSession(sessionId: string): boolean {
    const { sessions, activeSessionId } = state();
    const exists = sessions.some((session) => session.id === sessionId);
    if (!exists || sessionId === activeSessionId) return false;
    markPlacementDecided();
    store.setState({ activeSessionId: sessionId });
    registerSession();
    return true;
  }

  /**
   * 手动重命名会话标题。几个刻意的取舍：
   * - 空白标题直接拒绝（返回 null），不做「清空即恢复默认名」。
   * - 前后空格折叠、连续空白合并、超长按 `MAX_SESSION_TITLE_LENGTH` 截断。
   * - 打上 `titleEdited`：之后不会被后端 `session_name` 或第一句话改写。
   * - **不动 `updatedAt`**：改名不是一次会话活动，不该让列表重新排序。
   */
  function renameSession(sessionId: string, title: string): string | null {
    const session = getSessionById(sessionId);
    if (!session) return null;

    const normalized = normalizeSessionTitle(title);
    if (!normalized) return null;

    markPlacementDecided();
    patchSession(sessionId, { title: normalized, titleEdited: true });
    registerSession();
    return normalized;
  }

  /**
   * 把标题回滚成改名前（后端 `renameSession` 失败时用）。
   * 与 `renameSession()` 的差别：`titleEdited` 也一并还原——这次改名根本没生效，
   * 不该留下「用户手动命名过」的痕迹，否则自动命名会被永久挡掉。
   */
  function restoreSessionTitle(sessionId: string, title: string, titleEdited: boolean): boolean {
    const session = getSessionById(sessionId);
    if (!session || !title) return false;
    const next: ChatSession = { ...session, title };
    if (titleEdited) next.titleEdited = true;
    else omitKey(next, 'titleEdited');
    commitSession(next);
    registerSession();
    return true;
  }

  function removeSession(sessionId: string): boolean {
    const list = state().sessions;
    const index = list.findIndex((session) => session.id === sessionId);
    if (index < 0) return false;

    markPlacementDecided();
    const wasActive = list[index].id === state().activeSessionId;
    const next = [...list.slice(0, index), ...list.slice(index + 1)];

    // 删掉当前会话后落到最近的一条；全删光就保持空列表——不再自动补一条空会话。
    store.setState({
      sessions: next,
      ...(wasActive ? { activeSessionId: '' } : {}),
      ...(next.length ? {} : { fallbackSession: createEmptySession(resolveDefaultTitle()) }),
    });
    ensureSession();
    registerSession();
    return true;
  }

  /**
   * 把后端 `listSessions` 的返回合并进本地列表。**服务端是会话是否存在的权威来源**：
   * - 后端有、本地没有 → 新增（本地新建但还没发过消息的保留，它还没入库）。
   * - 两边都有 → 补 `remoteName` 和标题（`session_name` 是标题唯一来源，手动改过名的除外）。
   * - 本地标着「来自后端」、后端却没有 → 服务端已删，本地跟着删（否则会复活）。
   * - 本地空占位 → 丢掉。
   * 落点：**本次打开的第一份 listSessions 直接定位到排序后第一条**；
   * 用户自己动过之后不再自动定位，手动刷新和断线重连都不会把他踢走。
   */
  function applyRemoteSessions(remote: RemoteSession[], streamingSessionIds: readonly string[] = []): void {
    // 只在「本次打开的第一份 listSessions」上生效；读到就作废，提前 return 的路径也算。
    const pendingInitialPlacement = initialPlacementPending;
    initialPlacementPending = false;

    const remoteIds = new Set(
      remote.map((item) => String(item.session_id || '').trim()).filter(Boolean),
    );

    // 合并前先判断：本地除了空占位，是不是还有真实内容（有消息，或来自后端的会话）。
    const activeId = state().activeSessionId;
    // 只在合并前就存在的占位里挑，避免误伤「后端名称恰好为空」的新会话。
    const placeholderIds = new Set(
      state().sessions.filter(isBlankPlaceholderSession).map((session) => session.id),
    );
    // 等在途回复落定后，再根据列表移除远端缺失的会话。重连的列表快照可能早于聊天落库。
    const missingRemoteIds = new Set(
      state().sessions
        .filter((session) => Boolean(session.remoteName) && !remoteIds.has(session.id)
          && !streamingSessionIds.includes(session.id))
        .map((session) => session.id),
    );

    let nextList = [...state().sessions];
    let changed = false;

    remote.forEach((item) => {
      const id = String(item.session_id || '').trim();
      if (!id) return;
      const index = nextList.findIndex((session) => session.id === id);
      const name = String(item.session_name || '').trim();

      if (index >= 0) {
        const existing = nextList[index];
        let next = existing;
        if (name && existing.remoteName !== name) {
          // 标题以接口为准：只要不是用户手动改过名，就跟随后端的 `session_name`。
          next = { ...next, remoteName: name, ...(existing.titleEdited ? {} : { title: name }) };
        }
        const remoteUpdatedAt = toIsoTime(item.last_time) || toIsoTime(item.create_time);
        if (remoteUpdatedAt && Date.parse(remoteUpdatedAt) > (Date.parse(existing.updatedAt) || 0)) {
          next = { ...next, updatedAt: remoteUpdatedAt };
        }
        if (next !== existing) {
          nextList[index] = next;
          changed = true;
        }
        return;
      }

      nextList.push({
        id,
        title: name || resolveDefaultTitle(),
        remoteName: name || undefined,
        createdAt: toIsoTime(item.create_time),
        updatedAt: toIsoTime(item.last_time) || toIsoTime(item.create_time) || new Date().toISOString(),
        messages: [],
      });
      changed = true;
    });

    // 记下后端返回顺序；渲染顺序必须与该数组一致。
    const nextOrder = remote
      .map((item) => String(item.session_id || '').trim())
      .filter(Boolean);
    const shouldApplyRemoteOrder = !remoteOrderInitialized;
    remoteOrder = nextOrder;
    remoteOrderInitialized = true;

    // 后续刷新只合并字段，不覆盖本地消息活动形成的顺序。
    if (!changed && !placeholderIds.size && !missingRemoteIds.size) {
      ensureSession();
      return;
    }

    // 仅首次获取列表时严格采用后端数组顺序；之后由本地消息活动维护顺序。
    if (shouldApplyRemoteOrder) nextList = sortByRemoteOrder(nextList);

    // 丢掉空占位（含历史遗留），以及服务端已经不存在的本地记录。
    const dropsFallback = placeholderIds.size > 0 || missingRemoteIds.size > 0;
    if (dropsFallback) {
      nextList = nextList.filter((session) => (
        !placeholderIds.has(session.id) && !missingRemoteIds.has(session.id)
      ));
    }

    const keepActive = !pendingInitialPlacement && nextList.some((session) => session.id === activeId);

    store.setState({
      sessions: nextList,
      activeSessionId: keepActive ? activeId : nextList[0]?.id || '',
      ...(dropsFallback ? { fallbackSession: createEmptySession(resolveDefaultTitle()) } : {}),
    });

    registerSession();
  }

  /**
   * 后端会话严格按 `listSessions` 返回的数组顺序排列。
   * 本地新建且尚未入库的会话保持原有相对顺序，并排在后端会话之前。
   */
  function sortByRemoteOrder(list: ChatSession[]): ChatSession[] {
    const position = new Map(remoteOrder.map((id, index) => [id, index]));
    return [...list].sort((left, right) => {
      const leftIndex = position.get(left.id);
      const rightIndex = position.get(right.id);
      if (leftIndex === undefined && rightIndex === undefined) return 0;
      if (leftIndex === undefined) return -1;
      if (rightIndex === undefined) return 1;
      return leftIndex - rightIndex;
    });
  }

  /** 卸载前的收尾：把在途的防抖落完（当前实现不落盘，只清计时器）。 */
  function dispose() {
    if (saveTimer === null) return;
    clearSaveTimer();
    registerSession();
  }

  ensureSession();

  return {
    store,
    getState: () => state(),
    // 读取
    getActiveSession,
    getSessionById,
    // 列表级
    addMessage,
    applyRemoteSessions,
    clearLocalHistory,
    createSession,
    ensureConversationSession,
    dispose,
    loadSessions,
    registerSession,
    removeSession,
    renameSession,
    restoreSessionTitle,
    scheduleCreateSession,
    switchSession,
    touchSession,
    updateMessageContent,
    // 会话 / 消息级（不可变写入，wsAgent 与 chatController 都走这里）
    appendMessage,
    patchMessage,
    patchSession,
    removeMessages,
    setMessages,
    updateMessages,
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;

/** wsAgent / chatController 依赖的写入面：任何实现都必须是不可变写。 */
export interface SessionMutationSink {
  appendMessage(sessionId: string, message: ChatMessage): boolean | void;
  patchMessage(sessionId: string, messageId: string, patch: Partial<ChatMessage>): boolean | void;
  removeMessages(sessionId: string, predicate: (message: ChatMessage) => boolean): boolean | void;
  setMessages(sessionId: string, messages: ChatMessage[]): boolean | void;
  updateMessages(sessionId: string, mapper: (message: ChatMessage) => ChatMessage): boolean | void;
  patchSession(sessionId: string, patch: Partial<ChatSession>): boolean | void;
  touchSession(sessionId: string): void;
}

export function makeId(): string {
  if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
  return `session-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function nowTime(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

/** 会话标题 = 第一条用户消息的前 8 个字。 */
export function buildSessionTitle(text: string, fallback: string = DEFAULT_TITLE): string {
  const collapsed = (text || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return fallback;
  return collapsed.length > SESSION_TITLE_LENGTH
    ? `${collapsed.slice(0, SESSION_TITLE_LENGTH)}…`
    : collapsed;
}

/**
 * 手动标题的规范化：折叠空白 + 截断。返回空串表示这个标题不可用。
 * 截断不加省略号，这样「再次编辑一个已被截断的标题」不会越滚越长。
 */
export function normalizeSessionTitle(title: string): string {
  const collapsed = (title || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > MAX_SESSION_TITLE_LENGTH
    ? collapsed.slice(0, MAX_SESSION_TITLE_LENGTH)
    : collapsed;
}

/** 返回**新的**会话对象：标题规则命中才换引用，否则原样返回（便于上层判等）。 */
function applyFirstMessageTitle(
  session: ChatSession,
  message: ChatMessage,
  fallback: string,
): ChatSession {
  if (message.role !== 'user') return session;
  // 手动改过名的会话不再自动起名，否则用户刚写的标题会被第一句话顶掉。
  if (session.titleEdited) return session;
  // 标题已经有接口来源了：**以 WS 返回的 `session_name` 为准，不再跟着内容变**。
  // 这条守卫是必需的：后端会话在本地是空消息数组（历史要等 `memory read` 回来才填），
  // 所以「打开一个后端会话 → 立刻发第一句话」时这里只找得到那一条 user 消息。
  if (session.remoteName) return session;
  const userMessages = session.messages.filter((item) => item.role === 'user');
  // 已经有更早的用户消息就说明标题早就定过了。
  if (userMessages.length > 1) return session;
  return { ...session, title: buildSessionTitle(message.content, fallback) };
}

function createEmptySession(title: string = DEFAULT_TITLE, keepEmpty = false): ChatSession {
  const now = new Date().toISOString();
  return {
    id: makeId(),
    title,
    createdAt: now,
    updatedAt: now,
    ...(keepEmpty ? { keepEmpty } : {}),
    messages: [],
  };
}

/** 不可变地去掉一个可选字段（spread 会把 key 留成 undefined）。 */
function omitKeepEmpty(session: ChatSession): ChatSession {
  const next = { ...session };
  omitKey(next, 'keepEmpty');
  return next;
}

function omitKey<T extends object>(target: T, key: keyof T & string) {
  delete (target as Record<string, unknown>)[key];
}

function toIsoTime(value: string | number | undefined): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value * 1000).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.replace(/-/g, '/'));
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return '';
}
