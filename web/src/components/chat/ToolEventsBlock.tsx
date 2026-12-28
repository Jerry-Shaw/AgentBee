import { useMemo, useRef, useState } from 'react';
import { Trash2, Wrench } from 'lucide-react';
import type { ToolEvent } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { useLabels } from '../../lib/useLabels';
import { FoldBlock } from './FoldBlock';

/**
 * 工具调用 / 结果。视觉是一条折叠行，展开后按「一轮调用 + 它的结果」成对列出。
 *
 * 配对规则（原样搬自旧实现，别简化）：
 * 先按协议里的 `callId` 精确配对，再退回同名、同顺序的启发式；
 * 剩下的孤立结果单独成轮。只有 `isRemoteHistory` 且带 `memoryCreateId` 的记录能删。
 */
interface ToolEventsBlockProps {
  events: ToolEvent[];
  /** 整条消息自己的 create_id：同一记录不重复给删除按钮。 */
  contentCreateId?: number;
  allowDelete?: boolean;
  deleteDisabled?: boolean;
  onDeleteMemory?: (createId: number) => void;
}

interface ToolRound {
  key: string;
  call?: ToolEvent;
  result?: ToolEvent;
}


export function ToolEventsBlock({
  events,
  contentCreateId,
  allowDelete = false,
  deleteDisabled = false,
  onDeleteMemory,
}: ToolEventsBlockProps) {
  const t = useLabels();

  const rounds = useMemo<ToolRound[]>(() => {
    const flat = events.flatMap((event) => (event.calls?.length ? event.calls : [event]));
    const calls = flat.filter((event) => event.kind === 'tool_calls');
    const results = flat.filter((event) => event.kind === 'tool_result');
    // Jerry (95620e6): 配对行 key 去掉数组 index 后缀以稳定展开态；仅在 ID 重复时追加序号避免冲突。
    const seenCallIds = new Map<string, number>();
    const paired: ToolRound[] = calls.map((call) => {
      const count = seenCallIds.get(call.id) ?? 0;
      seenCallIds.set(call.id, count + 1);
      return { key: count ? `call-${call.id}-${count}` : `call-${call.id}`, call };
    });
    const used = new Set<ToolEvent>();

    for (const round of paired) {
      if (!round.call?.callId) continue;
      const result = results.find((item) => !used.has(item) && item.callId === round.call!.callId);
      if (result) {
        round.result = result;
        used.add(result);
      }
    }

    for (const round of paired) {
      if (round.result) continue;
      const call = round.call!;
      const compatible = (result: ToolEvent) => !used.has(result)
        && !(call.callId && result.callId && call.callId !== result.callId);
      const result = results.find((item) => compatible(item) && Boolean(call.name) && item.name === call.name)
        || results.find((item) => compatible(item) && (!call.name || !item.name));
      if (result) {
        round.result = result;
        used.add(result);
      }
    }

    const seenResultIds = new Map<string, number>();
    results.forEach((result) => {
      if (!used.has(result)) {
        const count = seenResultIds.get(result.id) ?? 0;
        seenResultIds.set(result.id, count + 1);
        paired.push({ key: count ? `result-${result.id}-${count}` : `result-${result.id}`, result });
      }
    });
    return paired;
  }, [events]);

  const summary = useMemo(() => {
    const count = rounds.reduce((total, round) => total + (round.call?.callCount ?? 1), 0);
    const names = Array.from(new Set(rounds.flatMap((round) => {
      const event = round.call || round.result;
      return event?.names?.length ? event.names : [event?.name || ''];
    }).filter(Boolean)));
    const label = t.executedTools.replace('{count}', String(count));
    return names.length ? `${label} · ${names.join(', ')}` : label;
  }, [rounds, t.executedTools]);

  const recordIds = (round: ToolRound): number[] => [...new Set(
    [round.call?.memoryCreateId, round.result?.memoryCreateId]
      .filter((id): id is number => typeof id === 'number' && id > 0 && id !== contentCreateId),
  )];

  const roundName = (round: ToolRound) => (
    round.call?.name || round.result?.name || t.toolEvent
  );

  return (
    <FoldBlock icon={<Wrench size={14} />} title={summary} className="py-1">
      <ul className="grid min-w-0 grid-cols-1 gap-1 py-1">
        {rounds.map((round) => {
          const failed = round.result?.ok === false || round.call?.ok === false;
          const ids = recordIds(round);
          return (
            <ToolRoundRow
              key={round.key}
              round={round}
              failed={failed}
              name={roundName(round)}
              canDelete={allowDelete && ids.length > 0}
              deleteDisabled={deleteDisabled}
              onDelete={() => ids.forEach((id) => onDeleteMemory?.(id))}
            />
          );
        })}
      </ul>
    </FoldBlock>
  );
}

interface ToolRoundRowProps {
  round: ToolRound;
  failed: boolean;
  name: string;
  canDelete: boolean;
  deleteDisabled: boolean;
  onDelete: () => void;
}

function ToolRoundRow({
  round,
  failed,
  name,
  canDelete,
  deleteDisabled,
  onDelete,
}: ToolRoundRowProps) {
  const t = useLabels();
  const [open, setOpen] = useState(false);
  const time = round.call?.time || round.result?.time || '';

  return (
    <li className={cn('min-w-0 border-t border-line/60 first:border-t-0 first:pt-0')}>
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm px-1 text-left transition-colors hover:bg-card-muted"
          title={name}
        >
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              failed ? 'bg-state-error' : round.result ? 'bg-state-done' : 'bg-state-running',
            )}
          />
          <span className="min-w-0 truncate text-xs text-fg-muted">{name}</span>
          {failed ? <span className="shrink-0 text-3xs text-[var(--state-error)]">{t.failed}</span> : null}
          {time ? (
            <span className="ml-auto shrink-0 font-mono text-3xs tabular-nums text-fg-faint">{time}</span>
          ) : null}
        </button>
        {canDelete ? (
          <button
            type="button"
            onClick={onDelete}
            disabled={deleteDisabled}
            aria-label={`${t.deleteMemoryRecord} · ${name}`}
            title={t.deleteMemoryRecord}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-card-active hover:text-[var(--state-error)] disabled:opacity-40"
          >
            <Trash2 size={13} />
          </button>
        ) : (
          <span aria-hidden="true" className="size-7 shrink-0" />
        )}
      </div>

      {open ? (
        <div className="grid min-w-0 grid-cols-1 gap-2 border-l border-line-strong py-1 pl-3">
          {round.call ? (
            <div className="grid min-w-0 grid-cols-1 gap-1">
              <span className="text-3xs text-fg-faint">{t.toolCalls}</span>
              <pre className="max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-line bg-card-muted p-2 font-mono text-3xs leading-relaxed text-fg-muted">
                {round.call.data}
              </pre>
            </div>
          ) : null}
          {round.result ? (
            <div className="grid min-w-0 grid-cols-1 gap-1">
              <span className="text-3xs text-fg-faint">{t.toolResults}</span>
              <pre className="max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-line bg-card-muted p-2 font-mono text-3xs leading-relaxed text-fg-muted">
                {round.result.data}
              </pre>
            </div>
          ) : (
            <p className="text-3xs text-fg-faint">{t.toolResultPending}</p>
          )}
        </div>
      ) : null}
    </li>
  );
}
