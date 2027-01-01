import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { getAppStores, startAppConnection } from './appStores';
import { installViewportSync } from '../core/viewport';
import { clearToasts } from '../core/toastStore';
import { useMobileLayout } from '../lib/useMobileLayout';
import { useLabels } from '../lib/useLabels';
import { AppShell } from '../components/layout/AppShell';
import { Sidebar } from '../components/layout/Sidebar';
import { Topbar, type AppView } from '../components/layout/Topbar';
import { MobileHeader } from '../components/layout/MobileHeader';
import { SessionDrawer } from '../components/sessions/SessionDrawer';
import { ChatPane } from '../components/chat/ChatPane';
import { Composer } from '../components/chat/Composer';
import { PluginsView } from '../components/plugins/PluginsView';
import { PluginDetailSheet } from '../components/plugins/PluginDetailPanel';
import { SettingsView } from '../components/settings/SettingsView';
import { LoginDialog } from '../components/settings/LoginDialog';
import { ConfirmDialog } from '../components/settings/ConfirmDialog';
import { ToastViewport } from '../components/settings/ToastViewport';
import { FilePreviewSheet } from '../components/workspace/FilePreviewPanel';
import { SubAgentDrawer } from '../components/workspace/SubAgentDrawer';
import { WorkspacePane } from '../components/workspace/WorkspacePane';

const SIDEBAR_COLLAPSED_KEY = 'agentbee.sidebarCollapsed';

/** 侧栏收放只认字符串 'true'：老版本写进去的是字符串，缺省算展开。 */
function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function App() {
  const mobile = useMobileLayout();
  const composerRef = useRef<HTMLElement | null>(null);
  const t = useLabels();
  const { sessions, agent, controller, plugins } = getAppStores();

  const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
  const [view, setView] = useState<AppView>('chat');
  const [settingsTab, setSettingsTab] = useState('appearance');
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginRequired, setLoginRequired] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expertsOpen, setExpertsOpen] = useState(false);

  const sessionDeleting = useStore(controller.store, (state) => state.sessionDeleting);
  // 删除确认框由 controller 的在途请求驱动（唯一来源），App 不再另存一份。
  const deleteCandidateId = useStore(controller.store, (state) => state.sessionDeleteCandidateId);
  // 流式消息会替换 sessions 数组；根组件只关心待删除会话的标题。
  const deleteTitle = useStore(sessions.store, (state) => (
    deleteCandidateId ? state.sessions.find((session) => session.id === deleteCandidateId)?.title : ''
  ));
  const previewFile = useStore(controller.store, (state) => state.previewFile);
  const selectedPluginId = useStore(plugins.store, (state) => state.selectedPluginId);

  useEffect(() => {
    const stopConnection = startAppConnection({ agent, controller, sessions, plugins });
    const stopViewport = installViewportSync();
    let initial = true;
    let lastLogoutRevision = agent.getState().logoutRevision;
    const updateLogin = () => {
      const state = agent.getState();
      if (state.logoutRevision !== lastLogoutRevision) {
        lastLogoutRevision = state.logoutRevision;
        setView('chat');
        setDrawerOpen(false);
        setExpertsOpen(false);
        setLoginRequired(false);
        setLoginOpen(true);
        return;
      }
      if (state.connected) {
        initial = false;
        setLoginRequired(false);
      } else if (
        initial
        && (Boolean(state.connectionError) || (!state.connecting && !state.retryScheduled && document.visibilityState !== 'hidden'))
      ) {
        setLoginRequired(true);
      }
    };
    const unsubscribeLogin = agent.store.subscribe(updateLogin);
    updateLogin();
    return () => {
      unsubscribeLogin();
      stopConnection();
      stopViewport();
      clearToasts();
    };
  }, [agent, controller, plugins, sessions]);

  // 切会话时收起上一个会话的专家和文件。
  useEffect(() => {
    let previous = sessions.store.getState().activeSessionId;
    return sessions.store.subscribe((state) => {
      if (state.activeSessionId === previous) return;
      previous = state.activeSessionId;
      controller.closeSubAgentPanel();
      controller.closeFilePreview();
      setExpertsOpen(false);
    });
  }, [controller, sessions]);

  /**
   * 专家名单的刷新时机（原 App.vue 的两个 watch）：
   * 1. 连接建立 / 会话切换时拉一次；
   * 2. 当前会话**从生成中变成空闲**时再拉一次——新专家通常是在这一轮里冒出来的。
   * `listChatGroups` 没有响应关联 ID，wsAgentStore 内部保证同一时刻只有一个在途请求。
   */
  useEffect(() => {
    let previousCanSend = agent.store.getState().canSend;
    let previousSessionId = sessions.store.getState().activeSessionId;
    let previousStreaming = agent.store.getState().streamingSessionIds;

    const requestGroups = () => {
      const sessionId = sessions.store.getState().activeSessionId;
      if (sessionId && agent.store.getState().canSend) agent.listChatGroups(sessionId);
    };

    const unsubscribeAgent = agent.store.subscribe((state) => {
      const sessionId = sessions.store.getState().activeSessionId;
      const canSendStarted = state.canSend && !previousCanSend;
      const streamingEnded = Boolean(sessionId)
        && previousStreaming.includes(sessionId)
        && !state.streamingSessionIds.includes(sessionId);
      previousCanSend = state.canSend;
      previousStreaming = state.streamingSessionIds;
      if (canSendStarted || streamingEnded) requestGroups();
    });

    const unsubscribeSessions = sessions.store.subscribe((state) => {
      if (state.activeSessionId === previousSessionId) return;
      previousSessionId = state.activeSessionId;
      requestGroups();
    });

    return () => {
      unsubscribeAgent();
      unsubscribeSessions();
    };
  }, [agent, sessions]);

  // 文件预览打开时收起专家抽屉：移动端两个 Sheet 叠在一起，返回手势和焦点都会打架。
  useEffect(() => {
    if (previewFile) setExpertsOpen(false);
  }, [previewFile]);

  // 窗口拉回桌面宽度时收起抽屉，否则会留一层盖住界面的浮层。
  useEffect(() => {
    if (!mobile) {
      setDrawerOpen(false);
      setExpertsOpen(false);
    }
  }, [mobile]);

  const toggleCollapse = useCallback(() => {
    setCollapsed((previous) => {
      const next = !previous;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // 存储不可用时本会话仍然生效。
      }
      return next;
    });
  }, []);

  const openLogin = useCallback(() => setLoginOpen(true), []);
  const openSessions = useCallback(() => setDrawerOpen(true), []);

  const expandSidebar = useCallback(() => {
    setCollapsed(false);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, 'false');
    } catch {
      // 忽略存储失败。
    }
  }, []);

  const openPlugins = useCallback(() => {
    controller.closeSubAgentPanel();
    controller.closeFilePreview();
    setExpertsOpen(false);
    setView('plugins');
  }, [controller]);

  const openSettingsTab = useCallback((tab: 'appearance' | 'connection') => {
    // 设置页占满主卡片：右侧工作区先收掉，避免两套内容抢同一块地方。
    controller.closeSubAgentPanel();
    controller.closeFilePreview();
    plugins.closePluginDetail();
    setSettingsTab(tab);
    setView('settings');
  }, [controller, plugins]);

  const openSettings = useCallback(() => openSettingsTab('appearance'), [openSettingsTab]);

  const closeSubView = useCallback(() => {
    plugins.closePluginDetail();
    setView('chat');
  }, [plugins]);

  const createSession = useCallback(() => {
    controller.createSession();
    plugins.closePluginDetail();
    setView('chat');
  }, [controller, plugins]);

  const selectSession = useCallback((sessionId: string) => {
    controller.selectSession(sessionId);
    plugins.closePluginDetail();
    setView('chat');
  }, [controller, plugins]);

  const header = mobile ? (
    <MobileHeader
      view={view}
      onOpenSessions={openSessions}
      onOpenExperts={() => setExpertsOpen(true)}
      onOpenSettings={openSettings}
      onCloseSubView={closeSubView}
    />
  ) : (
    <Topbar
      collapsed={collapsed}
      view={view}
      onExpandSidebar={expandSidebar}
      onOpenPlugins={openPlugins}
      onOpenSettings={openSettings}
      onCloseSubView={closeSubView}
    />
  );

  return (
    <>
      <AppShell
        mobile={mobile}
        header={header}
        sidebar={!mobile ? (
          <Sidebar
            collapsed={collapsed}
            pluginsOpen={view === 'plugins'}
            onToggleCollapse={toggleCollapse}
            onOpenLogin={openLogin}
            onOpenPlugins={openPlugins}
            onOpenSettings={openSettings}
            onOpenConnectionSettings={() => openSettingsTab('connection')}
            onCreateSession={createSession}
            onSelectSession={selectSession}
            onRenameSession={(sessionId, title) => controller.renameSession(sessionId, title)}
            onRequestDelete={(sessionId) => controller.requestSessionDelete(sessionId)}
          />
        ) : undefined}
        pane={mobile ? undefined : <WorkspacePane view={view} />}
      >
        {view === 'settings' ? (
          <SettingsView tab={settingsTab} onTabChange={setSettingsTab} />
        ) : view === 'plugins' ? (
          <PluginsView />
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ChatPane />
            <Composer footerRef={composerRef} />
          </div>
        )}
      </AppShell>

      {mobile ? (
        <>
          <SessionDrawer
            open={drawerOpen}
            pluginsOpen={view === 'plugins'}
            onOpenChange={setDrawerOpen}
            onOpenLogin={openLogin}
            onOpenPlugins={openPlugins}
            onOpenSettings={() => {
              setDrawerOpen(false);
              openSettings();
            }}
            onCreateSession={createSession}
            onSelectSession={(sessionId) => {
              setDrawerOpen(false);
              selectSession(sessionId);
            }}
            onRenameSession={(sessionId, title) => controller.renameSession(sessionId, title)}
            onRequestDelete={(sessionId) => {
              setDrawerOpen(false);
              controller.requestSessionDelete(sessionId);
            }}
          />
          <SubAgentDrawer open={expertsOpen} onOpenChange={setExpertsOpen} />
          <FilePreviewSheet
            open={Boolean(previewFile)}
            onClose={() => controller.closeFilePreview()}
          />
          <PluginDetailSheet
            open={view === 'plugins' && Boolean(selectedPluginId)}
            onClose={() => plugins.closePluginDetail()}
          />
        </>
      ) : null}

      <LoginDialog open={loginOpen || loginRequired} required={loginRequired} onOpenChange={setLoginOpen} />

      <ConfirmDialog
        open={deleteCandidateId !== null}
        title={t.deleteSessionConfirmTitle}
        message={deleteTitle
          ? `${t.deleteSessionConfirm}\n\n「${deleteTitle}」`
          : t.deleteSessionConfirm}
        confirmLabel={t.deleteAction}
        cancelLabel={t.cancel}
        busy={sessionDeleting}
        onCancel={() => controller.cancelSessionDelete()}
        onConfirm={() => controller.confirmSessionDelete()}
      />

      <ToastViewport composerRef={mobile && view === 'chat' ? composerRef : null} />
    </>
  );
}
