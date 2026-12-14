import { useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import {
  Check,
  Copy,
  DownloadCloud,
  FileCode2,
  LoaderCircle,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import type { PluginItem } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { MarkdownView, copyText } from '../chat/MarkdownView';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Sheet, SheetContent } from '../ui/sheet';
import { Switch } from '../ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { pluginStatusDotClass, pluginStatusLabel } from './pluginMeta';

type DetailTab = 'overview' | 'tools' | 'config' | 'doc';

/**
 * 插件详情面板：桌面端挂在右侧 `WorkspacePane`（PaneCard），移动端挂在全屏 `Sheet`。
 * 最多展示四个按需标签：概览 / 工具 / 配置 / 文档（后端没声明就不显示空页签）。
 */
export function PluginDetailPanel({ plugin }: { plugin: PluginItem }) {
  const t = useLabels();
  const { plugins: pluginStore } = getAppStores();

  const togglingIds = useStore(pluginStore.store, (state) => state.togglingIds);
  const configDraft = useStore(pluginStore.store, (state) => state.configDrafts[plugin.id]);
  const docState = useStore(pluginStore.store, (state) => state.docs[plugin.id]);

  const [tab, setTab] = useState<DetailTab>('overview');
  const [toolQuery, setToolQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  const hasTools = Boolean(plugin.tools?.length);
  const hasConfig = Boolean(plugin.configFile);
  const hasDoc = Boolean(plugin.hasDoc);
  const toggling = togglingIds.includes(plugin.id);
  const tabAvailable = (tab !== 'tools' || hasTools) && (tab !== 'config' || hasConfig) && (tab !== 'doc' || hasDoc);

  // 切换插件时回到概览页并清搜索词。
  useEffect(() => {
    setTab('overview');
    setToolQuery('');
  }, [plugin.id]);

  const filteredTools = useMemo(() => {
    const tools = plugin.tools || [];
    const keyword = toolQuery.trim().toLowerCase();
    if (!keyword) return tools;
    return tools.filter((item) => (
      item.name.toLowerCase().includes(keyword)
      || (item.description || '').toLowerCase().includes(keyword)
    ));
  }, [plugin.tools, toolQuery]);

  const copyValue = async (key: string, value: string) => {
    await copyText(value);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? '' : current));
    }, 1200);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <Tabs
        value={tabAvailable ? tab : 'overview'}
        onValueChange={(value) => setTab(value as DetailTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="shrink-0 border-b border-line px-3 py-2">
          <TabsList className="w-full justify-start overflow-x-auto">
            <TabsTrigger value="overview">{t.pluginOverview}</TabsTrigger>
            {hasTools ? (
              <TabsTrigger value="tools">
                <span>{t.pluginTools}</span>
                <span className="font-mono text-3xs tabular-nums text-fg-faint">
                  {plugin.tools?.length}
                </span>
              </TabsTrigger>
            ) : null}
            {hasConfig ? (
              <TabsTrigger value="config">
                <SlidersHorizontal size={12} />
                <span>{t.pluginConfig}</span>
                {plugin.status === 'needs_config' ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-state-needs" />
                ) : null}
              </TabsTrigger>
            ) : null}
            {hasDoc ? (
              <TabsTrigger value="doc">{t.pluginDoc}</TabsTrigger>
            ) : null}
          </TabsList>
        </div>

        {/* 概览 */}
        <TabsContent value="overview" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
          <div className="grid gap-3">
            {plugin.status === 'needs_config' ? (
              <div className="flex items-start justify-between gap-2 rounded-sm border border-line bg-card-muted/60 px-3 py-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-fg">
                    <span aria-hidden className="size-1.5 rounded-full bg-state-needs" />
                    {t.pluginStatusNeedsConfig}
                  </p>
                  <p className="mt-0.5 text-2xs leading-relaxed text-fg-muted">
                    {t.pluginNeedsConfigPrompt}
                  </p>
                </div>
                {hasConfig ? (
                  <Button size="sm" variant="primary" className="shrink-0" onClick={() => setTab('config')}>
                    {t.pluginGoConfigure}
                  </Button>
                ) : null}
              </div>
            ) : null}

            {plugin.status === 'error' && plugin.statusDetail ? (
              <div
                role="alert"
                className="rounded-sm border-l-2 border-[var(--state-error)] bg-[color-mix(in_srgb,var(--state-error)_8%,transparent)] px-3 py-2 font-mono text-2xs text-[var(--state-error)]"
              >
                {plugin.statusDetail}
              </div>
            ) : null}

            {/* 启用开关行 */}
            <div className="flex items-center justify-between gap-3 rounded-card border border-line px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-medium text-fg">{t.pluginEnabledLabel}</p>
                <p className="mt-0.5 text-2xs leading-relaxed text-fg-faint">
                  {plugin.toggleable === false ? t.pluginScriptOnly : t.pluginEnabledHint}
                </p>
              </div>
              <div className="flex h-9 shrink-0 items-center mobile:h-11">
                <Switch
                  checked={plugin.enabled}
                  disabled={plugin.toggleable === false || toggling}
                  aria-label={`${t.pluginEnabledLabel}: ${plugin.name}`}
                  onCheckedChange={(enabled) => pluginStore.togglePlugin(plugin.id, enabled)}
                />
              </div>
            </div>

            {/* 描述 */}
            <p className="text-xs leading-relaxed text-fg-muted">{plugin.description}</p>

            {/* 结构化元数据表 */}
            <dl className="m-0 divide-y divide-line rounded-card border border-line">
              <MetaRow label={t.pluginKindLabel}>
                <span className="font-mono text-2xs text-fg">
                  {plugin.kind === 'skill' ? t.pluginSkills : t.pluginToolsets}
                </span>
              </MetaRow>
              <MetaRow label={t.version}>
                <span className="font-mono text-2xs tabular-nums text-fg">v{plugin.version}</span>
              </MetaRow>
              <MetaRow label={t.pluginStatusHeading}>
                <span className="inline-flex items-center gap-1.5 font-mono text-2xs text-fg">
                  <span aria-hidden className={cn('size-1.5 rounded-full', pluginStatusDotClass(plugin.status))} />
                  {pluginStatusLabel(plugin.status, t)}
                </span>
              </MetaRow>
              {plugin.author ? (
                <MetaRow label={t.pluginAuthor}>
                  <span className="text-2xs text-fg">{plugin.author}</span>
                </MetaRow>
              ) : null}
              {plugin.requiresPhp ? (
                <MetaRow label={t.pluginRequiresPhp}>
                  <span className="font-mono text-2xs tabular-nums text-fg">PHP {plugin.requiresPhp}</span>
                </MetaRow>
              ) : null}
              {plugin.configFile ? (
                <MetaRow label={t.pluginConfigFile}>
                  <span className="font-mono text-2xs text-fg">config/{plugin.configFile}</span>
                </MetaRow>
              ) : null}
              {plugin.path ? (
                <MetaRow label={t.pluginPath}>
                  <button
                    type="button"
                    onClick={() => void copyValue('path', plugin.path || '')}
                    className="inline-flex max-w-full items-center gap-1 rounded-sm font-mono text-2xs text-fg-muted hover:text-fg"
                    title={plugin.path}
                  >
                    <span className="truncate">{plugin.path}</span>
                    {copiedKey === 'path' ? <Check size={12} className="shrink-0" /> : <Copy size={12} className="shrink-0" />}
                  </button>
                </MetaRow>
              ) : null}
            </dl>

            {plugin.triggers?.length ? (
              <div className="grid gap-1.5">
                <p className="text-2xs font-medium text-fg-muted">{t.pluginTriggers}</p>
                <div className="flex flex-wrap gap-1.5">
                  {plugin.triggers.map((trigger) => (
                    <span
                      key={trigger}
                      className="rounded-sm border border-line bg-card-muted/60 px-2 py-0.5 font-mono text-3xs text-fg-muted"
                    >
                      {trigger}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {plugin.note ? (
              <div className="rounded-sm border border-line bg-card-muted/40 px-3 py-2">
                <p className="text-3xs font-medium text-fg-muted">{t.pluginNote}</p>
                <p className="mt-1 break-words font-mono text-2xs leading-relaxed text-fg-faint">
                  {plugin.note}
                </p>
              </div>
            ) : null}
          </div>
        </TabsContent>

        {/* 工具清单 */}
        {hasTools ? (
          <TabsContent value="tools" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="shrink-0 border-b border-line px-3 py-2">
              <div className="relative">
                <Search
                  size={13}
                  aria-hidden
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-faint"
                />
                <Input
                  value={toolQuery}
                  onChange={(event) => setToolQuery(event.target.value)}
                  placeholder={t.pluginToolSearchPlaceholder}
                  aria-label={t.pluginToolSearchPlaceholder}
                  className="h-8 pl-8 text-xs mobile:h-11 mobile:text-lg"
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
              {filteredTools.length ? (
                <ul className="m-0 grid list-none gap-1.5 p-0">
                  {filteredTools.map((tool) => (
                    <li
                      key={tool.name}
                      className="rounded-sm border border-line bg-card-muted/30 px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <code className="min-w-0 truncate font-mono text-xs text-fg">{tool.name}</code>
                        <button
                          type="button"
                          aria-label={`${t.copyMessage}: ${tool.name}`}
                          title={copiedKey === tool.name ? t.copied : t.copyMessage}
                          onClick={() => void copyValue(tool.name, tool.name)}
                          className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-card-active hover:text-fg mobile:size-9"
                        >
                          {copiedKey === tool.name ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      </div>
                      {tool.description ? (
                        <p className="mt-1 text-2xs leading-relaxed text-fg-muted">{tool.description}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-8 text-center text-xs text-fg-faint">{t.pluginNoMatch}</p>
              )}
            </div>
          </TabsContent>
        ) : null}

        {/* 插件独立配置 JSON */}
        {hasConfig ? (
          <TabsContent value="config" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            <div className="grid gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-2xs text-fg-muted">
                  <FileCode2 size={13} className="shrink-0" />
                  <span className="truncate">config/{plugin.configFile}</span>
                </span>
                {configDraft?.loading ? <LoaderCircle size={13} className="animate-spin text-fg-muted" /> : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="lg"
                  variant="outline"
                  disabled={configDraft?.loading || configDraft?.saving}
                  onClick={() => pluginStore.requestConfig(plugin.id)}
                >
                  <DownloadCloud size={14} />
                  {configDraft?.readError ? t.retry : t.getConfig}
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  disabled={configDraft?.loading || configDraft?.saving}
                  onClick={() => pluginStore.requestDefaultConfig(plugin.id)}
                >
                  <RotateCcw size={14} />
                  {t.getDefaultConfig}
                </Button>
                <Button
                  size="lg"
                  variant="primary"
                  disabled={!configDraft?.loaded || Boolean(configDraft.error) || configDraft.loading || configDraft.saving}
                  onClick={() => pluginStore.saveConfig(plugin.id)}
                >
                  {configDraft?.saving ? <LoaderCircle size={14} className="animate-spin" /> : <Save size={14} />}
                  {t.saveConfig}
                </Button>
              </div>

              {configDraft?.readError ? (
                <p role="alert" className="font-mono text-2xs text-[var(--state-error)]">
                  {configDraft.readError}
                </p>
              ) : null}

              <textarea
                value={configDraft?.json || ''}
                spellCheck={false}
                readOnly={!configDraft?.loaded || configDraft.loading || configDraft.saving}
                aria-label={`${plugin.name} JSON`}
                onChange={(event) => pluginStore.updateConfigJson(plugin.id, event.target.value)}
                className={cn(
                  'min-h-[240px] w-full resize-y rounded-sm border border-line bg-card-muted p-2.5',
                  'font-mono text-xs leading-relaxed text-fg outline-none focus:border-line-strong',
                  'mobile:text-lg',
                )}
              />

              {configDraft?.error ? (
                <p role="alert" className="font-mono text-2xs text-[var(--state-error)]">
                  {configDraft.error}
                </p>
              ) : configDraft?.status ? (
                <p
                  role="status"
                  className={cn(
                    'font-mono text-2xs',
                    configDraft.statusTone === 'error'
                      ? 'text-[var(--state-error)]'
                      : configDraft.statusTone === 'warning'
                        ? 'text-[var(--state-needs)]'
                        : 'text-fg-muted',
                  )}
                >
                  {configDraft.status}
                </p>
              ) : null}
            </div>
          </TabsContent>
        ) : null}

        {/* 技能文档 SKILL.md */}
        {hasDoc ? (
          <TabsContent value="doc" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            {docState?.loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-fg-muted" role="status">
                <LoaderCircle size={14} className="animate-spin" />
                <span className="text-2xs">{t.pluginDocLoading}</span>
              </div>
            ) : docState?.error ? (
              <div className="flex items-start justify-between gap-2">
                <p role="alert" className="font-mono text-2xs text-[var(--state-error)]">{docState.error}</p>
                <Button size="sm" variant="outline" className="shrink-0" onClick={() => pluginStore.requestDoc(plugin.id)}>
                  <RotateCcw size={12} />
                  {t.retry}
                </Button>
              </div>
            ) : docState?.loaded ? (
              docState.content.trim()
                ? <MarkdownView text={docState.content} />
                : <p className="py-8 text-center text-xs text-fg-faint">{t.pluginDocEmpty}</p>
            ) : null}
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

/** 移动端全屏插件详情抽屉（与 FilePreviewSheet 同一模式，不叠两层 Sheet）。 */
export function PluginDetailSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useLabels();
  const { plugins: pluginStore } = getAppStores();
  const plugins = useStore(pluginStore.store, (state) => state.plugins);
  const selectedId = useStore(pluginStore.store, (state) => state.selectedPluginId);
  const plugin = plugins.find((item) => item.id === selectedId) || null;

  return (
    <Sheet open={open && Boolean(plugin)} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side="right"
        title={plugin ? `${plugin.name} · v${plugin.version}` : t.plugins}
        className="w-full"
      >
        {plugin ? <PluginDetailPanel plugin={plugin} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function MetaRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <dt className="shrink-0 text-2xs text-fg-faint">{label}</dt>
      <dd className="m-0 min-w-0 truncate text-right">{children}</dd>
    </div>
  );
}
