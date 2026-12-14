import { describe, expect, it } from 'vitest';
import type { ChatSession } from '../protocol/types';
import { formatSessionTime, groupSessions, sessionTimestamp } from './sessionGroups';

function session(id: string, updatedAt: string, createdAt = updatedAt): ChatSession {
  return { id, title: id, createdAt, updatedAt, messages: [] };
}

// 固定「现在」：2026-09-14 15:00 本地时间。
const NOW = new Date(2026, 8, 14, 15, 0, 0).getTime();
const iso = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();

describe('groupSessions', () => {
  it('splits sessions into today / within 7 days / earlier', () => {
    const groups = groupSessions([
      session('today', iso(2026, 9, 14, 9)),
      session('yesterday', iso(2026, 9, 13, 9)),
      session('last-week', iso(2026, 9, 2, 9)),
    ], NOW);

    expect(groups.map((group) => group.id)).toEqual(['today', 'week', 'earlier']);
    expect(groups[0].sessions.map((item) => item.id)).toEqual(['today']);
    expect(groups[1].sessions.map((item) => item.id)).toEqual(['yesterday']);
    expect(groups[2].sessions.map((item) => item.id)).toEqual(['last-week']);
  });

  it('keeps the incoming order inside a group (no re-sorting)', () => {
    const groups = groupSessions([
      session('b', iso(2026, 9, 14, 8)),
      session('a', iso(2026, 9, 14, 14)),
    ], NOW);

    // 顺序权威在 sessionStore（后端数组 / 本地活动），这里只切段。
    expect(groups[0].sessions.map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('drops empty groups and falls back to earlier for unparseable timestamps', () => {
    const groups = groupSessions([
      session('no-time', ''),
      session('today', iso(2026, 9, 14)),
    ], NOW);

    expect(groups.map((group) => group.id)).toEqual(['today', 'earlier']);
    expect(groups[1].sessions[0].id).toBe('no-time');
  });
});

describe('sessionTimestamp', () => {
  it('prefers updatedAt and falls back to createdAt', () => {
    expect(sessionTimestamp(session('s', iso(2026, 9, 14), iso(2026, 9, 10))))
      .toBe(Date.parse(iso(2026, 9, 14)));
    expect(sessionTimestamp(session('s', '', iso(2026, 9, 10))))
      .toBe(Date.parse(iso(2026, 9, 10)));
    expect(sessionTimestamp(session('s', '', ''))).toBe(0);
  });
});

describe('formatSessionTime', () => {
  it('shows clock time for today and month/day otherwise', () => {
    expect(formatSessionTime(iso(2026, 9, 14, 9), NOW)).toBe('09:00');
    expect(formatSessionTime(iso(2026, 8, 3, 9), NOW)).toBe('08/03');
  });

  it('returns an empty string for unusable values', () => {
    expect(formatSessionTime('', NOW)).toBe('');
    expect(formatSessionTime('not-a-date', NOW)).toBe('');
  });
});
