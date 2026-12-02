import { describe, expect, it } from 'vitest';
import { historyPrecedesBlock, unmatchedBlockPlacement } from './historyPlacement';

const noAnchor = () => false;
const time = (hour: number) => `2026-12-02 ${String(hour).padStart(2, '0')}:00:00`;

describe('unmatched history placement', () => {
  it('puts stale local turns before newer history, after an older page', () => {
    const block = unmatchedBlockPlacement([
      { role: 'user', time: time(10) },
      { role: 'assistant', time: time(11) },
    ], 0, noAnchor);
    expect(block.end).toBe(2);
    expect(historyPrecedesBlock(time(9), block)).toBe(true);
    expect(historyPrecedesBlock(time(12), block)).toBe(false);
    // Do not insert history between user and assistant even if their times straddle it.
    expect(historyPrecedesBlock('2026-12-02 10:30:00', block)).toBe(false);
  });

  it('keeps an active user/loading turn after history despite client clock skew', () => {
    const block = unmatchedBlockPlacement([
      { role: 'user', time: time(8) },
      { role: 'assistant', time: time(8), status: 'loading' },
    ], 0, noAnchor);
    expect(block.live).toBe(true);
    expect(block.end).toBe(2);
    expect(historyPrecedesBlock(time(12), block)).toBe(true);
  });

  it('starts a separate block at the next user turn', () => {
    const nodes = [
      { role: 'user', time: time(8) },
      { role: 'assistant', time: time(9) },
      { role: 'user', time: time(10) },
      { role: 'assistant', status: 'loading' },
    ];
    expect(unmatchedBlockPlacement(nodes, 0, noAnchor)).toMatchObject({ end: 2, live: false });
    expect(unmatchedBlockPlacement(nodes, 2, noAnchor)).toMatchObject({ end: 4, live: true });
  });

  it('never consumes identity anchors, leaving partial remainder handling to the caller', () => {
    const nodes = [
      { role: 'user', time: time(8) },
      { role: 'assistant', status: 'loading' },
    ];
    expect(unmatchedBlockPlacement(nodes, 0, index => index === 1).end).toBe(1);
  });

  it('falls back conservatively for unknown timestamps', () => {
    const block = unmatchedBlockPlacement([{ role: 'user', time: 'invalid' }], 0, noAnchor);
    expect(block.time).toBeNull();
    expect(historyPrecedesBlock(time(12), block)).toBe(true);
  });
});
