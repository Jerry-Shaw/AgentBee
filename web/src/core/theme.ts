import { createStore } from 'zustand/vanilla';

/**
 * 主题状态。**框架无关**：不 import vue / react。
 *
 * 主题要落到两个地方，缺一个就会「切了但没生效」：
 * - `documentElement.dataset.theme`：给 CSS 变量用（`[data-theme="light"]`）
 * - localStorage：刷新后保持
 */
export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'agentbee.theme';

export interface ThemeState {
  theme: Theme;
}

export const themeStore = createStore<ThemeState>(() => ({ theme: readTheme() }));

export function getTheme(): Theme {
  return themeStore.getState().theme;
}

export function setTheme(nextTheme: Theme): void {
  if (nextTheme !== 'light' && nextTheme !== 'dark') return;
  try {
    localStorage.setItem(STORAGE_KEY, nextTheme);
  } catch {
    // 隐私模式 / 无存储环境：主题照样切，只是不记住。
  }
  applyTheme(nextTheme);
  themeStore.setState({ theme: nextTheme });
}

export function toggleTheme(): void {
  setTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

export function subscribeTheme(listener: (theme: Theme) => void): () => void {
  let previous = getTheme();
  return themeStore.subscribe((state) => {
    if (state.theme === previous) return;
    previous = state.theme;
    listener(state.theme);
  });
}

/** 把当前主题写进 DOM；应用启动时调用一次（首帧不能等到 setTheme）。 */
export function initTheme(): void {
  applyTheme(getTheme());
}

function readTheme(): Theme {
  const saved = readStorage(STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  // 默认暗色：对齐 Orca。系统偏好不再参与，避免白天打开时拿到一套没细调过的浅色。
  return 'dark';
}

/** 存储不可用（SSR / 隐私模式 / 单元测试未打桩）时不能让模块初始化就崩。 */
function readStorage(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function applyTheme(nextTheme: Theme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = nextTheme;
  // Tailwind v4 的 `dark:` 变体读的是 `.dark` 类；data-theme 留给自有 CSS 变量。
  // 两个都写，Phase 1 里两套样式才能同时生效。
  root.classList.toggle('dark', nextTheme === 'dark');
}
