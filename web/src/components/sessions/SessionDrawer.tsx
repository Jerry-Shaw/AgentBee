import { useStore } from 'zustand';
import { Blocks, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';
import { Sheet, SheetContent } from '../ui/sheet';
import { SessionList } from './SessionList';
import { ConnectionBar } from '../layout/ConnectionBar';

interface SessionDrawerProps {
  open: boolean;
  pluginsOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenLogin: () => void;
  onOpenPlugins: () => void;
  onOpenSettings: () => void;
  onCreateSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onRequestDelete: (sessionId: string) => void;
}

/**
 * 移动端会话抽屉。行高 44、操作常驻（触屏没有 hover），底部带连接条——
 * 手机上也要能重连，不能只有桌面能操作连接。
 */
export function SessionDrawer({
  open,
  pluginsOpen,
  onOpenChange,
  onOpenLogin,
  onOpenPlugins,
  onOpenSettings,
  onCreateSession,
  onSelectSession,
  onRenameSession,
  onRequestDelete,
}: SessionDrawerProps) {
  const { sessions: sessionStore, agent, controller, plugins: pluginStore } = getAppStores();
  const t = useLabels();

  const list = useStore(sessionStore.store, (state) => state.sessions);
  const activeSessionId = useStore(sessionStore.store, (state) => state.activeSessionId);
  const streamingSessionIds = useStore(agent.store, (state) => state.streamingSessionIds);
  const connected = useStore(agent.store, (state) => state.connected);
  const loading = useStore(controller.store, (state) => state.sessionLoading);
  const plugins = useStore(pluginStore.store, (state) => state.plugins);
  const enabledPluginCount = plugins.filter((item) => item.enabled).length;
  const hasPluginAttention = plugins.some((item) => item.status === 'needs_config' || item.status === 'error');

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        title={t.sessions}
        action={(
          <>
            <Button
              size="icon"
              variant="ghost"
              className="size-11"
              aria-label={t.refreshSessions}
              title={t.refreshSessions}
              disabled={!connected || loading}
              onClick={() => controller.requestSessionRead()}
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-11"
              aria-label={t.newSession}
              title={t.newSession}
              onClick={() => {
                onCreateSession();
                onOpenChange(false);
              }}
            >
              <Plus size={16} />
            </Button>
          </>
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <SessionList
              mobile
              sessions={list}
              activeSessionId={activeSessionId}
              streamingSessionIds={streamingSessionIds}
              onSelect={(sessionId) => {
                onSelectSession(sessionId);
                onOpenChange(false);
              }}
              onRename={onRenameSession}
              onRequestDelete={onRequestDelete}
            />
          </div>
          <div className="border-t border-line px-1.5 py-1.5">
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                onOpenPlugins();
              }}
              aria-current={pluginsOpen ? 'page' : undefined}
              className={cn(
                'flex min-h-11 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-sm transition-colors',
                pluginsOpen
                  ? 'bg-card-muted text-fg'
                  : 'text-fg-muted hover:bg-card-muted/60 hover:text-fg',
              )}
            >
              <Blocks size={16} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t.plugins}</span>
              {hasPluginAttention ? (
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-state-needs" />
              ) : null}
              <span className="font-mono text-2xs tabular-nums text-fg-faint">
                {enabledPluginCount}/{plugins.length}
              </span>
              <ChevronRight size={14} className="shrink-0 text-fg-faint" />
            </button>
          </div>
          <ConnectionBar
            onOpenLogin={() => {
              onOpenChange(false);
              onOpenLogin();
            }}
            onOpenSettings={() => {
              onOpenChange(false);
              onOpenSettings();
            }}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
