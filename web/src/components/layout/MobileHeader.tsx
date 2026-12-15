import { ThemeToggle } from './ThemeToggle';
import { useStore } from 'zustand';
import { ChevronLeft, MessagesSquare, Settings, UsersRound } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { useSubAgentSummaries } from '../../lib/useSubAgentSummaries';
import { Button } from '../ui/button';
import type { AppView } from './Topbar';

interface MobileHeaderProps {
  view: AppView;
  onOpenSessions: () => void;
  onOpenExperts: () => void;
  onOpenSettings: () => void;
  onCloseSubView: () => void;
}

/**
 * 移动端专用头部（44px + 安全区）。
 *
 * 左＝会话抽屉（有并发生成时带黄点）、中＝当前会话标题 + 连接状态点、
 * 右＝专家抽屉（**有专家时**才出现）+ 设置。
 *
 * 设置页复用同一个头部：左边变成返回、标题变成「设置」——手机上永远有一个明确的出口。
 */
export function MobileHeader({
  view,
  onOpenSessions,
  onOpenExperts,
  onOpenSettings,
  onCloseSubView,
}: MobileHeaderProps) {
  const { sessions: sessionStore, agent, plugins: pluginStore } = getAppStores();
  const t = useLabels();

  const sessions = useStore(sessionStore.store, (state) => state.sessions);
  const activeSessionId = useStore(sessionStore.store, (state) => state.activeSessionId);
  const streamingSessionIds = useStore(agent.store, (state) => state.streamingSessionIds);
  const connectionState = useStore(agent.store, (state) => state.connectionState);
  const pluginMode = useStore(pluginStore.store, (state) => state.mode);
  const experts = useSubAgentSummaries();

  const active = sessions.find((session) => session.id === activeSessionId);
  const sessionTitle = active?.title?.trim() || t.untitledSession;
  const settingsOpen = view === 'settings';
  const pluginsOpen = view === 'plugins';
  const subViewOpen = view !== 'chat';
  const title = settingsOpen ? t.settings : pluginsOpen ? t.plugins : sessionTitle;
  const running = streamingSessionIds.length > 0;
  const dotTone =
    connectionState === 'connected' ? 'bg-state-done'
      : connectionState === 'connecting' || connectionState === 'retrying' ? 'bg-state-running'
        : 'bg-fg-faint';

  return (
    <header className="shrink-0 border-b border-line pt-[env(safe-area-inset-top)]">
      <div className="flex h-10 items-center gap-1 px-1.5">
        {subViewOpen ? (
          <Button
            size="icon-lg"
            variant="ghost"
            aria-label={settingsOpen ? t.closeSettings : t.closePlugins}
            title={settingsOpen ? t.closeSettings : t.closePlugins}
            onClick={onCloseSubView}
            className="size-11"
          >
            <ChevronLeft size={18} />
          </Button>
        ) : (
          <Button
            size="icon-lg"
            variant="ghost"
            aria-label={t.openSessions}
            title={t.openSessions}
            onClick={onOpenSessions}
            className="relative size-11"
          >
            <MessagesSquare size={17} />
            {running ? (
              <span
                aria-hidden
                className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-state-running"
              />
            ) : null}
          </Button>
        )}

        {view === 'chat' ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <strong className="truncate text-sm font-medium text-fg" title={title}>{title}</strong>
            <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dotTone)} />
            <span className="shrink-0 text-2xs text-fg-muted">
              {connectionState === 'connected' ? t.connected : connectionState === 'connecting' || connectionState === 'retrying' ? t.connecting : t.notConnected}
            </span>
          </div>
        ) : <div className="flex min-w-0 flex-1 flex-col items-start">
          <span className="w-full truncate text-sm font-medium text-fg" title={title}>
            {title}
          </span>
          <span className="flex w-full items-center gap-1 truncate text-3xs text-fg-muted">
            {settingsOpen ? (
              t.settingsSubtitle
            ) : pluginsOpen ? (
              `${t.pluginsSubtitle} · ${pluginMode === 'live' ? t.pluginLiveBadge : t.pluginPreviewBadge}`
            ) : null}
          </span>
        </div>}

        {view === 'chat' && experts.length ? (
          <Button
            size="icon-lg"
            variant="ghost"
            aria-label={t.subAgents}
            title={t.subAgents}
            onClick={onOpenExperts}
            className="size-11"
          >
            <UsersRound size={17} />
          </Button>
        ) : null}

        <ThemeToggle />
        {settingsOpen ? null : (
          <Button
            size="icon-lg"
            variant="ghost"
            aria-label={t.settings}
            title={t.settings}
            onClick={onOpenSettings}
            className="size-11"
          >
            <Settings size={17} />
          </Button>
        )}
      </div>
    </header>
  );
}
