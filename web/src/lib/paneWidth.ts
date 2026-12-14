/**
 * 右侧工作区卡片的宽度。
 *
 * 规则（与旧版一致，只是从 ref 改成了可单测的纯函数）：
 * - 比例边界 20%–80%，按**主卡片 + 分隔条 + 面板**这一行的实际宽度算；
 * - 宽度持久化到 `agentbee.subAgentPaneWidth`，下次打开还是这个宽度；
 * - 存储不可用 / 值坏掉时退回默认 420px。
 */
export const PANE_MIN_RATIO = 0.2;
export const PANE_MAX_RATIO = 0.8;
export const PANE_WIDTH_STORAGE_KEY = 'agentbee.subAgentPaneWidth';
export const DEFAULT_PANE_WIDTH = 420;

export function clampPaneWidth(width: number, rowWidth: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(rowWidth) || rowWidth <= 0) {
    return DEFAULT_PANE_WIDTH;
  }
  const min = rowWidth * PANE_MIN_RATIO;
  const max = rowWidth * PANE_MAX_RATIO;
  return Math.max(min, Math.min(width, max));
}

export function readPaneWidth(): number {
  try {
    const saved = Number(localStorage.getItem(PANE_WIDTH_STORAGE_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : DEFAULT_PANE_WIDTH;
  } catch {
    return DEFAULT_PANE_WIDTH;
  }
}

export function persistPaneWidth(width: number): void {
  try {
    localStorage.setItem(PANE_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // 存储不可用时本会话仍然生效。
  }
}
