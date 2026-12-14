import { useStore } from 'zustand';
import { Trash2, UsersRound } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { useSubAgentSummaries } from '../../lib/useSubAgentSummaries';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { statusDotClass, statusLabel } from './status';

/**
 * 桌面顶栏的专家入口。
 *
 * **没有专家时调用方不渲染这个按钮**（连 0 都不显示）——一个点开是空的入口
 * 比没有入口更糟。名单与计数全部来自真实数据（见 lib/subAgents）。
 */
export function SubAgentMenu() {
  const t = useLabels();
  const { controller } = getAppStores();
  const agents = useSubAgentSummaries();
  const selected = useStore(controller.store, (state) => state.selectedSubAgentName);

  if (!agents.length) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className={cn('gap-1', selected && 'text-fg')}
          aria-label={t.subAgents}
          title={t.subAgents}
        >
          <UsersRound size={14} />
          <span className="font-mono text-2xs tabular-nums">{agents.length}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[268px]">
        <DropdownMenuLabel>{t.subAgents}</DropdownMenuLabel>
        {agents.map((agent) => (
          <div
            key={agent.name}
            className="flex items-center gap-1 rounded-sm pr-1 hover:bg-card-muted"
          >
            <DropdownMenuItem
              className="min-w-0 flex-1 gap-2 bg-transparent data-[highlighted]:bg-transparent"
              onSelect={() => controller.selectSubAgent(agent.name)}
            >
              <span
                aria-hidden
                className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(agent.status))}
              />
              <span className="min-w-0 flex-1 truncate text-xs text-fg" title={agent.name}>
                {agent.name}
              </span>
              <span className="shrink-0 font-mono text-3xs tabular-nums text-fg-faint">
                {statusLabel(agent.status, t)} · {agent.count} {t.items}
              </span>
            </DropdownMenuItem>
            <button
              type="button"
              aria-label={`${t.deleteSubAgent}: ${agent.name}`}
              title={t.deleteSubAgent}
              onClick={() => controller.deleteSubAgent(agent.name)}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-[color-mix(in_srgb,var(--state-error)_14%,transparent)] hover:text-[var(--state-error)]"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
