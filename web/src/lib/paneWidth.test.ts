import { describe, expect, it } from 'vitest';
import { DEFAULT_PANE_WIDTH, PANE_MAX_RATIO, PANE_MIN_RATIO, clampPaneWidth } from './paneWidth';

describe('clampPaneWidth', () => {
  it('keeps a width inside the 20%–80% band', () => {
    expect(clampPaneWidth(420, 1000)).toBe(420);
  });

  it('clamps to the ratio bounds', () => {
    expect(clampPaneWidth(50, 1000)).toBe(1000 * PANE_MIN_RATIO);
    expect(clampPaneWidth(2000, 1000)).toBe(1000 * PANE_MAX_RATIO);
  });

  it('falls back to the default when inputs are unusable', () => {
    expect(clampPaneWidth(Number.NaN, 1000)).toBe(DEFAULT_PANE_WIDTH);
    expect(clampPaneWidth(400, 0)).toBe(DEFAULT_PANE_WIDTH);
  });
});
