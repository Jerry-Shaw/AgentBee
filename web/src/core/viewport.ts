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
  let settleTimer: number | undefined;
  const style = document.documentElement.style;
  const ua = options.userAgent ?? navigator.userAgent;
  const isAndroidChrome = /Android/i.test(ua) && /Chrome\//i.test(ua)
    && !/EdgA\/|OPR\/|SamsungBrowser\//i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  style.setProperty('--composer-focus-lift', isAndroidChrome ? '8px' : '0px');
  let lastHeight = -1;
  let lastOffset = -1;

  function updateViewport() {
    frame = null;
    const viewport = window.visualViewport;
    if (viewport && viewport.scale !== 1) return;
    const height = Math.round(viewport?.height ?? window.innerHeight);
    const offsetTop = Math.max(0, Math.round(viewport?.offsetTop ?? 0));
    if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(offsetTop)) return;
    // Safari 在回弹、地址栏滚动时可能连续报告亚像素变化，避免反复使整棵树失效。
    if (height !== lastHeight) {
      lastHeight = height;
      style.setProperty('--app-height', `${height}px`);
    }
    if (offsetTop !== lastOffset) {
      lastOffset = offsetTop;
      style.setProperty('--app-offset-top', `${offsetTop}px`);
    }
  }

  function scheduleUpdate() {
    if (frame === null) frame = window.requestAnimationFrame(updateViewport);
  }

  // 键盘动画结束、从相机切回时 WebKit 不总会派发最后一次 resize。
  function resync() {
    scheduleUpdate();
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(scheduleUpdate, 350);
  }

  function onViewportScroll() {
    // 非编辑状态下，iOS 的页面回弹不应拖动固定外壳。
    if (isIOS && lastOffset === 0 && !document.activeElement?.matches('input, textarea, [contenteditable]')) return;
    scheduleUpdate();
  }

  const releaseComposerGuard = isIOS ? guardComposerScroll(resync) : undefined;
  updateViewport();
  window.addEventListener('resize', scheduleUpdate);
  window.addEventListener('pageshow', resync);
  window.addEventListener('focus', resync);
  document.addEventListener('visibilitychange', resync);
  document.addEventListener('focusin', resync);
  document.addEventListener('focusout', resync);
  window.visualViewport?.addEventListener('resize', scheduleUpdate);
  window.visualViewport?.addEventListener('scroll', onViewportScroll, { passive: true });

  return () => {
    releaseComposerGuard?.();
    if (frame !== null) window.cancelAnimationFrame(frame);
    window.clearTimeout(settleTimer);
    window.removeEventListener('resize', scheduleUpdate);
    window.removeEventListener('pageshow', resync);
    window.removeEventListener('focus', resync);
    document.removeEventListener('visibilitychange', resync);
    document.removeEventListener('focusin', resync);
    document.removeEventListener('focusout', resync);
    window.visualViewport?.removeEventListener('resize', scheduleUpdate);
    window.visualViewport?.removeEventListener('scroll', onViewportScroll);
    style.removeProperty('--composer-focus-lift');
    style.removeProperty('--app-height');
    style.removeProperty('--app-offset-top');
  };
}

/**
 * iOS 软键盘弹出时，即使根节点 overflow:hidden，WebKit 仍可把没有滚动目标的
 * 上滑手势交给页面，把整个聊天壳推到键盘上方。只在聊天框聚焦时拦截这种手势。
 */
function guardComposerScroll(resync: () => void): () => void {
  let shell: HTMLElement | null = null;
  let gesture: { x: number; y: number; scrollers: HTMLElement[] } | null = null;

  function start(event: TouchEvent) {
    gesture = null;
    if (event.touches.length !== 1 || window.visualViewport?.scale !== 1) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const touch = event.touches[0];
    // 只在手势开始时查找滚动容器；包括长草稿、附件栏、聊天记录和展开的日志。
    const scrollers: HTMLElement[] = [];
    for (let node: HTMLElement | null = target; node && node !== shell; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) {
        scrollers.push(node);
      }
    }
    gesture = { x: touch.clientX, y: touch.clientY, scrollers };
  }

  function move(event: TouchEvent) {
    if (!gesture || !event.cancelable || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - gesture.x;
    const dy = touch.clientY - gesture.y;
    gesture.x = touch.clientX;
    gesture.y = touch.clientY;
    // 放行横滑、下滑、选区拖动以及仍有空间的原生纵向滚动。
    if (dy >= 0 || Math.abs(dx) >= -dy || window.visualViewport?.scale !== 1) return;
    const input = document.activeElement;
    if (input instanceof HTMLTextAreaElement && input.selectionStart !== input.selectionEnd) return;
    if (window.getSelection()?.isCollapsed === false) return;
    for (const node of gesture.scrollers) {
      if (node.scrollTop + node.clientHeight < node.scrollHeight - 1) return;
    }
    event.preventDefault();
  }

  function end() {
    if (gesture) resync();
    gesture = null;
  }

  function detach() {
    shell?.removeEventListener('touchstart', start);
    shell?.removeEventListener('touchmove', move);
    shell?.removeEventListener('touchend', end);
    shell?.removeEventListener('touchcancel', end);
    shell = null;
    gesture = null;
  }

  function attach() {
    const input = document.activeElement;
    if (!input?.matches('textarea.chat-input')) return;
    shell = input.closest<HTMLElement>('.mobile-shell');
    shell?.addEventListener('touchstart', start, { passive: true });
    shell?.addEventListener('touchmove', move, { passive: false });
    shell?.addEventListener('touchend', end, { passive: true });
    shell?.addEventListener('touchcancel', end, { passive: true });
  }

  document.addEventListener('focusin', attach);
  document.addEventListener('focusout', detach);
  attach();
  return () => {
    document.removeEventListener('focusin', attach);
    document.removeEventListener('focusout', detach);
    detach();
  };
}
