import { cn } from '../../lib/cn';
import type { Messages } from '../../core/i18n';

/** 专家状态 → 圆点颜色。状态色只表示状态，不做装饰。 */
export function statusDotClass(status: string): string {
  if (status === 'loading') return 'bg-state-running';
  if (status === 'error') return 'bg-state-error';
  if (status === 'stopped') return 'bg-state-needs';
  return 'bg-state-done';
}

export function statusLabel(status: string, t: Messages): string {
  if (status === 'loading') return t.subAgentRunning;
  if (status === 'error') return t.subAgentError;
  if (status === 'stopped') return t.subAgentStopped;
  return t.subAgentCompleted;
}

/** 头像里的首字母：中文取第一个字，英文取首字母大写。 */
export function agentInitial(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() || '?';
}

export function AgentAvatar({ name, status }: { name: string; status: string }) {
  return (
    <span
      aria-hidden
      className="relative grid size-6 shrink-0 place-items-center rounded-full bg-card-active text-3xs font-medium text-fg"
    >
      {agentInitial(name)}
      <i className={cn('absolute -bottom-px -right-px size-2 rounded-full border-2 border-card', statusDotClass(status))} />
    </span>
  );
}
