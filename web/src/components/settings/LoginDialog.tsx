import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useStore } from 'zustand';
import { Link2 } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { formatConnectionIssue } from '../../core/chatController';
import { getLocale } from '../../core/i18n';
import { isSameWebSocketUrl } from '../../core/wsAgentStore';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Input } from '../ui/input';

interface LoginDialogProps {
  required?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function LoginDialog({ open, required, onOpenChange }: LoginDialogProps) {
  const { agent } = getAppStores();
  const t = useLabels();

  const connecting = useStore(agent.store, (state) => state.connecting);
  const connected = useStore(agent.store, (state) => state.connected);
  const connectionState = useStore(agent.store, (state) => state.connectionState);
  const connectionError = useStore(agent.store, (state) => state.connectionError);

  const [url, setUrl] = useState(() => agent.getState().wsUrl);
  const [token, setToken] = useState(() => agent.getState().wsToken);
  const tokenInput = useRef<HTMLInputElement>(null);
  const submitted = useRef<{ url: string; token: string } | null>(null);
  const connectedAtOpen = useRef(false);
  const manualConnecting = connectionState === 'connecting';
  const status = connected ? t.connected : connecting ? t.connecting
    : connectionState === 'retrying' ? t.reconnecting
      : connectionState === 'offline' ? t.connectionOfflineShort
        : connectionState === 'paused' ? t.waitingManualConnect : t.notConnected;

  // 每次打开都以 store 里的当前值为准（用户可能在别处改过）。
  useEffect(() => {
    if (!open) return;
    const state = agent.getState();
    setUrl(state.wsUrl);
    setToken(state.wsToken);
    connectedAtOpen.current = state.connected;
    submitted.current = null;
  }, [agent, open]);

  // A retry can succeed while the user is editing a different URL or token.
  useEffect(() => {
    if (open && connected && (!connectedAtOpen.current || submitted.current) && agent.isConnectedTo(url, token)) {
      onOpenChange(false);
    }
  }, [agent, connected, open, onOpenChange, token, url]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (manualConnecting || !url.trim()) return;
    submitted.current = { url, token };
    agent.setWsUrl(url);
    agent.setWsToken(token);
    if (agent.connect() && agent.isConnectedTo(url, token)) onOpenChange(false);
  };

  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen && required) return;
    if (!nextOpen && submitted.current) {
      agent.cancelConnect(submitted.current.url, submitted.current.token);
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        showClose={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          tokenInput.current?.focus({ preventScroll: true });
        }}
        className="max-h-[calc(var(--app-height,100dvh)-2rem)] overflow-y-auto mobile:top-[calc(var(--app-offset-top,0px)+var(--app-height,100dvh)/2)] mobile:gap-3 mobile:p-4"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 size={16} />
            {t.initialConnection}
          </DialogTitle>
          <DialogDescription>{t.wsSettingsHint}</DialogDescription>
        </DialogHeader>

        <form className="grid min-w-0 gap-3" onSubmit={submit}>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-fg-muted">{t.wsUrl}</span>
            <Input
              name="wsUrl"
              value={url}
              onChange={(event) => {
                const value = event.target.value;
                if (!isSameWebSocketUrl(url, value)) setToken('');
                setUrl(value);
                onOpenChange(true);
              }}
              placeholder="ws://127.0.0.1:8686"
              inputMode="url"
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
            />
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-fg-muted">{t.wsToken}</span>
            <Input
              ref={tokenInput}
              name="wsToken"
              type="password"
              autoFocus
              value={token}
              onChange={(event) => {
                setToken(event.target.value);
                onOpenChange(true);
              }}
              placeholder={t.wsTokenPlaceholder}
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
            />
          </label>

          <p role="status" className="text-xs text-fg-muted">{status}</p>
          {connectionError ? (
            <div role="alert" className="max-h-32 overflow-y-auto rounded-sm border border-line bg-card-muted p-2 text-xs leading-relaxed text-[var(--state-error)]">
              <p>{t.wsConnectionError}</p>
              <p className="mt-1 whitespace-pre-wrap break-words font-mono text-2xs">
                {formatConnectionIssue(connectionError, getLocale())}
              </p>
            </div>
          ) : null}

          <DialogFooter>
            {!required && <Button size="lg" type="button" variant="ghost" onClick={() => changeOpen(false)}>{t.cancel}</Button>}
            <Button size="lg" type="submit" variant="primary" disabled={manualConnecting || !url.trim()}>
              {manualConnecting ? t.connecting : t.connect}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
