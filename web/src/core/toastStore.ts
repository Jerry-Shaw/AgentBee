import { createStore } from 'zustand/vanilla';

/**
 * 操作结果提示（删除 / 重命名这类一次性动作的「成功 / 失败」反馈）。
 * **框架无关**：不 import vue / react。
 *
 * 刻意**不复用确认框**：那是需要用户决策的模态，拿来播报结果就得每次多点一下。
 * 这里做成自动消失的轻提示——成功的看一眼就走，失败的停留久一些并且可以手动关。
 */
export type ToastTone = 'success' | 'error' | 'info';

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

export interface ToastState {
  toasts: ToastItem[];
}

/** 各语气的默认停留时长（毫秒）；0 表示不自动关闭。 */
const DURATION_BY_TONE: Record<ToastTone, number> = {
  success: 2600,
  info: 3400,
  error: 6000,
};

/** 同屏最多几条，超了挤掉最旧的。 */
const MAX_TOASTS = 3;

let toastSeq = 0;

export const toastStore = createStore<ToastState>(() => ({ toasts: [] }));

/** 定时器不进 store：它不该触发重渲染，也不是可序列化状态。 */
const timers = new Map<string, number>();

function clearTimer(id: string) {
  const timer = timers.get(id);
  if (timer === undefined) return;
  window.clearTimeout(timer);
  timers.delete(id);
}

export function dismissToast(id: string) {
  clearTimer(id);
  toastStore.setState((state) => ({
    toasts: state.toasts.filter((toast) => toast.id !== id),
  }));
}

/**
 * 弹一条结果提示，返回它的 id。
 *
 * 空文案直接忽略：调用方经常把「后端返回的 error」拼进消息里，
 * 失败路径上偶尔取不到文本，这时不该弹一个空壳。
 */
export function pushToast(message: string, tone: ToastTone = 'success'): string | null {
  const text = (message || '').trim();
  if (!text) return null;

  toastSeq += 1;
  const id = `toast-${toastSeq}`;
  const next = [...toastStore.getState().toasts, { id, message: text, tone }];

  // 挤掉最旧的：定时器一并清掉，否则它到点还会去 dismiss 一个已经不存在的 id。
  while (next.length > MAX_TOASTS) {
    const dropped = next.shift();
    if (dropped) clearTimer(dropped.id);
  }
  toastStore.setState({ toasts: next });

  const duration = DURATION_BY_TONE[tone];
  if (duration > 0) {
    timers.set(id, window.setTimeout(() => dismissToast(id), duration));
  }

  return id;
}

export function clearToasts() {
  timers.forEach((timer) => window.clearTimeout(timer));
  timers.clear();
  toastStore.setState({ toasts: [] });
}

/** 测试 / 卸载时用：清空列表和所有在途定时器。 */
export function disposeToasts() {
  clearToasts();
}
