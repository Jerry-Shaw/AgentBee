import { Terminal } from 'lucide-react';
import type { ChatMessage } from '../../protocol/types';
import { useLabels } from '../../lib/useLabels';
import { FoldBlock } from './FoldBlock';

/**
 * 连续系统日志折叠成一条。
 *
 * 摘要形如「系统 3 条事件 · 最后一条内容」，展开后逐条列出内容 + mono 时间。
 * 日志本身没有 messageId，不参与历史删除。
 */
export function SystemLogGroup({ messages }: { messages: ChatMessage[] }) {
  const t = useLabels();
  const total = messages.length;
  const countLabel = total === 1 ? t.event : t.events;
  const latest = messages[total - 1]?.content?.replace(/\s+/g, ' ').trim() || '';
  const summary = latest
    ? `${t.roleSystem} ${total} ${countLabel} · ${latest}`
    : `${t.roleSystem} ${total} ${countLabel}`;

  return (
    <div className="py-1">
      <FoldBlock icon={<Terminal size={14} />} title={summary}>
        <ul className="grid gap-1.5 py-1">
          {messages.map((message) => (
            <li key={message.id} className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-xs text-fg-muted">
                {message.content}
              </span>
              {message.time ? (
                <span className="shrink-0 font-mono text-3xs tabular-nums text-fg-faint">
                  {message.time}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </FoldBlock>
    </div>
  );
}
