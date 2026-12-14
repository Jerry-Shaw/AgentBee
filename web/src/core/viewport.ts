/**
 * 移动端视口同步。**框架无关**：`installViewportSync()` 返回清理函数，
 * Vue 适配层在 onMounted/onBeforeUnmount 调它，React 在 useEffect 里调它。
 *
 * 关键约束（别“优化”掉）：
 * - 高度和偏移必须从**同一个坐标系**取（visualViewport）：Safari 在键盘动画期间
 *   innerHeight 和 visualViewport 的更新时机不一致，混用会让 shell 抖一下。
 * - `scale !== 1`（页面被缩放）时直接跳过：可视视口给的是缩放后的几何，
 *   已经不是布局依赖的 CSS 像素，宁可保持上一次自洽的取值。
 * - `--composer-focus-lift` 只给 Android Chrome：Safari / Edge 工具栏那块空白是另一个问题，
 *   给它加抬升反而会把输入框顶飞。
 */
export interface ViewportSyncOptions {
  /** 注入 UA 判断，方便测试；默认读 navigator.userAgent。 */
  userAgent?: string;
}

export function installViewportSync(options: ViewportSyncOptions = {}): () => void {
  let frame: number | null = null;

  function updateViewport() {
    frame = null;
    const viewport = window.visualViewport;
    if (viewport && viewport.scale !== 1) return;

    const height = viewport?.height ?? window.innerHeight;
    const offsetTop = Math.max(0, viewport?.offsetTop ?? 0);
    // Ignore transient invalid measurements instead of collapsing the shell.
    if (!Number.isFinite(height) || height <= 0) return;

    const style = document.documentElement.style;
    const ua = options.userAgent ?? navigator.userAgent;
    const isAndroidChrome = /Android/i.test(ua) && /Chrome\//i.test(ua)
      && !/EdgA\/|OPR\/|SamsungBrowser\//i.test(ua);
    style.setProperty('--composer-focus-lift', isAndroidChrome ? '8px' : '0px');
    style.setProperty('--app-height', `${height}px`);
    style.setProperty('--app-offset-top', `${offsetTop}px`);
  }

  function scheduleUpdate() {
    if (frame === null) frame = window.requestAnimationFrame(updateViewport);
  }

  updateViewport();
  window.addEventListener('resize', scheduleUpdate);
  window.addEventListener('pageshow', scheduleUpdate);
  document.addEventListener('focusin', scheduleUpdate);
  document.addEventListener('focusout', scheduleUpdate);
  window.visualViewport?.addEventListener('resize', scheduleUpdate);
  window.visualViewport?.addEventListener('scroll', scheduleUpdate);

  return () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    window.removeEventListener('resize', scheduleUpdate);
    window.removeEventListener('pageshow', scheduleUpdate);
    document.removeEventListener('focusin', scheduleUpdate);
    document.removeEventListener('focusout', scheduleUpdate);
    window.visualViewport?.removeEventListener('resize', scheduleUpdate);
    window.visualViewport?.removeEventListener('scroll', scheduleUpdate);
    document.documentElement.style.removeProperty('--composer-focus-lift');
    document.documentElement.style.removeProperty('--app-height');
    document.documentElement.style.removeProperty('--app-offset-top');
  };
}
