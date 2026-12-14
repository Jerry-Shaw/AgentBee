import { useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import { RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import type { PluginItem, PluginKind } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { PluginIcon, pluginStatusDotClass, pluginStatusLabel } from './pluginMeta';

type KindFilter = 'all' | PluginKind;

/**
 * Orca 风格的已安装插件管理页（工具集 Toolsets + 技能 Skills）。
 *
 * 视觉纪律：
 * - 纯中性灰阶卡片 + 极淡边框 + 反色 Switch；
 * - 色彩严格只出现在 6px 状态点（active 绿 / needs_config 橙 / disabled 灰 / error 红）；
 * - 版本号、工具数、配置文件名一律 `font-mono tabular-nums`。
 */
export function PluginsView() {
  const t = useLabels();
  const { agent, plugins: pluginStore } = getAppStores();

  const mode = useStore(pluginStore.store, (state) => state.mode);
  const plugins = useStore(pluginStore.store, (state) => state.plugins);
  const loading = useStore(pluginStore.store, (state) => state.loading);
  const error = useStore(pluginStore.store, (state) => state.error);
  const selectedPluginId = useStore(pluginStore.store, (state) => state.selectedPluginId);
  const togglingIds = useStore(pluginStore.store, (state) => state.togglingIds);
  const canSend = useStore(agent.store, (state) => state.canSend);

  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [onlyNeedsConfig, setOnlyNeedsConfig] = useState(false);
  const [query, setQuery] = useState('');
  // 首次进入时加载，重连时由插件 store 自动探测。
  useEffect(() => {
    if (mode === 'idle') pluginStore.requestList();
  }, [mode, pluginStore]);

  const counts = useMemo(() => {
    let toolsets = 0;
    let skills = 0;
    let attention = 0;
    plugins.forEach((item) => {
      if (item.kind === 'toolset') toolsets += 1;
      else skills += 1;
      if (item.status === 'needs_config' || item.status === 'error') attention += 1;
    });
    return { all: plugins.length, toolsets, skills, attention };
  }, [plugins]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return plugins.filter((item) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (onlyNeedsConfig && item.status !== 'needs_config' && item.status !== 'error') return false;
      if (!keyword) return true;
      const haystack = [
        item.name,
        item.description,
        item.author || '',
        item.configFile || '',
        ...(item.tools || []).map((tool) => `${tool.name} ${tool.description || ''}`),
        ...(item.triggers || []),
      ].join(' ').toLowerCase();
      return haystack.includes(keyword);
    });
  }, [kindFilter, onlyNeedsConfig, plugins, query]);

  const hasDetailOpen = Boolean(selectedPluginId);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 mobile:px-2.5">
      <div className="mx-auto grid w-full max-w-[54rem] gap-3">
        {/* 顶部分类 + 搜索 + 刷新工具条 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 mobile:w-full">
            <Tabs
              value={kindFilter}
              onValueChange={(value) => setKindFilter(value as KindFilter)}
              className="mobile:w-full"
            >
              <TabsList className="mobile:grid mobile:w-full mobile:grid-cols-3">
                <TabsTrigger value="all" className="mobile:justify-center">
                  <span>{t.pluginAll}</span>
                  <span className="font-mono text-3xs tabular-nums text-fg-faint">{counts.all}</span>
                </TabsTrigger>
                <TabsTrigger value="toolset" className="mobile:justify-center">
                  <span>{t.pluginToolsets}</span>
                  <span className="font-mono text-3xs tabular-nums text-fg-faint">{counts.toolsets}</span>
                </TabsTrigger>
                <TabsTrigger value="skill" className="mobile:justify-center">
                  <span>{t.pluginSkills}</span>
                  <span className="font-mono text-3xs tabular-nums text-fg-faint">{counts.skills}</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>

            {counts.attention > 0 ? (
              <button
                type="button"
                aria-pressed={onlyNeedsConfig}
                onClick={() => setOnlyNeedsConfig((prev) => !prev)}
                className={cn(
                  'inline-flex h-[30px] items-center gap-1.5 rounded-sm border px-2 text-xs transition-colors',
                  'mobile:h-11 mobile:px-3',
                  onlyNeedsConfig
                    ? 'border-line-strong bg-card-muted text-fg'
                    : 'border-line bg-transparent text-fg-muted hover:bg-card-muted/60 hover:text-fg',
                )}
              >
                <span aria-hidden className="size-1.5 rounded-full bg-state-needs" />
                <span>{t.pluginOnlyNeedsConfig}</span>
                <span className="font-mono text-3xs tabular-nums text-fg-faint">{counts.attention}</span>
              </button>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 sm:max-w-[260px] mobile:w-full mobile:max-w-none">
            <div className="relative min-w-0 flex-1">
              <Search
                size={13}
                aria-hidden
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-faint"
              />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t.pluginSearchPlaceholder}
                aria-label={t.pluginSearchPlaceholder}
                className="h-8 pl-8 pr-7 text-xs mobile:h-11 mobile:text-lg"
              />
              {query ? (
                <button
                  type="button"
                  aria-label={t.cancel}
                  onClick={() => setQuery('')}
                  className="absolute right-1.5 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-fg-faint hover:bg-card-active hover:text-fg mobile:size-8"
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
            <Button
              size="icon"
              variant="outline"
              disabled={loading}
              aria-label={t.pluginRefresh}
              title={t.pluginRefresh}
              className="size-8 shrink-0 mobile:size-11"
              onClick={() => pluginStore.requestList(true)}
            >
              <RefreshCw size={14} className={cn(loading && 'animate-spin')} />
            </Button>
          </div>
        </div>

        {/* 预览模式提示条（仅当后端尚未接入 plugin WS 时出现） */}
        {mode === 'preview' ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-card-muted/60 px-3 py-2"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-state-needs" />
              <p className="text-2xs leading-relaxed text-fg-muted">{t.pluginPreviewBanner}</p>
            </div>
            {canSend ? (
              <Button
                size="sm"
                variant="outline"
                disabled={loading}
                onClick={() => pluginStore.requestList(true)}
                className="shrink-0 mobile:h-9"
              >
                <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
                {t.pluginRetryLive}
              </Button>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-sm border border-line bg-[color-mix(in_srgb,var(--state-error)_8%,transparent)] px-3 py-2"
          >
            <span className="font-mono text-2xs text-[var(--state-error)]">{error}</span>
            <Button size="sm" variant="ghost" disabled={loading} onClick={() => pluginStore.requestList(true)}>
              {t.retry}
            </Button>
          </div>
        ) : null}

        {/* 插件卡片网格：右侧详情卡片打开时在中等宽度下自动单列防挤压 */}
        {!plugins.length && !loading ? (
          <div className="rounded-card border border-line px-4 py-12 text-center text-xs text-fg-faint">
            {t.pluginEmpty}
          </div>
        ) : !filtered.length ? (
          <div className="rounded-card border border-line px-4 py-12 text-center text-xs text-fg-faint">
            {t.pluginNoMatch}
          </div>
        ) : (
          <div
            className={cn(
              'grid gap-2.5',
              hasDetailOpen ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2',
            )}
          >
            {filtered.map((plugin) => (
              <PluginCard
                key={plugin.id}
                plugin={plugin}
                selected={plugin.id === selectedPluginId}
                toggling={togglingIds.includes(plugin.id)}
                onSelect={() => pluginStore.selectPlugin(plugin.id)}
                onToggle={(enabled) => pluginStore.togglePlugin(plugin.id, enabled)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function PluginCard({
  plugin,
  selected,
  toggling,
  onSelect,
  onToggle,
}: {
  plugin: PluginItem;
  selected: boolean;
  toggling: boolean;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const t = useLabels();
  const toolCount = plugin.tools?.length || 0;
  const triggerCount = plugin.triggers?.length || 0;
  const countLabel = toolCount > 0
    ? `${toolCount} ${t.pluginToolUnit}`
    : triggerCount > 0
      ? `${triggerCount} ${t.pluginTriggerUnit}`
      : null;

  return (
    <article
      className={cn(
        'group relative flex min-w-0 flex-col rounded-card border transition-colors',
        selected
          ? 'border-line-strong bg-card-muted/50'
          : 'border-line bg-card hover:border-line-strong hover:bg-card-muted/25',
      )}
    >
      {selected ? (
        <span
          aria-hidden
          className="absolute bottom-3 left-0 top-3 w-0.5 rounded-full bg-fg-muted"
        />
      ) : null}

      <div className="flex items-start gap-2.5 p-3 pb-2.5">
        <button
          type="button"
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
        >
          <span
            aria-hidden
            className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-sm border border-line bg-card-muted text-fg-muted transition-colors group-hover:text-fg"
          >
            <PluginIcon plugin={plugin} size={15} />
          </span>

          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <strong className="truncate text-sm font-medium text-fg">{plugin.name}</strong>
              <span className="font-mono text-2xs tabular-nums text-fg-faint">v{plugin.version}</span>
              <span className="rounded-sm border border-line px-1.5 py-px font-mono text-3xs text-fg-muted">
                {plugin.kind === 'skill' ? t.pluginSkills : t.pluginToolsets}
              </span>
            </span>
            <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-fg-muted">
              {plugin.description}
            </span>
          </span>
        </button>

        <div className="flex shrink-0 items-center pt-0.5">
          <Switch
            checked={plugin.enabled}
            disabled={plugin.toggleable === false || toggling}
            aria-label={`${t.pluginEnabledLabel}: ${plugin.name}`}
            onCheckedChange={onToggle}
          />
        </div>
      </div>

      <button
        type="button"
        onClick={onSelect}
        className="mt-auto flex items-center gap-2 border-t border-line px-3 py-2 text-left font-mono text-2xs tabular-nums text-fg-faint"
      >
        <span className="inline-flex items-center gap-1.5 text-fg-muted">
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', pluginStatusDotClass(plugin.status))} />
          {pluginStatusLabel(plugin.status, t)}
        </span>

        {countLabel ? (
          <>
            <span aria-hidden>·</span>
            <span className="truncate">{countLabel}</span>
          </>
        ) : null}

        {plugin.configFile ? (
          <span className="ml-auto inline-flex max-w-[48%] items-center gap-1 truncate rounded-sm border border-line bg-card-muted/60 px-1.5 py-px text-3xs text-fg-muted">
            <SlidersHorizontal size={10} className="shrink-0" />
            <span className="truncate">{plugin.configFile}</span>
          </span>
        ) : plugin.author ? (
          <span className="ml-auto max-w-[40%] truncate text-3xs text-fg-faint">{plugin.author}</span>
        ) : null}
      </button>
    </article>
  );
}
