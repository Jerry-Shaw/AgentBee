import { createStore } from 'zustand/vanilla';
import type {
  ChatMessage,
  ChatFile,
  ClientSettingAct,
  MemoryRecord,
  ServerMessage,
  ServerVersionInfo,
} from '../protocol/types';
import { normalizeServerError } from '../protocol/normalizers';
import { matchesHistoryIdentity, remainingLiveOutput } from '../utils/historyIdentity';
import {
  mergeLocalAndMemoryMessages,
  memoryRecordListsEqual,
  parseMemoryRecords,
  parseRemoteSessions,
  sortUniqueMemoryRecords,
  toNonNegativeInteger,
} from './memoryHistory';
import { getMessages } from './i18n';
import { pushToast } from './toastStore';
import { makeId, type SessionStore } from './sessionStore';
import type { ConnectionIssue, ConnectionIssueKind, WsAgent } from './wsAgentStore';

/**
 * 业务编排层。**框架无关**：不 import vue / react，也不碰 DOM。
 *
 * 承接的是原来 App.vue 里那些「不是 UI」的部分：记忆分页 / 去重 / 删除、
 * 子专家历史、会话 CRUD 的收尾、设置读写、产物预览的打开状态。
 *
 * 显式排除（属于视图层，Phase 1–3 由 React 组件承担）：
 * 滚动锚定、侧栏收起、抽屉开合、面板拖拽宽度、页面可见性对滚动的打断。
 * 需要滚动配合的地方只留回调钩子（`onBeforeOlderPage` / `onHistoryChanged`）。
 */
const MEMORY_PAGE_SIZE = 15;
const MEMORY_LATEST_PAGE_SIZE = 30;
const MEMORY_RESPONSE_TIMEOUT_MS = 15_000;
const SESSION_RESPONSE_TIMEOUT_MS = 15_000;
const CONFIG_SAVE_TIMEOUT_MS = 15_000;
const SUB_AGENT_DELETE_TIMEOUT_MS = 30_000;
const LEGACY_MEMORY_CACHE_STORAGE_KEY = 'agentbee.memoryCache.v1';

export type SettingStatusTone = 'success' | 'warning' | 'error';
export type MemoryReadMode = 'latest' | 'older';

interface HistoryBatch {
  sessionId: string;
  mode: MemoryReadMode;
  cursor: number;
  pages: MemoryRecord[][];
  /** null 表示还在等待上次被中断的读取结束。 */
  requestId: string | null;
}

export interface BasicSettings {
  apiKey: string;
  apiUrl: string;
  inSandbox: boolean;
  modelName: string;
  workspacePath: string;
  workspaceUrl: string;
}

export interface ChildHistory {
  records: MemoryRecord[];
  loading: boolean;
  error: string;
  hasMore: boolean;
  mode: 'latest' | 'older';
}

export interface ChatControllerState {
  memoryRecords: MemoryRecord[];
  memoryHasMore: boolean;
  memoryLoading: boolean;
  memoryError: string;
  memoryReadMode: MemoryReadMode | null;
  historyLoadedSessionId: string;

  sessionLoading: boolean;
  sessionDeleting: boolean;
  sessionDeleteCandidateId: string | null;
  sessionError: string;

  subAgentGroups: Record<string, string[]>;
  selectedSubAgentName: string | null;
  childHistories: Record<string, ChildHistory>;

  previewFile: ChatFile | null;

  agentConfig: Record<string, unknown>;
  configJson: string;
  configJsonError: string;
  configSaving: boolean;
  settingStatus: string;
  settingStatusTone: SettingStatusTone;
  availableModels: string[];
  serverVersion: ServerVersionInfo | null;
}

export interface ChatControllerOptions {
  agent: WsAgent;
  sessions: SessionStore;
  /** 老历史页插入前调（视图层据此刻锚点）。 */
  onBeforeOlderPage?: () => void;
  /** 历史记录被替换后调（视图层滚动修正 / 贴底）。 */
  onHistoryChanged?: () => void;
}

export function createChatController(options: ChatControllerOptions) {
  const { agent, sessions } = options;

  const store = createStore<ChatControllerState>(() => ({
    memoryRecords: [],
    memoryHasMore: true,
    memoryLoading: false,
    memoryError: '',
    memoryReadMode: null,
    historyLoadedSessionId: '',
    sessionLoading: false,
    sessionDeleting: false,
    sessionDeleteCandidateId: null,
    sessionError: '',
    subAgentGroups: {},
    selectedSubAgentName: null,
    childHistories: {},
    previewFile: null,
    agentConfig: createDefaultAgentConfig(),
    configJson: '',
    configJsonError: '',
    configSaving: false,
    settingStatus: '',
    settingStatusTone: 'success',
    availableModels: [],
    serverVersion: null,
  }));
  store.setState({ configJson: stringifyConfig(createDefaultAgentConfig()) });

  const st = () => store.getState();
  const t = () => getMessages();

  localStorage.removeItem(LEGACY_MEMORY_CACHE_STORAGE_KEY);

  let historySessionId = '';
  let historyBatch: HistoryBatch | null = null;
  // PHP 2.3/2.4 的 read 只回传会话和窗口。每个会话在同一连接上最多留一笔待丢弃的读取。
  const interruptedReads = new Map<string, string>();
  // 旧版 listSessions 也不回传 ID，按同一 socket 的发送顺序区分普通刷新和等待旧 read 的请求。
  const sessionLists: Array<{ sessionId: string; interruptedId: string } | null> = [];
  let echoesReadId = false;
  let failedReadMode: MemoryReadMode | null = null;
  let memoryResponseTimer: number | null = null;
  let pendingMemoryReadMode: MemoryReadMode | null = null;
  let sessionResponseTimer: number | null = null;
  /**
   * 删除专用的超时计时器。
   * 不能复用 `sessionResponseTimer`：那个的守卫是 `sessionLoading`，删除时它一直是 false，
   * 计时器会直接空跑——会话既没删掉、界面上又没有任何解释。
   */
  let sessionDeleteTimer: number | null = null;
  let settingsConfigRequested = false;
  let pendingConfigSave: { previousModel: string; model: string; reconnect: boolean; timer: number } | null = null;
  const memoryDeleteTargets = new Map<
    number,
    { sessionId: string; localMessageId?: string; childHistoryKey?: string }
  >();
  // Match deletion acknowledgements by both session and worker, never by active selection.
  const pendingGroupDeletes = new Map<string, number>();
  const childTimers = new Map<string, number>();
  /**
   * 在途的改名请求。失败时要回滚成改名前，所以得记下「原来叫什么、原来是不是手动命名的」；
   * `nextTitle` 供成功提示用。不需要 timeout：本地已经先生效了。
   */
  let sessionRenameCandidate: {
    sessionId: string;
    nextTitle: string;
    previous: { title: string; titleEdited: boolean };
  } | null = null;

  function childKey(sessionId: string, worker: string) {
    return JSON.stringify([sessionId, worker]);
  }

  function activeSessionId(): string {
    return sessions.getState().activeSessionId;
  }

  function patch(next: Partial<ChatControllerState>) {
    store.setState(next);
  }

  function afterHistoryChanged() {
    options.onHistoryChanged?.();
  }

  // ---------------------------------------------------------------------------
  // 记忆历史（memory read / delete）
  // ---------------------------------------------------------------------------

  function needsEarlierPage(page: MemoryRecord[], cursor: number): boolean {
    const oldest = page[0]?.create_id;
    return typeof oldest === 'number' && oldest > 0 && (!cursor || oldest < cursor)
      && !page.some((record) => (record.role === 'user' || record.role === 'assistant')
        && Boolean(record.content?.trim()));
  }

  function sendHistoryPage(batch: HistoryBatch): boolean {
    const requestId = makeId();
    const length = batch.cursor ? MEMORY_PAGE_SIZE : MEMORY_LATEST_PAGE_SIZE;
    if (!agent.canSend() || !agent.readMemory(length, batch.cursor, {
      sessionId: batch.sessionId, window_type: 0, worker_name: 'AgentBee', requestId,
    })) {
      failHistoryRead(t().memoryReadFailed);
      return false;
    }
    batch.requestId = requestId;
    startMemoryResponseTimer();
    return true;
  }

  function rememberInterruptedRead() {
    if (historyBatch?.requestId && !echoesReadId) {
      interruptedReads.set(historyBatch.sessionId, historyBatch.requestId);
    }
  }

  function failHistoryRead(message: string) {
    clearMemoryResponseTimer();
    failedReadMode = historyBatch?.mode ?? null;
    historyBatch = null;
    pendingMemoryReadMode = null;
    patch({ memoryReadMode: null, memoryLoading: false, memoryError: message });
  }

  function resumeHistoryRead(sessionId: string) {
    interruptedReads.delete(sessionId);
    const batch = historyBatch;
    if (batch?.sessionId === sessionId && !batch.requestId && activeSessionId() === sessionId) {
      sendHistoryPage(batch);
    }
  }

  function requestMemoryRead(mode: MemoryReadMode): boolean {
    if (!agent.canSend()) return false;
    // 没有当前会话就没有「属于它的历史」：这时发出去后端会按空 session_id 返回**全局**记录，
    // 正好是「删光会话后旧历史又冒出来」的成因。直接不发。
    const sessionId = activeSessionId();
    if (!sessionId) return false;
    if (historySessionId !== sessionId) resetMemoryHistory();
    if (mode === 'older' && !st().memoryHasMore) return false;

    if (st().memoryReadMode !== null) {
      if (st().memoryReadMode === mode) return false;
      if (mode === 'latest') pendingMemoryReadMode = 'latest';
      if (mode === 'older' && pendingMemoryReadMode !== 'latest') {
        pendingMemoryReadMode = 'older';
      }
      return false;
    }

    const createId = mode === 'older' ? (st().memoryRecords[0]?.create_id || 0) : 0;
    if (mode === 'older' && createId <= 0) {
      pendingMemoryReadMode = 'older';
      requestMemoryRead('latest');
      return false;
    }
    const batch: HistoryBatch = { sessionId, mode, cursor: createId, pages: [], requestId: null };
    historyBatch = batch;
    failedReadMode = null;
    patch({
      memoryReadMode: mode,
      memoryLoading: mode === 'older' || (mode === 'latest' && !st().memoryRecords.length),
      memoryError: '',
    });
    const interruptedId = interruptedReads.get(sessionId);
    if (!interruptedId) return sendHistoryPage(batch);

    // 旧 PHP 同步、顺序处理 memory 操作。先等旧回包，若它已丢失，则用后发的
    // listSessions 响应确认前一次 read 已处理完。没完成这个往返就不再发送同会话 read。
    if (!agent.listSessions()) {
      failHistoryRead(t().memoryReadFailed);
      return false;
    }
    sessionLists.push({ sessionId, interruptedId });
    startMemoryResponseTimer();
    return true;
  }

  function requestMemoryHistory(): boolean {
    if (st().memoryReadMode !== null) return false;
    return requestMemoryRead('older');
  }

  function retryMemoryHistory() {
    return requestMemoryRead(failedReadMode ?? (st().memoryRecords.length ? 'older' : 'latest'));
  }

  function runPendingMemoryRead() {
    if (st().memoryReadMode !== null) return;
    const mode = pendingMemoryReadMode;
    pendingMemoryReadMode = null;
    if (mode) requestMemoryRead(mode);
  }

  function startMemoryResponseTimer() {
    clearMemoryResponseTimer();
    memoryResponseTimer = window.setTimeout(() => {
      memoryResponseTimer = null;
      rememberInterruptedRead();
      failHistoryRead(t().memoryReadTimeout);
    }, MEMORY_RESPONSE_TIMEOUT_MS);
  }

  function clearMemoryResponseTimer() {
    if (memoryResponseTimer === null) return;
    window.clearTimeout(memoryResponseTimer);
    memoryResponseTimer = null;
  }

  function resetMemoryHistory() {
    rememberInterruptedRead();
    clearMemoryResponseTimer();
    historyBatch = null;
    historySessionId = activeSessionId();
    failedReadMode = null;
    pendingMemoryReadMode = null;
    patch({
      memoryRecords: [],
      memoryHasMore: true,
      memoryLoading: false,
      memoryError: '',
      memoryReadMode: null,
      historyLoadedSessionId: '',
    });
  }

  function commitHistoryBatch(batch: HistoryBatch, more: boolean) {
    const previous = st().memoryRecords;
    const older = batch.mode === 'older';
    const pages = batch.pages.reverse().flat();
    const next = sortUniqueMemoryRecords(older ? [...pages, ...previous] : pages);
    historyBatch = null;
    if (older) options.onBeforeOlderPage?.();
    patch({
      memoryRecords: memoryRecordListsEqual(previous, next) ? previous : next,
      memoryHasMore: more && (!older || next.length > previous.length),
      memoryReadMode: null, memoryLoading: false, memoryError: '',
      historyLoadedSessionId: batch.sessionId,
    });
    runPendingMemoryRead();
    afterHistoryChanged();
  }

  function localMainMessages(): ChatMessage[] {
    return (sessions.getActiveSession()?.messages || []).filter((message) => message.isSubTalk !== 1);
  }

  function deleteMemoryMessage(createId: number) {
    if (!agent.canSend() || st().memoryReadMode !== null) return;
    const sessionId = activeSessionId();
    let localMessageId: string | undefined;
    mergeLocalAndMemoryMessages(localMainMessages(), st().memoryRecords, (record, local) => {
      if (record.create_id === createId) localMessageId = local.id;
    });
    memoryDeleteTargets.set(createId, { sessionId, localMessageId });
    if (!agent.deleteMemory(createId)) {
      memoryDeleteTargets.delete(createId);
      return;
    }
    patch({ memoryError: '' });
  }

  function deleteChildMemoryMessage(createId: number) {
    const sessionId = activeSessionId();
    const worker = st().selectedSubAgentName;
    if (!agent.canSend() || !worker) return;
    const key = childKey(sessionId, worker);
    const state = st().childHistories[key];
    if (!state || state.loading) return;
    memoryDeleteTargets.set(createId, { sessionId, childHistoryKey: key });
    if (!agent.deleteMemory(createId)) {
      memoryDeleteTargets.delete(createId);
      return;
    }
    updateChildHistory(key, { error: '' });
  }

  /**
   * memory 通道的唯一入口（对应原 App.vue 的 `handleMemoryMessage`）。
   *
   * 后端把会话 CRUD 和专家分组也塞在 `type: 'memory'` 下，所以这里要先分流：
   * deleteChatGroup / listChatGroups / 会话三件套 → 各自的处理；
   * 剩下的才是真正的历史 `read` / `delete`。
   *
   * 两条容易改坏的规则：
   * - `read` 的响应必须核对 `window_type` / `worker_name` / `session_id` 三者，
   *   并在会话已经切走时**直接丢弃**（否则上一个会话的历史会画进新会话）；
   * - `delete` 成功后的本地清理要按 `create_id` 精确删，不能把整轮 assistant 输出删掉。
   */
  function handleMemoryMessage(act: string, msg: ServerMessage) {
    if (act === 'deleteChatGroup') {
      handleDeleteChatGroup(msg);
      return;
    }
    if (act === 'listChatGroups') {
      const sessionId = msg.sessionId || msg.session_id;
      const error = normalizeServerError(msg);
      if (error) {
        pushToast(error, 'error');
        return;
      }
      if (sessionId && Array.isArray(msg.data)) {
        const names = [...new Set(msg.data.filter(
          (name): name is string => typeof name === 'string' && Boolean(name.trim()),
        ))];
        patch({ subAgentGroups: { ...st().subAgentGroups, [sessionId]: names } });
      }
      return;
    }
    // 会话 CRUD 目前是 memory 类型下的 act，转发给会话处理。
    if (act === 'listSessions' || act === 'deleteSession' || act === 'renameSession') {
      handleSessionMessage(act, msg);
      return;
    }

    // 兜底：后端 `process_memory` 的 default 分支把 content 换成 `{status, error}`，
    // **响应里没有 act**。所以「发出一个后端不认识的 act」会表现为一条无 act 的 memory 错误。
    // 此刻若正好有在途的改名请求，就按改名失败处理——否则标题会一直停在用户改的名字上。
    if (!act && sessionRenameCandidate && normalizeServerError(msg)) {
      handleSessionMessage('renameSession', msg);
      return;
    }

    const errorMessage = normalizeServerError(msg);

    if (act === 'read') {
      if (msg.window_type === 1) {
        handleChildHistory(msg);
        return;
      }
      const sessionId = msg.session_id || msg.sessionId;
      if (!sessionId || msg.window_type !== 0 || msg.worker_name !== 'AgentBee') return;
      const interruptedId = interruptedReads.get(sessionId);
      if (interruptedId && (!msg.requestId || msg.requestId === interruptedId)) {
        if (msg.requestId === interruptedId) echoesReadId = true;
        resumeHistoryRead(sessionId);
        return;
      }
      const batch = historyBatch;
      if (!batch?.requestId || sessionId !== batch.sessionId || sessionId !== activeSessionId()) return;
      if (msg.requestId !== undefined || echoesReadId) {
        if (msg.requestId !== batch.requestId) return;
        echoesReadId = true;
      }
      clearMemoryResponseTimer();
      if (errorMessage || !Array.isArray(msg.data)) {
        failHistoryRead(errorMessage || t().memoryReadFailed);
        return;
      }
      const records = parseMemoryRecords(msg.data);
      if (records.length !== msg.data.length) {
        failHistoryRead(t().memoryReadFailed);
        return;
      }
      const chunk = sortUniqueMemoryRecords(records);
      const total = toNonNegativeInteger(msg.total);
      const advanced = chunk.length > 0 && (!batch.cursor || chunk[0].create_id < batch.cursor);
      const more = advanced && (total !== null ? chunk.length < total
        : chunk.length >= (batch.cursor ? MEMORY_PAGE_SIZE : MEMORY_LATEST_PAGE_SIZE));
      batch.pages.push(chunk);
      if (needsEarlierPage(chunk, batch.cursor) && (total === null || more)) {
        batch.cursor = chunk[0].create_id;
        sendHistoryPage(batch);
        return;
      }
      commitHistoryBatch(batch, more);
      return;
    }

    if (act === 'delete') {
      const createId = toNonNegativeInteger(msg.deleted_id);
      if (createId === null || createId <= 0) return;
      const target = memoryDeleteTargets.get(createId);

      // 专家（子窗口）历史：只删这个 worker 下的那条记录。
      if (target?.childHistoryKey) {
        const key = target.childHistoryKey;
        const state = st().childHistories[key];
        if (errorMessage || msg.status !== 'success') {
          if (state) updateChildHistory(key, { error: errorMessage || t().deleteAction });
          memoryDeleteTargets.delete(createId);
          return;
        }
        const record = state?.records.find(item => item.create_id === createId);
        const worker = (JSON.parse(key) as [string, string])[1];
        sessions.removeMessages(target.sessionId, (message) => (
          message.isSubTalk === 1 &&
          message.WindowName === worker &&
          message.memoryCreateId === createId
        ));
        // 同一轮里这条记录贡献的那部分输出要扣掉，但不整轮删。
        if (record?.messageId) {
          sessions.updateMessages(target.sessionId, (message) => (
            message.isSubTalk === 1 &&
            message.WindowName === worker &&
            message.messageId === record.messageId
          ) ? remainingLiveOutput(message, [record], true) : message);
        }
        if (state) {
          updateChildHistory(key, {
            records: state.records.filter(item => item.create_id !== createId),
            error: '',
          });
        }
        memoryDeleteTargets.delete(createId);
        return;
      }

      if (errorMessage || msg.status !== 'success') {
        patch({ memoryError: errorMessage });
        memoryDeleteTargets.delete(createId);
        return;
      }
      // Success remains valid after timeout or a session switch.
      const session = target
        ? sessions.getSessionById(target.sessionId)
        : sessions.getActiveSession();
      let localMessageId = target?.localMessageId;
      if (!target && session) {
        mergeLocalAndMemoryMessages(localMainMessages(), st().memoryRecords, (record, local) => {
          if (record.create_id === createId) localMessageId = local.id;
        });
      }
      if (session) {
        const deletedRecord = st().memoryRecords.find(record => record.create_id === createId);
        if (deletedRecord?.messageId) {
          // Remove only this record's contribution, never the entire live turn.
          sessions.updateMessages(session.id, (message) => (
            matchesHistoryIdentity(message, deletedRecord)
              ? remainingLiveOutput(message, [deletedRecord], true)
              : message
          ));
        }
        sessions.removeMessages(session.id, (message) => (
          message.memoryCreateId === createId ||
          (localMessageId !== undefined && message.id === localMessageId)
        ));
      }
      if (!target || target.sessionId === activeSessionId()) {
        options.onBeforeOlderPage?.();
        patch({
          memoryRecords: st().memoryRecords.filter((record) => record.create_id !== createId),
          memoryError: '',
        });
      }
      memoryDeleteTargets.delete(createId);
    }
  }

  function updateChildHistory(key: string, next: Partial<ChildHistory>) {
    patch({ childHistories: { ...st().childHistories, [key]: { ...st().childHistories[key], ...next } } });
  }

  function requestChildHistory(older = false) {
    const sessionId = sessions.getActiveSession()?.id;
    const worker = st().selectedSubAgentName;
    if (!sessionId || !worker || !agent.canSend()) return;
    const key = childKey(sessionId, worker);
    if (!st().childHistories[key]) {
      patch({
        childHistories: {
          ...st().childHistories,
          [key]: { records: [], loading: false, error: '', hasMore: true, mode: 'latest' },
        },
      });
    }
    const state = st().childHistories[key];
    if (state.loading || (older && !state.hasMore)) return;
    const createId = older ? state.records[0]?.create_id || 0 : 0;
    const mode = createId ? 'older' : 'latest';
    if (!agent.readMemory(mode === 'older' ? MEMORY_PAGE_SIZE : MEMORY_LATEST_PAGE_SIZE, createId, {
      sessionId, window_type: 1, worker_name: worker,
    })) return;
    updateChildHistory(key, { mode, loading: true, error: '' });
    childTimers.set(key, window.setTimeout(() => {
      updateChildHistory(key, { loading: false, error: t().memoryReadTimeout || 'History request timed out.' });
      childTimers.delete(key);
    }, MEMORY_RESPONSE_TIMEOUT_MS));
  }

  function handleChildHistory(msg: ServerMessage) {
    const sessionId = msg.session_id || msg.sessionId;
    if (!sessionId || !msg.worker_name) return;
    const key = childKey(sessionId, msg.worker_name);
    const state = st().childHistories[key];
    if (!state?.loading) return;
    window.clearTimeout(childTimers.get(key));
    childTimers.delete(key);
    const error = normalizeServerError(msg) || '';
    if (error) {
      updateChildHistory(key, { loading: false, error });
      return;
    }
    const page = sortUniqueMemoryRecords(parseMemoryRecords(msg.data));
    const previousCount = state.records.length;
    const records = state.mode === 'older'
      ? sortUniqueMemoryRecords([...page, ...state.records]) : page;
    const total = toNonNegativeInteger(msg.total);
    let hasMore = total !== null ? records.length < total
      : page.length >= (state.mode === 'older' ? MEMORY_PAGE_SIZE : MEMORY_LATEST_PAGE_SIZE);
    if (state.mode === 'older' && records.length === previousCount) hasMore = false;
    updateChildHistory(key, { loading: false, records, hasMore });
  }

  // ---------------------------------------------------------------------------
  // 会话（listSessions / deleteSession / renameSession）
  // ---------------------------------------------------------------------------

  function requestSessionRead(): boolean {
    if (!agent.canSend()) return false;
    if (!agent.listSessions()) return false;
    sessionLists.push(null);
    patch({ sessionLoading: true, sessionError: '' });
    // 会话列表超时也要把历史拉起来，否则聊天区会一直空着。
    startSessionResponseTimer(syncActiveHistoryIfNeeded);
    return true;
  }

  function startSessionResponseTimer(onTimeout?: () => void) {
    clearSessionResponseTimer();
    sessionResponseTimer = window.setTimeout(() => {
      sessionResponseTimer = null;
      if (!st().sessionLoading) return;
      patch({ sessionLoading: false, sessionError: t().sessionReadTimeout });
      onTimeout?.();
    }, SESSION_RESPONSE_TIMEOUT_MS);
  }

  function clearSessionResponseTimer() {
    if (sessionResponseTimer === null) return;
    window.clearTimeout(sessionResponseTimer);
    sessionResponseTimer = null;
  }

  /**
   * 删除的超时兜底：超时就当成「失败」弹提示，并把确认框收掉。
   * 没有它的话，后端不回执（掉线、服务端异常）时用户只会看到确认框一直挂着。
   */
  function startSessionDeleteTimer() {
    clearSessionDeleteTimer();
    sessionDeleteTimer = window.setTimeout(() => {
      sessionDeleteTimer = null;
      if (!st().sessionDeleting) return;
      patch({ sessionDeleting: false, sessionDeleteCandidateId: null });
      pushToast(t().sessionDeleteTimeout, 'error');
    }, SESSION_RESPONSE_TIMEOUT_MS);
  }

  function clearSessionDeleteTimer() {
    if (sessionDeleteTimer === null) return;
    window.clearTimeout(sessionDeleteTimer);
    sessionDeleteTimer = null;
  }

  function handleSessionMessage(act: string, msg: ServerMessage) {
    const errorMessage = normalizeServerError(msg);

    if (act === 'listSessions') {
      const waiting = sessionLists.shift();
      if (waiting) {
        if (interruptedReads.get(waiting.sessionId) === waiting.interruptedId) {
          resumeHistoryRead(waiting.sessionId);
        }
        return;
      }
      clearSessionResponseTimer();
      patch({ sessionLoading: false });
      if (errorMessage) {
        patch({ sessionError: errorMessage });
        // 会话列表拿不到，至少把当前会话的历史拉起来，别让聊天区空着。
        syncActiveHistoryIfNeeded();
        return;
      }
      // 后端把 content 展开到了顶层，所以 sessions 可能在 msg.data 也可能直接在 msg 上。
      sessions.applyRemoteSessions(
        parseRemoteSessions(msg.data ?? (msg as { sessions?: unknown }).sessions),
        agent.getState().streamingSessionIds,
      );
      patch({ sessionError: '' });
      // `applyRemoteSessions` 可能把本地落到后端最近的一条；这时必须补拉那个会话的历史。
      syncActiveHistoryIfNeeded();
      return;
    }

    if (act === 'deleteSession') {
      clearSessionDeleteTimer();
      patch({ sessionDeleting: false });
      if (errorMessage) {
        // 后端没能删掉：本地**保留**这条会话，否则下次 listSessions 会把它又带回来。
        patch({ sessionDeleteCandidateId: null, sessionError: '' });
        pushToast(`${t().sessionDeleteFailed}：${errorMessage}`, 'error');
        return;
      }
      // 后端确认删掉了，本地跟着移除。
      const deletedId = st().sessionDeleteCandidateId;
      if (deletedId) {
        const deletedName = sessions.getSessionById(deletedId)?.title || '';
        const wasActive = deletedId === activeSessionId();
        sessions.removeSession(deletedId);
        patch({ sessionDeleteCandidateId: null, sessionError: '' });
        // 删掉的正是当前会话时落点已经换人，历史也得跟着换。
        if (wasActive) syncActiveHistoryIfNeeded();
        pushToast(
          deletedName ? `${t().sessionDeleted}：${deletedName}` : t().sessionDeleted,
          'success',
        );
      }
      return;
    }

    if (act === 'renameSession') {
      const pending = sessionRenameCandidate;
      sessionRenameCandidate = null;
      // 没有在途的改名（比如后端主动推的一条）：没什么可对齐的。
      if (!pending) return;
      if (errorMessage) {
        // 后端没改成功：把标题退回原名，别让本地和服务端不一致。
        sessions.restoreSessionTitle(
          pending.sessionId,
          pending.previous.title,
          pending.previous.titleEdited,
        );
        patch({ sessionError: '' });
        pushToast(
          `${t().sessionRenameFailed}：${errorMessage}，${t().sessionRenameRolledBack}`,
          'error',
        );
        return;
      }
      // 成功后用后端返回的名字对齐（后端可能自己做过规范化 / 截断）。
      const payload = (msg.data ?? msg) as { session_name?: unknown };
      const serverName = String(payload.session_name ?? '').trim();
      const finalName = (serverName && sessions.renameSession(pending.sessionId, serverName))
        || pending.nextTitle;
      patch({ sessionError: '' });
      pushToast(`${t().sessionRenamed}：${finalName}`, 'success');
    }
  }

  function createSession() {
    sessions.createSession();
    patch({ previewFile: null, selectedSubAgentName: null, sessionError: '' });
    // 新会话在服务端还没有任何记录，重拉后历史会是空的，不会带上别的会话的记录。
    syncActiveHistoryIfNeeded();
  }

  function selectSession(sessionId: string): boolean {
    if (sessionId === activeSessionId()) return false;
    // 流式输出期间也允许切换：每一轮都记了归属会话，后端推来的内容会落回原会话。
    if (!sessions.switchSession(sessionId)) return false;
    patch({ previewFile: null, selectedSubAgentName: null, sessionError: '' });
    // 历史是按会话过滤的，切过去就得重新拉这个会话自己的记录。
    syncActiveHistoryIfNeeded();
    return true;
  }

  /**
   * 会话重命名。策略是「本地先生效，再同步给后端」：
   * - 请求形如 `{ type:'memory', sessionId, content:{ act:'renameSession', session_name } }`；
   * - 本地立刻改好，界面上不会有等待感；离线时只改本地，不发注定失败的请求；
   * - 结果用轻提示播报；后端返回 error 还会把标题回滚成改名前。
   */
  function renameSession(sessionId: string, title: string) {
    const target = sessions.getSessionById(sessionId);
    if (!target) return;
    // 回滚要连 `titleEdited` 一起还原，所以先把「改名前长什么样」记下来。
    const previous = { title: target.title, titleEdited: Boolean(target.titleEdited) };

    const renamed = sessions.renameSession(sessionId, title);
    if (!renamed) return;
    patch({ sessionError: '' });

    // 没连上就只改本地：明确说明这次不会同步到服务端。
    if (!agent.canSend()) {
      pushToast(t().sessionRenameLocal, 'info');
      return;
    }
    if (!agent.renameSession(sessionId, renamed)) return;
    // 成功 / 失败都等后端回执再弹（服务端认不认要以回执为准）。
    sessionRenameCandidate = { sessionId, nextTitle: renamed, previous };
  }

  function requestSessionDelete(sessionId: string) {
    if (!agent.canSend()) {
      // 没连上就只删本地，不给后端发请求。
      const deletedName = sessions.getSessionById(sessionId)?.title || '';
      const wasActive = sessionId === activeSessionId();
      const removed = sessions.removeSession(sessionId);
      // 删的是当前会话：清掉它残留的历史，别让它继续挂在聊天区。
      if (wasActive) syncActiveHistoryIfNeeded();
      if (removed) {
        pushToast(
          deletedName ? `${t().sessionDeleteLocal}：${deletedName}` : t().sessionDeleteLocal,
          'info',
        );
      }
      return;
    }
    patch({ sessionDeleteCandidateId: sessionId });
  }

  function cancelSessionDelete() {
    patch({ sessionDeleteCandidateId: null });
  }

  function confirmSessionDelete() {
    const sessionId = st().sessionDeleteCandidateId;
    if (!sessionId) return;
    const deletedName = sessions.getSessionById(sessionId)?.title || '';
    patch({ sessionDeleting: true, sessionError: '' });

    if (agent.deleteSession(sessionId)) {
      // 等后端回执：成功 / 失败都会弹提示；一直没回执则由超时兜底报失败。
      startSessionDeleteTimer();
      return;
    }
    // 发送失败（多半是掉线）就只清本地。
    patch({ sessionDeleting: false });
    const removed = sessions.removeSession(sessionId);
    patch({ sessionDeleteCandidateId: null });
    if (removed) {
      pushToast(
        deletedName ? `${t().sessionDeleteLocal}：${deletedName}` : t().sessionDeleteLocal,
        'info',
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 专家（SubAgent）
  // ---------------------------------------------------------------------------

  function selectSubAgent(agentName: string) {
    patch({ previewFile: null, selectedSubAgentName: agentName });
    requestChildHistory();
  }

  function closeSubAgentPanel() {
    patch({ selectedSubAgentName: null });
  }

  function deleteSubAgent(agentName: string) {
    const sessionId = sessions.getActiveSession()?.id;
    if (!sessionId || !agentName) return;
    const key = childKey(sessionId, agentName);
    if (pendingGroupDeletes.has(key)) return;
    const timer = window.setTimeout(() => {
      pendingGroupDeletes.delete(key);
      pushToast(t().subAgentDeleteFailed, 'error');
    }, SUB_AGENT_DELETE_TIMEOUT_MS);
    pendingGroupDeletes.set(key, timer);
    if (!agent.deleteChatGroup(sessionId, agentName)) {
      window.clearTimeout(timer);
      pendingGroupDeletes.delete(key);
      pushToast(t().subAgentDeleteFailed, 'error');
    }
  }

  function handleDeleteChatGroup(msg: ServerMessage) {
    const content = msg.content;
    const nested = content && typeof content === 'object'
      ? content as Record<string, unknown> : {};
    const sessionId = msg.session_id || msg.sessionId
      || (typeof nested.session_id === 'string' ? nested.session_id : '');
    const workerName = msg.worker_name
      || (typeof nested.worker_name === 'string' ? nested.worker_name : '');
    if (!sessionId || !workerName) return;
    const key = childKey(sessionId, workerName);
    const timer = pendingGroupDeletes.get(key);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    pendingGroupDeletes.delete(key);
    const data = msg.data ?? nested.data;
    const error = normalizeServerError(msg);
    if (error || data !== true) {
      pushToast(error || t().subAgentDeleteFailed, 'error');
      return;
    }
    // 删掉这个专家在本地留下的全部消息（复制数组，其它消息保持原引用）。
    sessions.removeMessages(sessionId, (message) => message.WindowName === workerName);
    const groups = st().subAgentGroups;
    patch({ subAgentGroups: { ...groups, [sessionId]: (groups[sessionId] || []).filter(name => name !== workerName) } });
    window.clearTimeout(childTimers.get(key));
    childTimers.delete(key);
    const nextHistories = { ...st().childHistories };
    delete nextHistories[key];
    patch({ childHistories: nextHistories });
    if (activeSessionId() === sessionId && st().selectedSubAgentName === workerName) {
      patch({ selectedSubAgentName: null });
    }
    sessions.scheduleCreateSession();
  }

  // ---------------------------------------------------------------------------
  // 产物预览
  // ---------------------------------------------------------------------------

  function openFilePreview(file: ChatFile) {
    patch({ selectedSubAgentName: null, previewFile: file });
  }

  function closeFilePreview() {
    patch({ previewFile: null });
  }

  // ---------------------------------------------------------------------------
  // 设置（setting / system）
  // ---------------------------------------------------------------------------

  function applyAgentConfig(nextConfig: Record<string, unknown>, opts: { syncJson?: boolean } = {}) {
    const syncJson = opts.syncJson ?? true;
    const normalized = normalizeAgentConfig(cloneConfig(nextConfig));
    patch({ agentConfig: normalized });
    if (syncJson) patch({ configJson: stringifyConfig(normalized) });
  }

  function updateBasicSetting(field: keyof BasicSettings, value: boolean | string) {
    const nextConfig = cloneConfig(st().agentConfig);
    if (field === 'apiUrl') setNestedValue(nextConfig, ['agent_llm', 'api_url'], String(value));
    if (field === 'apiKey') setNestedValue(nextConfig, ['agent_llm', 'api_key'], String(value));
    if (field === 'inSandbox') setNestedValue(nextConfig, ['sandbox_mode'], Boolean(value));
    if (field === 'modelName') setNestedValue(nextConfig, ['agent_llm', 'model_id'], String(value));
    if (field === 'workspacePath') setNestedValue(nextConfig, ['workspace_path'], String(value));
    if (field === 'workspaceUrl') setNestedValue(nextConfig, ['workspace_url'], String(value));
    applyAgentConfig(nextConfig, { syncJson: true });
    patch({ configJsonError: '' });
  }

  function updateConfigJson(value: string) {
    patch({ configJson: value });
    try {
      const parsed = JSON.parse(value);
      if (!isRecord(parsed)) {
        patch({ configJsonError: t().configJsonObjectError });
        return;
      }
      patch({ configJsonError: '' });
      applyAgentConfig(parsed, { syncJson: false });
    } catch (error) {
      patch({ configJsonError: error instanceof Error ? error.message : t().configJsonParseError });
    }
  }

  function requestServerConfig() {
    sendSettingRequest('getConfig');
  }

  function requestDefaultServerConfig() {
    sendSettingRequest('getDefaultConfig');
  }

  /** 进设置页时按需拉一次服务端配置（不重复拉）。 */
  function requestServerConfigIfNeeded() {
    if (settingsConfigRequested || !agent.canSend()) return;
    settingsConfigRequested = true;
    requestServerConfig();
  }

  function saveServerConfig() {
    const parsed = parseConfigJson(st().configJson);
    if (!parsed) return;
    saveAgentConfig(parsed);
  }

  function saveAgentConfig(
    config: Record<string, unknown>,
    { reconnect = false }: { reconnect?: boolean } = {},
  ) {
    if (pendingConfigSave || agent.getState().reconnectPending) return;
    const normalized = normalizeAgentConfig(config);
    if (!sendSettingRequest('saveConfig', normalized)) return;
    pendingConfigSave = {
      model: getBasicSettings(normalized).modelName,
      previousModel: getBasicSettings(st().agentConfig).modelName,
      reconnect,
      timer: window.setTimeout(() => failConfigSave(t().configSaveTimeout), CONFIG_SAVE_TIMEOUT_MS),
    };
    applyAgentConfig(normalized, { syncJson: true });
    patch({ configSaving: true });
  }

  function clearPendingConfigSave() {
    const save = pendingConfigSave;
    if (!save) return null;
    pendingConfigSave = null;
    window.clearTimeout(save.timer);
    patch({ configSaving: false });
    return save;
  }

  function failConfigSave(message: string) {
    const save = clearPendingConfigSave();
    if (!save) return;
    setSettingStatus(message, 'error');
    if (!save.reconnect) return;
    if (getBasicSettings(st().agentConfig).modelName === save.model) {
      const config = cloneConfig(st().agentConfig);
      setNestedValue(config, ['agent_llm', 'model_id'], save.previousModel);
      applyAgentConfig(config, { syncJson: !st().configJsonError });
    }
    pushToast(message, 'error');
  }

  function selectComposerModel(modelName: string) {
    if (!modelName || modelName === getBasicSettings(st().agentConfig).modelName) return;
    const nextConfig = cloneConfig(st().agentConfig);
    setNestedValue(nextConfig, ['agent_llm', 'model_id'], modelName);
    saveAgentConfig(nextConfig, { reconnect: true });
  }

  function requestModels(silent = false) {
    if (silent && !agent.canSend()) return;
    const sent = agent.sendSystemAct('getModels');
    if (!sent) return;
    if (!silent) setSettingStatus(`${t().systemRequestSent}: getModels`, 'warning');
  }

  function sendSettingRequest(act: ClientSettingAct, content?: unknown) {
    const sent = agent.sendSettingAct(act, content);
    if (!sent) return false;
    setSettingStatus(`${t().settingRequestSent}: ${act}`, 'warning');
    return true;
  }

  function setSettingStatus(message: string, tone: SettingStatusTone = 'success') {
    patch({ settingStatus: message, settingStatusTone: tone });
  }

  function clearSettingStatus() {
    patch({ settingStatus: '', settingStatusTone: 'success' });
  }

  function parseConfigJson(value: string): Record<string, unknown> | null {
    try {
      const parsed = JSON.parse(value);
      if (!isRecord(parsed)) {
        patch({ configJsonError: t().configJsonObjectError });
        return null;
      }
      patch({ configJsonError: '' });
      return parsed;
    } catch (error) {
      patch({ configJsonError: error instanceof Error ? error.message : t().configJsonParseError });
      return null;
    }
  }

  function handleSettingMessage(act: string, content: unknown, msg: ServerMessage) {
    const errorMessage = normalizeServerError(msg);
    if (act === 'saveConfig') {
      if (errorMessage) {
        failConfigSave(errorMessage);
        return;
      }
      const save = clearPendingConfigSave();
      if (!save) return;
      setSettingStatus(t().serverConfigSaved);
      if (save.reconnect) agent.reconnect();
      else requestModels(true);
      return;
    }
    if (errorMessage) {
      setSettingStatus(errorMessage, 'error');
      return;
    }

    if (act === 'getConfig' && pendingConfigSave) return;
    const config = parseSettingConfig(content);
    if (config && (act === 'getConfig' || act === 'getDefaultConfig' || !act)) {
      patch({ configJsonError: '' });
      applyAgentConfig(config, { syncJson: true });
      setSettingStatus(act === 'getDefaultConfig'
        ? t().defaultConfigLoaded
        : t().serverConfigLoaded);
      return;
    }

    setSettingStatus(msg.message || t().settingResponseReceived);
  }

  function handleSystemMessage(act: string, content: unknown, msg: ServerMessage) {
    const errorMessage = normalizeServerError(msg);
    if (errorMessage) {
      setSettingStatus(errorMessage, 'error');
      return;
    }

    if (act === 'getModels') {
      const models = parseModels(content);
      if (models.length) {
        patch({ availableModels: models });
        setSettingStatus(`${t().modelsLoaded}: ${models.length}`);
        return;
      }
    }

    if (act === 'getVersion' || !act) {
      const version = parseServerVersion(content) || parseServerVersion(msg);
      if (version) {
        patch({ serverVersion: version });
        return;
      }
    }

    setSettingStatus(msg.message || t().systemResponseReceived);
  }

  function requestServerVersion(): boolean {
    return agent.sendSystemAct('getVersion');
  }

  // ---------------------------------------------------------------------------
  // 连接状态变化（App.vue 里那两个 watch 的业务部分）
  // ---------------------------------------------------------------------------

  /** 连上之后：拉配置、模型、会话列表，再按落点拉历史。 */
  function onConnected() {
    agent.sendSettingAct('getConfig');
    requestModels(true);
    patch({ historyLoadedSessionId: '' });
    // 先拉会话列表：`readMemory` 必须带 sessionId，而「当前是哪个会话」要等
    // `applyRemoteSessions` 落定（可能把本地落到后端最近的一条）之后才准确。
    if (!requestSessionRead()) syncActiveHistoryIfNeeded();
  }

  /** 身份或服务地址变更后，旧实例的设置和会话数据均不可跨连接沿用。 */
  function resetServerState() {
    resetMemoryHistory();
    settingsConfigRequested = false;
    memoryDeleteTargets.clear();
    const agentConfig = createDefaultAgentConfig();
    patch({
      subAgentGroups: {}, childHistories: {}, selectedSubAgentName: null, previewFile: null,
      agentConfig, configJson: stringifyConfig(agentConfig), configJsonError: '',
      availableModels: [], serverVersion: null, settingStatus: '', sessionError: '',
    });
  }

  /** 掉线：清掉所有在途请求和疑似的等待态。 */
  function onDisconnected() {
    failConfigSave(t().wsConnectionError);
    historyBatch = null;
    pendingMemoryReadMode = null;
    failedReadMode = null;
    interruptedReads.clear();
    sessionLists.length = 0;
    echoesReadId = false;
    clearMemoryResponseTimer();
    clearSessionResponseTimer();
    clearSessionDeleteTimer();
    patch({
      memoryLoading: false,
      memoryReadMode: null,
      sessionLoading: false,
      sessionDeleting: false,
      sessionDeleteCandidateId: null,
    });
    childTimers.forEach((timer, key) => {
      window.clearTimeout(timer);
      updateChildHistory(key, { loading: false });
    });
    childTimers.clear();
    // 掉线了就不该再等改名的回执：本地已经生效，回执来了也没人认领。
    sessionRenameCandidate = null;
    if (pendingGroupDeletes.size) {
      pendingGroupDeletes.forEach(timer => window.clearTimeout(timer));
      pendingGroupDeletes.clear();
      pushToast(t().subAgentDeleteFailed, 'error');
    }
  }

  /** 会话列表刷新回来后，若当前会话变了就补拉历史（React 侧用 effect 调）。 */
  function syncActiveHistoryIfNeeded() {
    const sessionId = activeSessionId();
    if (historySessionId !== sessionId) resetMemoryHistory();
    if (!sessionId || st().historyLoadedSessionId === sessionId || historyBatch?.sessionId === sessionId) return;
    requestMemoryRead('latest');
  }

  function dispose() {
    historyBatch = null;
    interruptedReads.clear();
    sessionLists.length = 0;
    clearPendingConfigSave();
    clearMemoryResponseTimer();
    clearSessionResponseTimer();
    clearSessionDeleteTimer();
    pendingGroupDeletes.forEach(timer => window.clearTimeout(timer));
    pendingGroupDeletes.clear();
    childTimers.forEach(timer => window.clearTimeout(timer));
    childTimers.clear();
  }

  return {
    store,
    getState: st,
    getLocalMainMessages: localMainMessages,
    // 历史
    requestMemoryRead,
    requestMemoryHistory,
    retryMemoryHistory,
    resetMemoryHistory,
    handleMemoryMessage,
    deleteMemoryMessage,
    deleteChildMemoryMessage,
    // 会话
    requestSessionRead,
    handleSessionMessage,
    createSession,
    selectSession,
    renameSession,
    requestSessionDelete,
    cancelSessionDelete,
    confirmSessionDelete,
    syncActiveHistoryIfNeeded,
    // 专家
    requestChildHistory,
    handleChildHistory,
    selectSubAgent,
    closeSubAgentPanel,
    deleteSubAgent,
    handleDeleteChatGroup,
    // 预览
    openFilePreview,
    closeFilePreview,
    // 设置
    updateBasicSetting,
    updateConfigJson,
    requestServerConfig,
    requestServerConfigIfNeeded,
    requestDefaultServerConfig,
    saveServerConfig,
    selectComposerModel,
    requestModels,
    requestServerVersion,
    setSettingStatus,
    clearSettingStatus,
    handleSettingMessage,
    handleSystemMessage,
    // 生命周期
    onConnected,
    onDisconnected,
    resetServerState,
    dispose,
  };
}

export type ChatController = ReturnType<typeof createChatController>;

// ---------------------------------------------------------------------------
// 配置读写（纯函数，供 React 版设置页直接复用）
// ---------------------------------------------------------------------------

export function getBasicSettings(config: Record<string, unknown>): BasicSettings {
  return {
    apiKey: readString(config, ['agent_llm', 'api_key']),
    apiUrl: readString(config, ['agent_llm', 'api_url']),
    inSandbox: readBoolean(config, ['sandbox_mode'], true),
    modelName: readString(config, ['agent_llm', 'model_id']),
    workspacePath: readString(config, ['workspace_path']),
    workspaceUrl: readString(config, ['workspace_url']),
  };
}

export function stringifyConfig(config: Record<string, unknown>) {
  return JSON.stringify(config, null, 2);
}

export function cloneConfig(config: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(stringifyConfig(config)) as Record<string, unknown>;
}

export function createDefaultAgentConfig(): Record<string, unknown> {
  return {
    agent_server: {
      host: '127.0.0.1',
      port: 8686,
      locale: 'zh_CN.UTF-8',
      ws_token: '',
      ping_interval: 60,
    },
    agent_llm: {
      org_id: '',
      api_url: '',
      api_key: '',
      api_type: 'completions',
      model_id: '',
      model_ctx: 131072,
      timeout: 3600,
      low_speed_time: 300,
      hw_hash: '',
      keep_reasons: false,
      keep_response_id: false,
      params: {
        max_tokens: 12288,
        temperature: 0.6,
        reasoning: 'low',
        min_p: 0.05,
        top_p: 0.95,
        top_k: 20,
        store: true,
        frequency_penalty: 0,
        presence_penalty: 0,
        repetition_penalty: 1,
        enable_thinking: false,
        stop: [
          '<|im_end|>',
          '<|endoftext|>',
        ],
        chat_template_kwargs: {
          enable_thinking: false,
        },
        extra_body: {
          enable_thinking: false,
        },
        thinking: {
          type: 'disabled',
        },
      },
    },
    misc_save_len: 100000,
    misc_keep_days: 365,
    sandbox_mode: false,
    workspace_url: '',
    workspace_path: '',
    reset_interval: 21600,
    memory_limit: '4G',
    agent_debug: 'trace',
  };
}

/** 兼容老配置：把 `agent_tools` / `work_name` / `debug` 这些历史字段折叠到新位置。 */
export function normalizeAgentConfig(config: Record<string, unknown>): Record<string, unknown> {
  const nextConfig = cloneConfig(config);
  const toolsConfig = isRecord(nextConfig.agent_tools) ? nextConfig.agent_tools : null;
  const llmConfig = isRecord(nextConfig.agent_llm) ? nextConfig.agent_llm : null;
  const serverConfig = isRecord(nextConfig.agent_server) ? nextConfig.agent_server : null;

  if (!('workspace_path' in nextConfig) && toolsConfig && typeof toolsConfig.workspace_path === 'string') {
    nextConfig.workspace_path = toolsConfig.workspace_path;
  }
  if (!('workspace_url' in nextConfig)) {
    if (toolsConfig && typeof toolsConfig.workspace_url === 'string') nextConfig.workspace_url = toolsConfig.workspace_url;
    else if (serverConfig && typeof serverConfig.workspace_url === 'string') nextConfig.workspace_url = serverConfig.workspace_url;
  }
  if (!('sandbox_mode' in nextConfig) && toolsConfig && typeof toolsConfig.in_sandbox === 'boolean') {
    nextConfig.sandbox_mode = toolsConfig.in_sandbox;
  }
  if (llmConfig && typeof llmConfig.work_name === 'string') {
    llmConfig.worker_name = llmConfig.work_name;
  }

  delete nextConfig.agent_tools;
  if (llmConfig) delete llmConfig.work_name;
  if ('debug' in nextConfig && !('agent_debug' in nextConfig)) {
    nextConfig.agent_debug = nextConfig.debug;
  }
  delete nextConfig.debug;

  return nextConfig;
}

function parseSettingConfig(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseModels(value: unknown): string[] {
  const models = new Set<string>();
  const seen = new WeakSet<object>();

  function visit(node: unknown, depth = 0) {
    if (depth > 6 || node == null) return;
    if (typeof node === 'string') {
      models.add(node);
      return;
    }
    if (typeof node === 'object') {
      if (seen.has(node as object)) return;
      seen.add(node as object);
    }
    if (typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item) => visit(item, depth + 1));
      return;
    }
    Object.entries(node).forEach(([entryKey, entryValue]) => {
      if (entryKey === 'id' && typeof entryValue === 'string') models.add(entryValue);
      if (Array.isArray(entryValue) || isRecord(entryValue)) visit(entryValue, depth + 1);
    });
  }

  visit(value);
  return Array.from(models);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function readString(source: Record<string, unknown>, path: string[]): string {
  const value = readNestedValue(source, path);
  return typeof value === 'string' ? value : '';
}

function readBoolean(source: Record<string, unknown>, path: string[], fallback: boolean): boolean {
  const value = readNestedValue(source, path);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
}

function readNestedValue(source: Record<string, unknown>, path: string[]): unknown {
  return path.reduce<unknown>((current, key) => (
    isRecord(current) ? current[key] : undefined
  ), source);
}

function parseServerVersion(value: unknown): ServerVersionInfo | null {
  if (!isRecord(value)) return null;
  const backend = typeof value.backend === 'string' ? value.backend.trim() : '';
  const frontend = typeof value.frontend === 'string' ? value.frontend.trim() : '';
  const agent = typeof value.AGENT === 'string'
    ? value.AGENT.trim()
    : typeof value.agent === 'string' ? value.agent.trim() : '';
  const nervsys = typeof value.Nervsys === 'string'
    ? value.Nervsys.trim()
    : typeof value.nervsys === 'string' ? value.nervsys.trim() : '';
  if (!backend && !frontend && !agent && !nervsys) return null;
  return { backend, frontend, agent, nervsys };
}

function setNestedValue(source: Record<string, unknown>, path: string[], value: unknown) {
  let current = source;
  path.slice(0, -1).forEach((key) => {
    if (!isRecord(current[key])) current[key] = {};
    current = current[key] as Record<string, unknown>;
  });
  current[path[path.length - 1]] = value;
}

/** 连接失败的用户可读说明（纯函数：语言取自 core/i18n，不依赖视图层）。 */
export function formatConnectionIssue(
  issue: ConnectionIssue | null,
  locale: 'zh' | 'en' = 'zh',
): string {
  if (!issue) return '';
  const labels = getMessages();
  const titleByKind: Record<ConnectionIssueKind, string> = {
    closed: labels.connectionClosed,
    initialization: labels.connectionInitializationFailed,
    'invalid-url': labels.connectionInvalidUrl,
    'mixed-content': labels.connectionMixedContent,
    network: labels.connectionNetworkError,
    offline: labels.connectionOffline,
    timeout: labels.connectionTimeout,
  };
  const lines = [titleByKind[issue.kind]];
  if (issue.url) lines.push(`${labels.connectionUrlLabel}: ${redactConnectionUrl(issue.url)}`);
  if (issue.code !== undefined) lines.push(`${labels.connectionCloseCode}: ${issue.code}`);
  if (issue.reason) lines.push(`${labels.connectionCloseReason}: ${issue.reason}`);
  if (issue.wasClean !== undefined) {
    lines.push(issue.wasClean ? labels.connectionWasClean : labels.connectionWasNotClean);
  }
  if (issue.detail) lines.push(issue.detail);
  if (issue.kind === 'network' || issue.code === 1006) {
    lines.push(labels.connectionBrowserLimited);
  }
  lines.push(`${labels.connectionTime}: ${new Date(issue.occurredAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US')}`);
  return lines.join('\n');
}

function redactConnectionUrl(value: string): string {
  try {
    const parsed = new URL(value);
    if (parsed.username) parsed.username = '***';
    if (parsed.password) parsed.password = '***';
    if (parsed.search) parsed.search = '?...';
    return parsed.toString();
  } catch {
    return value;
  }
}
