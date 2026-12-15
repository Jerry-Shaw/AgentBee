import { ThemeToggle } from './ThemeToggle';
import { useStore } from 'zustand';
import { Blocks, ChevronLeft, PanelLeftOpen, Settings } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';
import { SubAgentMenu } from '../workspace/SubAgentMenu';

export type AppView = 'chat' | 'plugins' | 'settings';

interface TopbarProps {
  collapsed: boolean;
  view: AppView;
  onExpandSidebar: () => void;
  onOpenPlugins: () => void;
  onOpenSettings: () => void;
  onCloseSubView: () => void;
}

/**
 * 桌面顶栏（44px）。
 *
 * 标题只有**一个来源**：`sessionStore` 的当前会话（它的标题最终来自 WS 的 `session_name`）。
 * 副标题是真实的连接状态 + ws 地址（mono），不塞模型名/分支名这类这里拿不到的东西。
 *
 * 右侧只有两个真实入口：专家菜单（**有专家时**才出现）和设置。
 */
export function Topbar({
  collapsed,
  view,
  onExpandSidebar,
  onOpenPlugins,
  onOpenSettings,
  onCloseSubView,
}: TopbarProps) {
  const { sessions: sessionStore, agent, plugins: pluginStore } = getAppStores();
  const t = useLabels();

  const sessions = useStore(sessionStore.store, (state) => state.sessions);
  const activeSessionId = useStore(sessionStore.store, (state) => state.activeSessionId);
  const connectionState = useStore(agent.store, (state) => state.connectionState);
  const pluginMode = useStore(pluginStore.store, (state) => state.mode);

  const active = sessions.find((session) => session.id === activeSessionId);
  const sessionTitle = active?.title?.trim() || t.untitledSession;
  const settingsOpen = view === 'settings';
  const pluginsOpen = view === 'plugins';
  const subViewOpen = view !== 'chat';
  const title = settingsOpen ? t.settings : pluginsOpen ? t.plugins : sessionTitle;

  const status =
    connectionState === 'connected' ? t.connected
      : connectionState === 'connecting' || connectionState === 'retrying' ? t.connecting
        : t.activeWaiting;

  const subtitle = settingsOpen
    ? t.settingsSubtitle
    : pluginsOpen
      ? `${t.pluginsSubtitle} · ${pluginMode === 'live' ? t.pluginLiveBadge : t.pluginPreviewBadge}`
      : '';

  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-2">
      {collapsed ? (
        <Button
          size="icon"
          variant="ghost"
          aria-label={t.expandSidebar}
          title={t.expandSidebar}
          onClick={onExpandSidebar}
        >
          <PanelLeftOpen size={15} />
        </Button>
      ) : null}
      {subViewOpen ? (
        <Button
          size="icon"
          variant="ghost"
          aria-label={settingsOpen ? t.closeSettings : t.closePlugins}
          title={settingsOpen ? t.closeSettings : t.closePlugins}
          onClick={onCloseSubView}
        >
          <ChevronLeft size={16} />
        </Button>
      ) : null}

      {subViewOpen ? <div className="flex min-w-0 flex-1 flex-col">
        <strong className="truncate text-sm font-medium text-fg" title={title}>{title}</strong>
        <span
          className="truncate font-mono text-2xs tabular-nums text-fg-muted"
          title={subtitle}
        >
          {subtitle}
        </span>
      </div> : (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <strong className="truncate text-sm font-medium text-fg" title={title}>{title}</strong>
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${connectionState === 'connected' ? 'bg-state-done' : 'bg-orange-400'}`} />
          <span className="shrink-0 text-2xs text-fg-muted">{status}</span>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1">
        {view === 'chat' ? <SubAgentMenu /> : null}
        {collapsed && !pluginsOpen ? (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t.plugins}
            title={t.plugins}
            onClick={onOpenPlugins}
          >
            <Blocks size={15} />
          </Button>
        ) : null}
        <ThemeToggle />
        {!settingsOpen ? (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t.settings}
            title={t.settings}
            onClick={onOpenSettings}
          >
            <Settings size={15} />
          </Button>
        ) : null}
      </div>
    </header>
  );
}
