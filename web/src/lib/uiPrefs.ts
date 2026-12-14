import { createStore } from 'zustand/vanilla';

/**
 * 纯本地的界面偏好（不发给后端）。
 *
 * 目前只有一项：`showDebugInfo`——打开后消息身份行会带上 `messageId`，
 * 方便对照后端日志排查。存 localStorage 只是别让调试开关每次刷新都关回去。
 */
const STORAGE_KEY = 'agentbee.showDebugInfo';

function readShowDebugInfo(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export const uiPrefsStore = createStore<{ showDebugInfo: boolean }>(() => ({
  showDebugInfo: readShowDebugInfo(),
}));

export function setShowDebugInfo(value: boolean): void {
  uiPrefsStore.setState({ showDebugInfo: value });
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // 存储不可用时本会话仍然生效。
  }
}
