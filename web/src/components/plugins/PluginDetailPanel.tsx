import { pluginNeedsConfiguration, pluginStatus } from '../../core/pluginStore';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import {
  DownloadCloud,
  FileCode2,
  LoaderCircle,
  RotateCcw,
  Save,
  SlidersHorizontal,
} from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import type { PluginItem } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { MarkdownView } from '../chat/MarkdownView';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../settings/ConfirmDialog';
import { Sheet, SheetContent } from '../ui/sheet';
import { Switch } from '../ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { pluginStatusDotClass, pluginStatusLabel } from './pluginMeta';

type DetailTab = 'overview' | 'config' | 'doc';

export function PluginDetailPanel({ plugin }: { plugin: PluginItem }) {
  const t = useLabels();
  const { plugins: pluginStore } = getAppStores();

  const togglingIds = useStore(pluginStore.store, (state) => state.togglingIds);
  const configDraft = useStore(pluginStore.store, (state) => state.configDrafts[plugin.id]);
  const docState = useStore(pluginStore.store, (state) => state.docs[plugin.id]);

  const [tab, setTab] = useState<DetailTab>('overview');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const hasConfig = plugin.config !== 'none';
  const toggling = togglingIds.includes(plugin.id);
  const needsConfigFirst = pluginNeedsConfiguration(plugin);
  const tabAvailable = tab !== 'config' || hasConfig;

  // 切换插件时回到概览页并清确认弹窗。
  useEffect(() => {
    setTab('overview');
    setConfirmDeleteOpen(false);
  }, [plugin.id]);


  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <Tabs
        value={tabAvailable ? tab : 'overview'}
        onValueChange={(value) => {
          setTab(value as DetailTab);
          if (value === 'doc' && !docState) pluginStore.requestDoc(plugin.id);
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="shrink-0 border-b border-line px-3 py-2">
          <TabsList className="w-full justify-start overflow-x-auto">
            <TabsTrigger value="overview">{t.pluginOverview}</TabsTrigger>
            {hasConfig ? (
              <TabsTrigger value="config">
                <SlidersHorizontal size={12} />
                <span>{t.pluginConfig}</span>
                {pluginStatus(plugin) === 'needs_config' ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-state-needs" />
                ) : null}
              </TabsTrigger>
            ) : null}
              <TabsTrigger value="doc">{t.pluginDoc}</TabsTrigger>
          </TabsList>
        </div>

        {/* 概览 */}
        <TabsContent value="overview" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
          <div className="grid gap-3">
            {pluginStatus(plugin) === 'needs_config' ? (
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


            {/* 启用开关行 */}
            <div className="flex items-center justify-between gap-3 rounded-card border border-line px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-medium text-fg">{t.pluginEnabledLabel}</p>
                <p className="mt-0.5 text-2xs leading-relaxed text-fg-faint">
                  {plugin.toggleable === false
                    ? t.pluginCore
                    : needsConfigFirst ? t.pluginConfigRequiredToEnable : t.pluginEnabledHint}
                </p>
              </div>
              <div
                className="flex h-9 shrink-0 items-center mobile:h-11"
                title={needsConfigFirst ? t.pluginConfigRequiredToEnable : undefined}
              >
                <Switch
                  checked={plugin.enabled}
                  disabled={plugin.toggleable === false || needsConfigFirst || toggling}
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
                <span className="font-mono text-2xs tabular-nums text-fg">{plugin.version || 'unknown'}</span>
              </MetaRow>
              <MetaRow label={t.pluginStatusHeading}>
                <span className="inline-flex items-center gap-1.5 font-mono text-2xs text-fg">
                  <span aria-hidden className={cn('size-1.5 rounded-full', pluginStatusDotClass(pluginStatus(plugin)))} />
                  {pluginStatusLabel(pluginStatus(plugin), t)}
                </span>
              </MetaRow>
              {plugin.author ? (
                <MetaRow label={t.pluginAuthor}>
                  <span className="text-2xs text-fg">{plugin.author}</span>
                </MetaRow>
              ) : null}
            </dl>

          </div>
        </TabsContent>


        {/* 插件独立配置 JSON */}
        {hasConfig ? (
          <TabsContent value="config" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            <div className="flex min-h-full flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-2xs text-fg-muted">
                  <FileCode2 size={13} className="shrink-0" />
                  <span>{plugin.config === 'required' ? t.pluginRequired : t.pluginOptional}</span>
                </span>
                {configDraft?.loading ? <LoaderCircle size={13} className="animate-spin text-fg-muted" /> : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="max-[820px]:h-11 max-[820px]:px-3"
                  disabled={configDraft?.loading || configDraft?.saving}
                  onClick={() => pluginStore.requestConfig(plugin.id)}
                >
                  <DownloadCloud size={14} />
                  {configDraft?.readError ? t.retry : t.getConfig}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="max-[820px]:h-11 max-[820px]:px-3"
                  disabled={configDraft?.loading || configDraft?.saving}
                  onClick={() => pluginStore.requestDefaultConfig(plugin.id)}
                >
                  <RotateCcw size={14} />
                  {t.getDefaultConfig}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  className="max-[820px]:h-11 max-[820px]:px-3"
                  disabled={!configDraft?.loaded || Boolean(configDraft.error) || configDraft.loading || configDraft.saving}
                  onClick={() => pluginStore.saveConfig(plugin.id)}
                >
                  {configDraft?.saving ? <LoaderCircle size={14} className="animate-spin" /> : <Save size={14} />}
                  {t.saveConfig}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  className="max-[820px]:h-11 max-[820px]:px-3"
                  disabled={!plugin.configured || configDraft?.loading || configDraft?.saving}
                  onClick={() => setConfirmDeleteOpen(true)}
                >
                  {t.deletePluginConfig}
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
                  'min-h-[240px] w-full grow resize-y rounded-sm border border-line bg-card-muted p-2.5',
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
                ? <MarkdownView text={docState.content.replace(/^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/, (_, _open, meta: string) => `~~~yaml\n${meta}\n~~~\n`)} />
                : <p className="py-8 text-center text-xs text-fg-faint">{t.pluginDocEmpty}</p>
            ) : null}
          </TabsContent>
      </Tabs>
      <ConfirmDialog
        open={confirmDeleteOpen}
        title={t.deletePluginConfig}
        message={`${plugin.id}\n${t.confirmDeletePluginConfig}`}
        confirmLabel={t.deletePluginConfig}
        cancelLabel={t.cancel}
        destructive
        busy={Boolean(configDraft?.saving)}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          pluginStore.deleteConfig(plugin.id);
        }}
      />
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
        title={plugin ? `${plugin.name} · ${plugin.version || 'unknown'}` : t.plugins}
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
