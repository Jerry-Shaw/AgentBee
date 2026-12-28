import { useStore } from 'zustand';
import { Blocks, PanelLeftClose, Plus, RefreshCw } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';
import { ConnectionBar } from './ConnectionBar';
import { SessionList } from '../sessions/SessionList';

interface SidebarProps {
  collapsed: boolean;
  pluginsOpen: boolean;
  onToggleCollapse: () => void;
  onOpenLogin: () => void;
  onOpenPlugins: () => void;
  onOpenSettings: () => void;
  onOpenConnectionSettings: () => void;
  onCreateSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onRequestDelete: (sessionId: string) => void;
}

/**
 * 桌面侧栏。宽度 256px，与主卡片之间由 shell 的 6px gutter 分开——
 * 侧栏自己**没有**右边框（Orca 的骨架是「一块底色上浮一张卡片」，不是两栏拼贴）。
 */
export function Sidebar({
  collapsed,
  pluginsOpen,
  onToggleCollapse,
  onOpenLogin,
  onOpenPlugins,
  onOpenSettings,
  onOpenConnectionSettings,
  onCreateSession,
  onSelectSession,
  onRenameSession,
  onRequestDelete,
}: SidebarProps) {
  const { sessions: sessionStore, agent, controller, plugins: pluginStore } = getAppStores();
  const t = useLabels();

  const list = useStore(sessionStore.store, (state) => state.sessions);
  const activeSessionId = useStore(sessionStore.store, (state) => state.activeSessionId);
  const streamingSessionIds = useStore(agent.store, (state) => state.streamingSessionIds);
  const connected = useStore(agent.store, (state) => state.connected);
  const connectionUrl = useStore(agent.store, (state) => state.connectionUrl);
  const isConnected = useStore(agent.store, (state) => state.connectionState === 'connected');
  const statusLabel = isConnected ? t.connected : t.notConnected;
  const sessionLoading = useStore(controller.store, (state) => state.sessionLoading);
  const plugins = useStore(pluginStore.store, (state) => state.plugins);
  const enabledPluginCount = plugins.filter((item) => item.enabled).length;

  return (
    <aside
      className={cn(
        'flex w-64 shrink-0 flex-col overflow-hidden',
        collapsed && 'hidden',
      )}
    >
      <div className="flex h-11 items-center gap-2 px-3">
        <span
          aria-hidden
          className="grid size-5 place-items-center rounded-sm bg-primary text-[9px] font-semibold text-primary-fg"
        >
          B
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-fg">AgentBee</p>
        </div>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t.collapseSidebar}
          title={t.collapseSidebar}
          onClick={onToggleCollapse}
        >
          <PanelLeftClose size={15} />
        </Button>
      </div>

      <div className="flex items-center gap-1 px-2 pb-1">
        <Button
          size="sm"
          variant="outline"
          className="flex-1 justify-start"
          onClick={onCreateSession}
          title={t.newSession}
        >
          <Plus size={13} />
          {t.newSession}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          disabled={!connected || sessionLoading}
          aria-label={t.refreshSessions}
          title={t.refreshSessions}
          onClick={() => controller.requestSessionRead()}
        >
          <RefreshCw size={14} className={cn(sessionLoading && 'animate-spin')} />
        </Button>
      </div>

      <nav aria-label={t.sessions} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <SessionList
          sessions={list}
          activeSessionId={activeSessionId}
          streamingSessionIds={streamingSessionIds}
          onSelect={onSelectSession}
          onRename={onRenameSession}
          onRequestDelete={onRequestDelete}
        />
      </nav>

      {/* Jerry (95620e6 / 12ad544): WS 地址状态条移至插件管理上方，点击直达设置页「WebSocket 设置」。 */}
      <button
        type="button"
        onClick={onOpenConnectionSettings}
        aria-label={`${t.wsSettings} · ${statusLabel} · ${connectionUrl}`}
        title={`${t.wsSettings} · ${statusLabel}`}
        className="flex h-9 w-full min-w-0 shrink-0 cursor-pointer items-center gap-2 border-b border-line px-2 text-left text-fg-faint transition-colors hover:bg-card-muted hover:text-fg focus-visible:outline-offset-[-2px] active:bg-card-active"
      >
        <span
          className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap [scrollbar-width:none] font-mono text-2xs tabular-nums"
          title={`${t.wsSettings} · ${connectionUrl}`}
        >
          {connectionUrl || t.wsSettings}
        </span>
        <span
          aria-hidden="true"
          className={cn('size-1.5 shrink-0 rounded-full', isConnected ? 'bg-state-done' : 'bg-orange-400')}
        />
      </button>

      <div className="h-9 shrink-0 border-b border-line px-1.5">
        <button
          type="button"
          onClick={onOpenPlugins}
          aria-current={pluginsOpen ? 'page' : undefined}
          className={cn(
            'relative flex h-full w-full items-center gap-2 rounded-sm px-2 text-left text-sm transition-colors active:bg-card-active/60',
            pluginsOpen
              ? 'bg-card-muted text-fg active:bg-card-active'
              : 'text-fg-muted hover:bg-card-muted/60 hover:text-fg active:bg-card-active/60',
          )}
        >
          {pluginsOpen ? (
            <span
              aria-hidden
              className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-fg-muted"
            />
          ) : null}
          <Blocks size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t.plugins}</span>
          <span className="font-mono text-2xs tabular-nums text-fg-faint">
            {enabledPluginCount}/{plugins.length}
          </span>
        </button>
      </div>

      <ConnectionBar onOpenLogin={onOpenLogin} onOpenSettings={onOpenSettings} />
    </aside>
  );
}
