import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { ChevronLeft, Trash2 } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { useSubAgentSummaries } from '../../lib/useSubAgentSummaries';
import { Sheet, SheetContent } from '../ui/sheet';
import { AgentAvatar, statusLabel } from './status';
import { SubAgentPanel } from './SubAgentPanel';

/**
 * 移动端专家抽屉。
 *
 * 两层：名单 → 某个专家的会话。第二层用「返回」回到名单，而不是再叠一个抽屉——
 * 手机上两个 Sheet 叠在一起，返回手势和焦点都会打架。
 */
export function SubAgentDrawer({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useLabels();
  const { controller } = getAppStores();
  const agents = useSubAgentSummaries();
  const selected = useStore(controller.store, (state) => state.selectedSubAgentName);
  const [screen, setScreen] = useState<'list' | 'panel'>('list');

  // 打开时按当前选择决定落在名单还是会话；选中态变化（点了某个专家）也跟着切，
  // 否则抽屉在「已选专家」的状态下打开会看到名单，返回键反而容易点乱。
  useEffect(() => {
    if (!open) return;
    setScreen(selected ? 'panel' : 'list');
  }, [open, selected]);

  const showingPanel = screen === 'panel' && Boolean(selected);

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) controller.closeSubAgentPanel();
      }}
    >
      <SheetContent
        side="right"
        title={showingPanel ? (selected as string) : t.subAgents}
        action={
          showingPanel ? (
            <button
              type="button"
              aria-label={t.deleteSubAgent}
              title={t.deleteSubAgent}
              onClick={() => {
                if (!selected) return;
                controller.deleteSubAgent(selected);
                setScreen('list');
              }}
              className="inline-flex size-11 items-center justify-center rounded-sm text-fg-muted hover:bg-[color-mix(in_srgb,var(--state-error)_14%,transparent)] hover:text-[var(--state-error)]"
            >
              <Trash2 size={16} />
            </button>
          ) : null
        }
      >
      {showingPanel ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex h-11 shrink-0 items-center border-b border-line px-1.5">
            <button
              type="button"
              onClick={() => {
                setScreen('list');
                controller.closeSubAgentPanel();
              }}
              className="inline-flex h-11 items-center gap-1 rounded-sm px-2 text-xs text-fg-muted hover:text-fg"
            >
              <ChevronLeft size={16} />
              {t.backToExperts}
            </button>
          </div>
          <SubAgentPanel agentName={selected as string} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {agents.length ? (
            <ul className="grid gap-0.5">
              {agents.map((agent) => (
                <li key={agent.name} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      controller.selectSubAgent(agent.name);
                      setScreen('panel');
                    }}
                    className={cn(
                      'flex h-11 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left',
                      'hover:bg-card-muted',
                      selected === agent.name && 'bg-card-muted',
                    )}
                  >
                    <AgentAvatar name={agent.name} status={agent.status} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-fg">{agent.name}</span>
                      <span className="block truncate font-mono text-3xs tabular-nums text-fg-faint">
                        {statusLabel(agent.status, t)} · {agent.count} {t.items}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`${t.deleteSubAgent}: ${agent.name}`}
                    title={t.deleteSubAgent}
                    onClick={() => controller.deleteSubAgent(agent.name)}
                    className="inline-flex size-11 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-card-muted hover:text-[var(--state-error)]"
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 py-8 text-center text-xs text-fg-faint">{t.noMessages}</p>
          )}
        </div>
      )}
      </SheetContent>
    </Sheet>
  );
}
