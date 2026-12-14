import {
  Blocks,
  BookOpen,
  Compass,
  Database,
  FileSpreadsheet,
  Globe,
  Image,
  Sparkles,
  Terminal,
  UsersRound,
  Wrench,
} from 'lucide-react';
import type { PluginItem, PluginStatus } from '../../protocol/types';
import type { Messages } from '../../core/i18n';

/** 单色图标映射：只靠图标形区分插件类型，不引入多余彩色块（Orca 纪律）。 */
export function PluginIcon({ plugin, size = 15 }: { plugin: PluginItem; size?: number }) {
  const key = plugin.name.toLowerCase();
  if (key === 'system') return <Terminal size={size} />;
  if (key === 'memory') return <Database size={size} />;
  if (key === 'browser') return <Compass size={size} />;
  if (key === 'imagemaker') return <Image size={size} />;
  if (key === 'collaborator') return <UsersRound size={size} />;
  if (key === 'httpfetcher') return <Globe size={size} />;
  if (key === 'officesuite') return <FileSpreadsheet size={size} />;
  if (key === 'skillcreator') return <Sparkles size={size} />;
  if (plugin.kind === 'skill') return <BookOpen size={size} />;
  if (plugin.kind === 'toolset') return <Wrench size={size} />;
  return <Blocks size={size} />;
}

export function pluginStatusDotClass(status: PluginStatus): string {
  switch (status) {
    case 'active':
      return 'bg-state-done';
    case 'needs_config':
      return 'bg-state-needs';
    case 'error':
      return 'bg-state-error';
    case 'disabled':
    default:
      return 'bg-fg-faint';
  }
}

export function pluginStatusLabel(status: PluginStatus, t: Messages): string {
  switch (status) {
    case 'active':
      return t.pluginStatusActive;
    case 'needs_config':
      return t.pluginStatusNeedsConfig;
    case 'error':
      return t.pluginStatusError;
    case 'disabled':
    default:
      return t.pluginStatusDisabled;
  }
}
