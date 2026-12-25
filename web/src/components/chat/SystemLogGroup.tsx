import { useState } from 'react';
import { ChevronRight, Terminal } from 'lucide-react';
import type { ChatMessage } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';

/**
 * 固定在会话区顶部的系统事件条（不随聊天消息滚动）。
 *
 * 收起态为单行摘要「系统 N 条事件 · 最新内容」，展开后按时间倒序展示（最新在最上）。
 * 日志本身没有 messageId，不参与历史删除。
 */
export function SystemLogGroup({ messages }: { messages: ChatMessage[] }) {
  const t = useLabels();
  const [open, setOpen] = useState(false);

  if (!messages.length) return null;

  const total = messages.length;
  const countLabel = total === 1 ? t.event : t.events;
  const latestMessage = messages[total - 1];
  const latest = latestMessage?.content?.replace(/\s+/g, ' ').trim() || '';
  const latestTime = latestMessage?.time || '';
  const title = `${t.roleSystem} ${total} ${countLabel}`;
  const ordered = open ? [...messages].reverse() : [];

  return (
    <section
      aria-label={title}
      className="shrink-0 border-b border-line bg-card-muted/35"
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex h-8 w-full min-w-0 items-center px-3 text-left transition-colors hover:bg-card-muted/70 max-[820px]:min-h-9 max-[820px]:px-2.5"
      >
        <div className="mx-auto flex w-full min-w-0 max-w-[46rem] items-center gap-2">
          <Terminal size={13} className="shrink-0 text-fg-faint" />
          <span className="shrink-0 text-2xs text-fg-muted">{title}</span>
          {latest ? (
            <span
              className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-faint"
              title={latest}
            >
              · {latest}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {latestTime ? (
            <span className="hidden shrink-0 font-mono text-3xs tabular-nums text-fg-faint/70 sm:inline">
              {latestTime}
            </span>
          ) : null}
          <ChevronRight
            size={13}
            aria-hidden
            className={cn('shrink-0 text-fg-faint transition-transform', open && 'rotate-90')}
          />
        </div>
      </button>
      {open ? (
        <div className="border-t border-line/60 px-3 py-1.5 max-[820px]:px-2.5">
          <ul className="mx-auto grid max-h-40 w-full max-w-[46rem] gap-1.5 overflow-y-auto overscroll-contain py-0.5">
            {ordered.map((message) => (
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
        </div>
      ) : null}
    </section>
  );
}
