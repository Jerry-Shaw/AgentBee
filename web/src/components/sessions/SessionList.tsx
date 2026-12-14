import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import type { ChatSession } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { formatSessionTime, groupSessions, type SessionGroupId } from '../../lib/sessionGroups';
import { useLabels } from '../../lib/useLabels';

/**
 * 会话列表。
 *
 * 状态点只用**真实数据**：`streamingSessionIds`（有并发流式输出的会话）。
 * 不画「未读 / 有 PR / 分支」这类后端不存在的标记。
 */
const GROUP_LABEL_KEY: Record<SessionGroupId, 'groupToday' | 'groupWeek' | 'groupEarlier'> = {
  today: 'groupToday',
  week: 'groupWeek',
  earlier: 'groupEarlier',
};

interface SessionListProps {
  sessions: ChatSession[];
  activeSessionId: string;
  streamingSessionIds: string[];
  /** 移动端（抽屉里）：行高 44，操作常驻可见、热区 44。 */
  mobile?: boolean;
  disabled?: boolean;
  onSelect: (sessionId: string) => void;
  onRename: (sessionId: string, title: string) => void;
  onRequestDelete: (sessionId: string) => void;
}

export function SessionList({
  sessions,
  activeSessionId,
  streamingSessionIds,
  mobile = false,
  disabled = false,
  onSelect,
  onRename,
  onRequestDelete,
}: SessionListProps) {
  const t = useLabels();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  /**
   * Esc 取消后，输入框可能还会收到一次 blur（焦点被移走 / 元素卸载）。
   * 没有这个守卫，`onBlur` 会把用户刚放弃的草稿当成提交写回去。
   */
  const cancellingRef = useRef(false);
  const groups = useMemo(() => groupSessions(sessions), [sessions]);
  const streaming = useMemo(() => new Set(streamingSessionIds), [streamingSessionIds]);

  const startRename = useCallback((session: ChatSession) => {
    cancellingRef.current = false;
    setEditingId(session.id);
    setDraft(session.title);
  }, []);

  const commitRename = useCallback((sessionId: string) => {
    if (cancellingRef.current) {
      cancellingRef.current = false;
      return;
    }
    const title = draft.trim();
    setEditingId(null);
    if (title) onRename(sessionId, title);
  }, [draft, onRename]);

  const onEditKeyDown = (event: KeyboardEvent<HTMLInputElement>, sessionId: string) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename(sessionId);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancellingRef.current = true;
      setEditingId(null);
    }
  };

  const hitSize = mobile ? 'size-11' : 'size-6';

  if (!sessions.length) {
    return (
      <p className="px-3 py-6 text-xs leading-relaxed text-fg-faint">{t.sessionListEmpty}</p>
    );
  }

  return (
    <div className="flex flex-col gap-3 px-1.5 pb-2">
      {groups.map((group) => (
        <section key={group.id}>
          <h3 className="px-2 pb-1 text-3xs font-medium uppercase tracking-[0.08em] text-fg-faint">
            {t[GROUP_LABEL_KEY[group.id]]}
          </h3>
          <ul className="flex flex-col gap-px">
            {group.sessions.map((session) => {
              const active = session.id === activeSessionId;
              const editing = editingId === session.id;
              return (
                <li key={session.id}>
                  <div
                    className={cn(
                      'group relative flex items-stretch rounded-sm transition-colors',
                      active ? 'bg-card-muted' : 'hover:bg-card-muted/60',
                      mobile ? 'min-h-11' : 'min-h-8',
                    )}
                  >
                    {active ? (
                      <span
                        aria-hidden
                        className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-fg-muted"
                      />
                    ) : null}
                    {editing ? (
                      <input
                        autoFocus
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        onBlur={() => commitRename(session.id)}
                        onKeyDown={(event) => onEditKeyDown(event, session.id)}
                        aria-label={t.renameSessionHint}
                        className="m-1 min-w-0 flex-1 rounded-sm border border-line-strong bg-card px-2 text-md text-fg outline-none max-[820px]:text-lg"
                      />
                    ) : (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => onSelect(session.id)}
                        onDoubleClick={() => startRename(session)}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left"
                        title={session.title}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            streaming.has(session.id) ? 'bg-state-running' : 'bg-transparent',
                          )}
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className={cn('truncate text-sm', active ? 'text-fg' : 'text-fg-muted')}>
                            {session.title}
                          </span>
                          <span className="truncate font-mono text-2xs tabular-nums text-fg-faint">
                            {formatSessionTime(session.updatedAt || session.createdAt)}
                          </span>
                        </span>
                      </button>
                    )}
                    {!editing ? (
                      <span
                        className={cn(
                          'flex items-center gap-0.5 pr-1',
                          // 桌面端 hover / 聚焦才出现；移动端常驻（触屏没有 hover）。
                          mobile ? 'opacity-100' : 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => startRename(session)}
                          aria-label={t.renameSession}
                          title={t.renameSession}
                          className={cn(
                            'inline-flex items-center justify-center rounded-sm text-fg-faint hover:bg-card-active hover:text-fg',
                            hitSize,
                          )}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => onRequestDelete(session.id)}
                          aria-label={t.deleteSession}
                          title={t.deleteSession}
                          className={cn(
                            'inline-flex items-center justify-center rounded-sm text-fg-faint hover:bg-card-active hover:text-[var(--state-error)]',
                            hitSize,
                          )}
                        >
                          <Trash2 size={13} />
                        </button>
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
