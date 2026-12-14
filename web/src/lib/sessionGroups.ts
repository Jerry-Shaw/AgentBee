import type { ChatSession } from '../protocol/types';

/**
 * 侧栏分组。只使用**现有真实数据**（`updatedAt`，退化到 `createdAt`，再退化到 `last_time` 换算值），
 * 不引入后端没有的字段。
 *
 * 分组顺序固定为「今天 / 7 天内 / 更早」，组内保持后端（或本地活动）给的顺序——
 * 列表排序的权威仍然是 `sessionStore`，这里只切段、不重排。
 */
export type SessionGroupId = 'today' | 'week' | 'earlier';

export interface SessionGroup {
  id: SessionGroupId;
  sessions: ChatSession[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 会话时间戳：优先 `updatedAt`，其次 `createdAt`，都没有就用 0（归到「更早」）。 */
export function sessionTimestamp(session: ChatSession): number {
  const candidates = [session.updatedAt, session.createdAt];
  for (const value of candidates) {
    if (!value) continue;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function groupSessions(
  sessions: ChatSession[],
  now: number = Date.now(),
): SessionGroup[] {
  const buckets: Record<SessionGroupId, ChatSession[]> = { today: [], week: [], earlier: [] };

  sessions.forEach((session) => {
    const timestamp = sessionTimestamp(session);
    if (!timestamp) {
      buckets.earlier.push(session);
      return;
    }
    if (isSameDay(timestamp, now)) {
      buckets.today.push(session);
      return;
    }
    if (now - timestamp <= 7 * DAY_MS) {
      buckets.week.push(session);
      return;
    }
    buckets.earlier.push(session);
  });

  return (['today', 'week', 'earlier'] as const)
    .map((id) => ({ id, sessions: buckets[id] }))
    .filter((group) => group.sessions.length > 0);
}

function isSameDay(left: number, right: number): boolean {
  const a = new Date(left);
  const b = new Date(right);
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

/** 侧栏行上的时间副标题：今天给时:分，其余给月/日。 */
export function formatSessionTime(value: string, now: number = Date.now()): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const pad = (input: number) => String(input).padStart(2, '0');
  if (isSameDay(timestamp, now)) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}
