import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { Bot, FileText, Trash2, X } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { clampPaneWidth, persistPaneWidth, readPaneWidth } from '../../lib/paneWidth';
import { useLabels } from '../../lib/useLabels';
import { useSubAgentSummaries } from '../../lib/useSubAgentSummaries';
import { Button } from '../ui/button';
import { FilePreviewPanel } from './FilePreviewPanel';
import { PaneCard } from './PaneCard';
import { PaneResizer } from './PaneResizer';
import { SubAgentPanel } from './SubAgentPanel';
import { statusLabel } from './status';
import { PluginDetailPanel } from '../plugins/PluginDetailPanel';
import { pluginStatus } from '../../core/pluginStore';
import { PluginIcon, pluginStatusLabel } from '../plugins/pluginMeta';
import type { AppView } from '../layout/Topbar';

/**
 * 桌面右侧工作区。
 *
 * 聊天视图下承接专家会话或文件预览；插件视图下承接插件详情（概览/工具/配置/文档）。
 * 同一时刻只显示一张卡片、一个静态标题条，与主卡片共用 6px gutter 与 20%–80% 拖拽调宽。
 */
export function WorkspacePane({ view }: { view: AppView }) {
  const t = useLabels();
  const { controller, plugins: pluginStore } = getAppStores();

  const selectedAgent = useStore(controller.store, (state) => state.selectedSubAgentName);
  const file = useStore(controller.store, (state) => state.previewFile);
  const plugins = useStore(pluginStore.store, (state) => state.plugins);
  const selectedPluginId = useStore(pluginStore.store, (state) => state.selectedPluginId);
  const agents = useSubAgentSummaries();

  const selectedPlugin = view === 'plugins'
    ? (plugins.find((item) => item.id === selectedPluginId) || null)
    : null;

  const [width, setWidth] = useState(readPaneWidth);
  const asideRef = useRef<HTMLElement>(null);

  const clampToRow = useCallback((next: number) => {
    const rowWidth = asideRef.current?.parentElement?.clientWidth || window.innerWidth;
    return clampPaneWidth(next, rowWidth);
  }, []);

  // 打开面板 / 切换内容时把宽度收进合法区间（窄窗口下不把主区挤没）。
  useLayoutEffect(() => {
    setWidth((current) => clampToRow(current));
  }, [clampToRow, selectedAgent, file, selectedPlugin]);

  useEffect(() => {
    const onWindowResize = () => setWidth((current) => clampToRow(current));
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [clampToRow]);

  if (selectedPlugin) {
    return (
      <>
        <PaneResizer
          value={width}
          label={t.resizePluginPanel}
          onResize={setWidth}
          onCommit={(next) => persistPaneWidth(clampToRow(next))}
        />
        <PaneCard
          ref={asideRef}
          style={{ width }}
          className="shrink-0"
          icon={<PluginIcon plugin={selectedPlugin} size={14} />}
          title={selectedPlugin.name}
          subtitle={`v${selectedPlugin.version} · ${pluginStatusLabel(pluginStatus(selectedPlugin), t)}`}
          actions={
            <Button
              size="icon"
              variant="ghost"
              aria-label={t.closePluginDetail}
              title={t.closePluginDetail}
              onClick={() => pluginStore.closePluginDetail()}
            >
              <X size={14} />
            </Button>
          }
        >
          <PluginDetailPanel plugin={selectedPlugin} />
        </PaneCard>
      </>
    );
  }

  if (view !== 'chat' || (!selectedAgent && !file)) return null;

  const agent = agents.find((item) => item.name === selectedAgent) || null;
  const subtitle = agent
    ? `${statusLabel(agent.status, t)} · ${agent.count} ${t.items}`
    : file?.mimeType || '';

  return (
    <>
      <PaneResizer
        value={width}
        label={file ? t.resizePreviewPanel : t.resizeSubAgentPanel}
        onResize={setWidth}
        onCommit={(next) => persistPaneWidth(clampToRow(next))}
      />
      <PaneCard
        ref={asideRef}
        style={{ width }}
        className="shrink-0"
        icon={file ? <FileText size={14} /> : <Bot size={14} />}
        title={file ? file.name : (selectedAgent as string)}
        subtitle={subtitle}
        actions={
          <>
            {agent && !file ? (
              <Button
                size="icon"
                variant="ghost"
                aria-label={t.deleteSubAgent}
                title={t.deleteSubAgent}
                className="hover:text-[var(--state-error)]"
                onClick={() => controller.deleteSubAgent(agent.name)}
              >
                <Trash2 size={13} />
              </Button>
            ) : null}
            <Button
              size="icon"
              variant="ghost"
              aria-label={file ? t.closePreview : t.closeSubAgent}
              title={file ? t.closePreview : t.closeSubAgent}
              onClick={() => {
                if (file) controller.closeFilePreview();
                else controller.closeSubAgentPanel();
              }}
            >
              <X size={14} />
            </Button>
          </>
        }
      >
        {file ? <FilePreviewPanel file={file} /> : <SubAgentPanel agentName={selectedAgent as string} />}
      </PaneCard>
    </>
  );
}
