import { useStore } from 'zustand';
import { Link2, Moon, Plug, Settings, Sun } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { formatConnectionIssue } from '../../core/chatController';
import { getLocale } from '../../core/i18n';
import { setTheme, themeStore } from '../../core/theme';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';

/**
 * 侧栏底部的连接条。
 *
 * 只展示**真实的连接状态**（connected / connecting / error / idle）与真实的 ws 地址（mono），
 * 不画 Orca 那种 token 环、分支名之类的装饰——后端没有这些数据。
 */
export function ConnectionBar({ onOpenLogin, onOpenSettings }: {
  onOpenLogin: () => void;
  onOpenSettings: () => void;
}) {
  const { agent, controller } = getAppStores();
  const t = useLabels();

  const connectionState = useStore(agent.store, (state) => state.connectionState);
  const wsUrl = useStore(agent.store, (state) => state.connectionUrl);
  const connectionError = useStore(agent.store, (state) => state.connectionError);
  const sessionError = useStore(controller.store, (state) => state.sessionError);
  const theme = useStore(themeStore, (state) => state.theme);

  const dotTone = connectionState === 'connected' ? 'bg-state-done' : 'bg-orange-400';

  const statusLabel =
    connectionState === 'connected' ? t.connected
      : connectionState === 'connecting' ? t.connecting
        : connectionState === 'retrying' ? t.reconnecting
          : connectionState === 'paused' ? t.waitingManualConnect
            : connectionState === 'offline' ? t.connectionOfflineShort
              : t.notConnected;

  const errorText = connectionError
    ? formatConnectionIssue(connectionError, getLocale())
    : sessionError;

  return (
    <div className="flex flex-col gap-1.5 px-2 pb-2">
      <div className="-mx-2 flex h-9 shrink-0 min-w-0 items-center gap-2 border-b border-line px-2">
        <span
          className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap [scrollbar-width:none] font-mono text-2xs tabular-nums text-fg-faint"
          title={wsUrl}
        >
          {wsUrl}
        </span>
        <span role="img" aria-label={statusLabel} title={statusLabel} className={cn('size-1.5 shrink-0 rounded-full', dotTone)} />
      </div>
      <div className="flex items-center gap-1">
        {connectionState === 'connected' ? (
          <Button size="sm" variant="outline" className="flex-1" onClick={() => { agent.disconnect(); onOpenLogin(); }}>
            <Plug size={13} />
            {t.disconnect}
          </Button>
        ) : (
          <Button size="sm" variant="primary" className="flex-1" onClick={() => agent.getState().wsToken ? agent.connect() : onOpenLogin()}>
            <Plug size={13} />
            {t.reconnect}
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          aria-label={t.openConnectDialog}
          title={t.openConnectDialog}
          onClick={onOpenLogin}
        >
          <Link2 size={14} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t.settings}
          title={t.settings}
          onClick={onOpenSettings}
        >
          <Settings size={14} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={theme === 'dark' ? t.themeLight : t.themeDark}
          title={theme === 'dark' ? t.themeLight : t.themeDark}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        >
          {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
        </Button>
      </div>
      {errorText ? (
        <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-3xs leading-relaxed text-[var(--state-error)]">
          {errorText}
        </p>
      ) : null}
    </div>
  );
}
