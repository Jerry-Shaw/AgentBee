import { createSessionStore, type SessionStore } from '../core/sessionStore';
import { createWsAgent, type WsAgent } from '../core/wsAgentStore';
import { createChatController, type ChatController } from '../core/chatController';
import { createPluginStore, type PluginStore } from '../core/pluginStore';
import { getMessages } from '../core/i18n';

/**
 * 应用级 store 装配。
 *
 * 只在主线程创建一次（模块级单例）：WebSocket 状态机里有 socket、定时器和
 * `pendingTurns`，被 React 的 StrictMode 双挂载重建一次就会多出一条连接和一倍的重连定时器。
 *
 * 装配顺序有个环：agent 的回调要调 controller，controller 又要 agent。
 * 用 `let controller` + 闭包延迟取值打断它——回调都是在消息到达后才触发的。
 */
export interface AppStores {
  sessions: SessionStore;
  agent: WsAgent;
  controller: ChatController;
  plugins: PluginStore;
}

let stores: AppStores | null = null;

export function getAppStores(): AppStores {
  return stores ??= createAppStores();
}

export function createAppStores(): AppStores {
  const sessions = createSessionStore({
    defaultTitle: () => getMessages().untitledSession,
  });

  let controller: ChatController | null = null;
  let plugins: PluginStore | null = null;

  const agent = createWsAgent({
    activeSession: () => sessions.getActiveSession(),
    addMessage: sessions.addMessage,
    ensureConversationSession: sessions.ensureConversationSession,
    getSessionById: sessions.getSessionById,
    // 所有消息写入都走 sessionStore 的不可变入口（见 SessionMutationSink 的注释）。
    sink: sessions,
    registerSession: sessions.registerSession,
    scheduleCreateSession: sessions.scheduleCreateSession,
    onMemoryMessage: (act, msg) => controller?.handleMemoryMessage(act, msg),
    onSessionMessage: (act, msg) => controller?.handleSessionMessage(act, msg),
    onSettingMessage: (act, content, msg) => controller?.handleSettingMessage(act, content, msg),
    onSystemMessage: (act, content, msg) => controller?.handleSystemMessage(act, content, msg),
    onPluginMessage: (act, content, msg) => plugins?.handlePluginMessage(act, content, msg),
    onLoggedOut: () => {
      sessions.loadSessions();
      controller?.resetServerState();
      plugins?.onDisconnected();
    },
  });

  controller = createChatController({ agent, sessions });
  plugins = createPluginStore({ transport: agent });
  return { sessions, agent, controller, plugins };
}

export function startAppConnection({ agent, controller, sessions, plugins }: AppStores) {
  sessions.loadSessions();
  controller.resetMemoryHistory();
  const stopListeners = agent.start();
  let canSend = agent.getState().canSend;
  let previousIdentity = agent.getConnectionIdentity();
  let lastLogoutRevision = agent.getState().logoutRevision;
  const unsubscribeAgent = agent.store.subscribe((state) => {
    if (state.logoutRevision !== lastLogoutRevision) {
      lastLogoutRevision = state.logoutRevision;
      previousIdentity = null;
    }
    if (state.canSend === canSend) return;
    canSend = state.canSend;
    if (canSend) {
      const identity = agent.getConnectionIdentity();
      if (previousIdentity && previousIdentity !== identity) {
        sessions.loadSessions();
        controller.resetServerState();
      }
      previousIdentity = identity;
      controller.onConnected();
      plugins.onConnected();
    } else {
      controller.onDisconnected();
      plugins.onDisconnected();
    }
  });
  let activeSessionId = sessions.getState().activeSessionId;
  const unsubscribeSessions = sessions.store.subscribe((state) => {
    if (state.activeSessionId === activeSessionId) return;
    activeSessionId = state.activeSessionId;
    controller.syncActiveHistoryIfNeeded();
  });

  agent.startAutoConnect();
  return () => {
    unsubscribeAgent();
    unsubscribeSessions();
    stopListeners();
    agent.dispose();
    sessions.dispose();
    controller.dispose();
    plugins.dispose();
  };
}
