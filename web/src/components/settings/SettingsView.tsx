import { useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import {
  Code2,
  DownloadCloud,
  FolderOpen,
  KeyRound,
  Languages,
  Link2,
  Moon,
  Palette,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { formatConnectionIssue, getBasicSettings } from '../../core/chatController';
import { getLocale, localeStore, setLocale, type Locale } from '../../core/i18n';
import { setTheme, themeStore, type Theme } from '../../core/theme';
import { cn } from '../../lib/cn';
import { setShowDebugInfo, uiPrefsStore } from '../../lib/uiPrefs';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';

export function SettingsView({ tab, onTabChange }: {
  tab?: string;
  onTabChange?: (tab: string) => void;
}) {
  const t = useLabels();
  const { agent, controller } = getAppStores();

  const theme = useStore(themeStore, (state) => state.theme);
  const locale = useStore(localeStore, (state) => state.locale);
  const showDebugInfo = useStore(uiPrefsStore, (state) => state.showDebugInfo);
  const wsUrl = useStore(agent.store, (state) => state.wsUrl);
  const wsToken = useStore(agent.store, (state) => state.wsToken);
  const connectionDraftChanged = useStore(agent.store, (state) => state.connectionDraftChanged);
  const connectionState = useStore(agent.store, (state) => state.connectionState);
  const connectionError = useStore(agent.store, (state) => state.connectionError);
  const reconnectPending = useStore(agent.store, (state) => state.reconnectPending);
  const agentConfig = useStore(controller.store, (state) => state.agentConfig);
  const configJson = useStore(controller.store, (state) => state.configJson);
  const configJsonError = useStore(controller.store, (state) => state.configJsonError);
  const configSaving = useStore(controller.store, (state) => state.configSaving);
  const settingStatus = useStore(controller.store, (state) => state.settingStatus);
  const settingStatusTone = useStore(controller.store, (state) => state.settingStatusTone);
  const availableModels = useStore(controller.store, (state) => state.availableModels);
  const serverVersion = useStore(controller.store, (state) => state.serverVersion);
  const canSend = useStore(agent.store, (state) => state.canSend);

  const basic = getBasicSettings(agentConfig);
  const serverVersionText = serverVersion
    ? (serverVersion.backend || [serverVersion.agent, serverVersion.nervsys].filter(Boolean).join(' · '))
    : '';
  const connected = connectionState === 'connected';
  const connecting = connectionState === 'connecting';
  const connectionErrorText = connectionError
    ? formatConnectionIssue(connectionError, getLocale())
    : '';

  // 每次进设置页拉一次服务端配置（等价旧版 openSettings 里把标记复位再请求）。
  // 组件在切视图时是重新挂载的，所以这个 ref 天然是「本次打开」。
  const requestedConfigRef = useRef(false);
  useEffect(() => {
    if (!canSend || requestedConfigRef.current) return;
    requestedConfigRef.current = true;
    controller.requestServerConfig();
    controller.requestServerVersion();
  }, [canSend, controller]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 mobile:px-2.5">
      <div className="mx-auto grid w-full max-w-[46rem] gap-4 has-[#advanced-config-json]:min-h-full">
        <Tabs value={tab} onValueChange={onTabChange} defaultValue="appearance" className="grid min-w-0 gap-3 has-[#advanced-config-json]:grid-rows-[auto_1fr]">
          <TabsList className="sm:justify-self-start mobile:grid mobile:w-full mobile:grid-cols-2 mobile:bg-transparent mobile:p-0">
            <TabsTrigger value="appearance">
              <Palette size={13} />
              {t.appearanceSettings}
            </TabsTrigger>
            <TabsTrigger value="connection">
              <Link2 size={13} />
              {t.wsSettings}
            </TabsTrigger>
            <TabsTrigger value="basic">
              <Server size={13} />
              {t.defaultSettings}
            </TabsTrigger>
            <TabsTrigger value="advanced">
              <Code2 size={13} />
              {t.advancedJsonSettings}
            </TabsTrigger>
          </TabsList>

          {/* 外观与语言 */}
          <TabsContent value="appearance" className="grid gap-0 rounded-card border border-line">
            <Row label={<><Palette size={13} />{t.theme}</>} hint={t.appearanceSettingsHint}>
              <div className="flex items-center gap-1">
                <SegmentButton active={theme === 'light'} onClick={() => setTheme('light' as Theme)}>
                  <Sun size={13} />
                  {t.themeLight}
                </SegmentButton>
                <SegmentButton active={theme === 'dark'} onClick={() => setTheme('dark' as Theme)}>
                  <Moon size={13} />
                  {t.themeDark}
                </SegmentButton>
              </div>
            </Row>

            <Row label={<><Languages size={13} />{t.language}</>}>
              <div className="flex items-center gap-1">
                <SegmentButton active={locale === 'zh'} onClick={() => setLocale('zh' as Locale)}>中文</SegmentButton>
                <SegmentButton active={locale === 'en'} onClick={() => setLocale('en' as Locale)}>EN</SegmentButton>
              </div>
            </Row>

            <Row label={<><Code2 size={13} />{t.debugInfo}</>} hint={t.showDebugHint}>
              <div className="flex h-9 items-center mobile:h-11">
                <Switch
                  checked={showDebugInfo}
                  onCheckedChange={setShowDebugInfo}
                  aria-label={t.debugInfo}
                />
              </div>
            </Row>

            <Row label={t.version}>
              <span className="font-mono text-2xs tabular-nums text-fg-muted" title={__APP_VERSION__}>
                v{__APP_VERSION__}
              </span>
            </Row>

            <Row label={t.serverVersion} last>
              <span
                className="font-mono text-2xs tabular-nums text-fg-muted"
                title={serverVersionText || undefined}
              >
                {serverVersionText || '—'}
              </span>
            </Row>
          </TabsContent>

          {/* 连接配置 */}
          <TabsContent value="connection" className="grid gap-3 rounded-card border border-line p-3">
            <p className="text-xs leading-relaxed text-fg-muted">{t.wsSettingsHint}</p>
            <Field id="settings-ws-url" label={<><Link2 size={13} />{t.wsUrl}</>}>
              <div className="flex items-center gap-2">
                <Input
                  id="settings-ws-url"
                  className="min-w-0 flex-1"
                  value={wsUrl}
                  spellCheck={false}
                  inputMode="url"
                  placeholder="ws://127.0.0.1:8686"
                  onChange={(event) => agent.setWsUrl(event.target.value)}
                />
                {!connected || connectionDraftChanged ? (
                  <Button
                    size="lg"
                    variant="primary"
                    className="shrink-0"
                    disabled={connecting || !wsUrl.trim()}
                    onClick={() => agent.connect()}
                  >
                    {connecting ? t.connecting : t.reconnect}
                  </Button>
                ) : null}
                {connected ? (
                  <Button size="lg" variant="outline" className="shrink-0" onClick={() => agent.disconnect()}>
                    {t.disconnect}
                  </Button>
                ) : null}
              </div>
            </Field>
            <Field id="settings-ws-token" label={<><KeyRound size={13} />{t.wsToken}</>}>
              <Input
                id="settings-ws-token"
                value={wsToken}
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={t.wsTokenPlaceholder}
                onChange={(event) => agent.setWsToken(event.target.value)}
              />
            </Field>
            {connectionErrorText ? (
              <p className="whitespace-pre-wrap break-words font-mono text-3xs leading-relaxed text-[var(--state-error)]" role="alert">
                {connectionErrorText}
              </p>
            ) : null}
          </TabsContent>

          {/* 基础设置 */}
          <TabsContent value="basic" className="grid gap-3 rounded-card border border-line p-3">
            <p className="text-xs leading-relaxed text-fg-muted">{t.defaultSettingsHint}</p>
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <Field id="settings-api-url" label={<><Server size={13} />{t.apiUrl}</>}>
                <Input
                  id="settings-api-url"
                  value={basic.apiUrl}
                  spellCheck={false}
                  placeholder="https://api.example.com/v1"
                  onChange={(event) => controller.updateBasicSetting('apiUrl', event.target.value)}
                />
              </Field>
              <Field id="settings-api-key" label={<><KeyRound size={13} />{t.apiKey}</>} hint={t.apiKeyEncryptedHint}>
                <Input
                  id="settings-api-key"
                  value={basic.apiKey}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="sk-..."
                  onChange={(event) => controller.updateBasicSetting('apiKey', event.target.value)}
                />
              </Field>
              <Field id="settings-model" label={<><Server size={13} />{t.modelName}</>} hint={availableModels.length ? `${t.modelsLoaded}: ${availableModels.length}` : t.noModelsAvailable}>
                <Input
                  id="settings-model"
                  value={basic.modelName}
                  spellCheck={false}
                  onChange={(event) => controller.updateBasicSetting('modelName', event.target.value)}
                />
              </Field>
              <Field id="settings-sandbox" label={<><ShieldCheck size={13} />{t.sandboxMode}</>} hint={t.sandboxModeHint}>
                <div className="flex h-9 items-center mobile:h-11">
                  <Switch
                    id="settings-sandbox"
                    checked={basic.inSandbox}
                    onCheckedChange={(next) => controller.updateBasicSetting('inSandbox', next)}
                  />
                </div>
              </Field>
              <Field id="settings-workspace-path" label={<><FolderOpen size={13} />{t.workspaceConfig}</>}>
                <Input
                  id="settings-workspace-path"
                  value={basic.workspacePath}
                  spellCheck={false}
                  placeholder={String.raw`D:\Projects\AgentBee`}
                  onChange={(event) => controller.updateBasicSetting('workspacePath', event.target.value)}
                />
              </Field>
              <Field id="settings-workspace-url" label={<><Link2 size={13} />{t.workspaceUrl}</>} hint={t.workspaceUrlHint}>
                <Input
                  id="settings-workspace-url"
                  value={basic.workspaceUrl}
                  spellCheck={false}
                  placeholder="https://example.test/workspace/"
                  onChange={(event) => controller.updateBasicSetting('workspaceUrl', event.target.value)}
                />
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="lg" variant="primary" disabled={configSaving || reconnectPending} onClick={() => controller.saveServerConfig()}>
                <Save size={14} />
                {t.saveConfig}
              </Button>
              <Button size="lg" variant="outline" onClick={() => controller.requestModels()}>
                {t.getModels}
              </Button>
            </div>
            <StatusLine
              error={configJsonError}
              status={settingStatus}
              tone={settingStatusTone}
            />
          </TabsContent>

          {/* 高级 JSON */}
          <TabsContent value="advanced" className="grid grid-rows-[auto_1fr_auto] gap-3 rounded-card border border-line p-3">
            <p className="text-xs leading-relaxed text-fg-muted">{t.advancedJsonSettingsHint}</p>
            <div className="grid min-w-0 grid-rows-[auto_1fr] gap-1">
              <div className="flex flex-wrap items-baseline gap-x-[2ch] gap-y-1">
                <label htmlFor="advanced-config-json" className="text-xs leading-4 text-fg-muted">{t.fullConfigJson}</label>
                <StatusLine error={configJsonError} status={settingStatus ? `[${settingStatus}]` : ''} tone={settingStatusTone} />
              </div>
              <textarea
                id="advanced-config-json"
                value={configJson}
                spellCheck={false}
                onChange={(event) => controller.updateConfigJson(event.target.value)}
                className={cn(
                  'min-h-[260px] w-full resize-y rounded-sm border border-line bg-card-muted p-2.5',
                  'font-mono text-xs leading-relaxed text-fg outline-none focus:border-line-strong',
                  'mobile:text-base',
                )}
              />
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button size="lg" variant="outline" onClick={() => controller.requestDefaultServerConfig()}>
                <RotateCcw size={14} />
                {t.getDefaultConfig}
              </Button>
              <Button size="lg" variant="outline" onClick={() => controller.requestServerConfig()}>
                <DownloadCloud size={14} />
                {t.getConfig}
              </Button>
              <Button size="lg" variant="primary" disabled={configSaving || reconnectPending} onClick={() => controller.saveServerConfig()}>
                <Save size={14} />
                {t.saveSettings}
              </Button>
            </div>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function Row({ label, hint, children, last }: {
  label: React.ReactNode;
  hint?: string;
  children?: React.ReactNode;
  last?: boolean;
}) {
  return (
    <div className={cn('flex items-center justify-between gap-3 px-3 py-2.5', !last && 'border-b border-line')}>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-sm text-fg [&_svg]:shrink-0">{label}</p>
        {hint ? <p className="mt-0.5 text-xs leading-relaxed text-fg-faint">{hint}</p> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Field({ id, label, hint, children }: {
  id: string;
  label: React.ReactNode;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="flex items-center gap-1.5 text-xs leading-4 text-fg-muted [&_svg]:shrink-0">{label}</label>
      {children}
      {hint ? <p className="text-2xs leading-relaxed text-fg-faint">{hint}</p> : null}
    </div>
  );
}

function SegmentButton({ active, onClick, children }: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex h-9 items-center gap-1 rounded-sm border px-2 text-xs transition-colors mobile:h-11 mobile:px-3 [&_svg]:shrink-0',
        active
          ? 'border-line-strong bg-card-muted text-fg'
          : 'border-line bg-transparent text-fg-muted hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

function StatusLine({ error, status, tone }: {
  error: string;
  status: string;
  tone: 'success' | 'warning' | 'error';
}) {
  if (error) {
    return <p className="font-mono text-3xs text-[var(--state-error)]" role="status">{error}</p>;
  }
  if (!status) return null;
  const toneClass = tone === 'error'
    ? 'text-[var(--state-error)]'
    : tone === 'warning' ? 'text-[var(--state-needs)]' : 'text-fg-muted';
  return <p className={cn('font-mono text-3xs', toneClass)} role="status">{status}</p>;
}
