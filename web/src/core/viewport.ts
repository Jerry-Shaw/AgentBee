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

  // WebKit 有时只在键盘动画结束时发送 resize。只在聊天框开合的一小段时间内逐帧取样。
  let trackUntil = 0;
  let closedWidth = 0;
  let closedHeight = 0;
  let closedOffset = 0;
  // 地址栏收展会改变绝对高度。缓存键盘实际占用的距离，不缓存输入栏的屏幕坐标。
  const storageKey = 'agentbee.iosKeyboardInset.v1';
  const minInset = 100;
  let keyboard: { width: number; inset: number } | undefined;
  let measureTimer: number | undefined;
  let previewBottom = 0;
  let allowEstimate = true;
  if (isIOS) {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(storageKey) || 'null');
      if (Number.isFinite(saved?.width) && Number.isFinite(saved?.inset) && saved.inset > minInset) {
        keyboard = { width: saved.width, inset: saved.inset };
      }
    } catch { /* Safari 隐私设置可能禁止存储，退回当前页面的测量。 */ }
  }

  function rememberInset() {
    if (!closedWidth || !document.activeElement?.matches('textarea.chat-input')) return;
    const inset = closedHeight + closedOffset - lastHeight - lastOffset;
    if (inset <= minInset || lastHeight < 120 || closedHeight - lastHeight <= minInset) return;
    allowEstimate = true;
    if (keyboard?.width === closedWidth && keyboard.inset === inset) return;
    keyboard = { width: closedWidth, inset };
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(keyboard));
    } catch { /* 内存值仍可复用。 */ }
  }

  let stopPreview: (() => void) | undefined;

  function stopMotion() {
    stopPreview?.();
    stopPreview = undefined;
  }

  function updateViewport() {
    const viewport = window.visualViewport;
    if (viewport && viewport.scale !== 1) {
      stopMotion();
      return;
    }
    const height = Math.round(viewport?.height ?? window.innerHeight);
    const offsetTop = Math.max(0, Math.round(viewport?.offsetTop ?? 0));
    if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(offsetTop)) return;
    if (isIOS && viewport && closedWidth) {
      const width = Math.round(viewport.width);
      const changed = height !== lastHeight || offsetTop !== lastOffset;
      if (Math.abs(width - closedWidth) > 2) {
        stopMotion();
        window.clearTimeout(measureTimer);
        closedWidth = 0;
      } else if (changed) {
        // 键盘动画前常有几像素的地址栏抖动；相对起点判断，避免逐帧小变化一直被忽略。
        if (Math.abs(height + offsetTop - previewBottom) > 8) stopMotion();
        // 不把系统动画中的过渡高度写入下一次打开的缓存。
        window.clearTimeout(measureTimer);
        if (closedHeight - height > minInset) measureTimer = window.setTimeout(rememberInset, 140);
      }
    }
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

  function tick() {
    frame = null;
    updateViewport();
    if (performance.now() < trackUntil) scheduleUpdate();
    else {
      // 外接键盘等场景没有视口收缩；撤销预移动，本页后续不再猜测，直到实测到软键盘。
      if (stopPreview && document.activeElement?.matches('textarea.chat-input')
        && closedHeight - lastHeight < minInset) allowEstimate = false;
      stopMotion();
    }
  }

  function scheduleUpdate() {
    if (frame === null) frame = window.requestAnimationFrame(tick);
  }

  function onFocusChange(event: FocusEvent) {
    const input = event.target;
    const shell = isIOS && input instanceof HTMLTextAreaElement && input.matches('.chat-input')
      ? input.closest<HTMLElement>('.mobile-shell') : null;
    const viewport = window.visualViewport;
    if (!shell || !viewport) {
      resync();
      return;
    }

    const opening = event.type === 'focusin';
    const width = Math.round(viewport.width);
    stopMotion();
    window.clearTimeout(settleTimer);
    window.clearTimeout(measureTimer);
    if (opening) {
      // 刚收起又马上聚焦时，上一帧可能还是键盘展开高度，不能拿它覆盖基准。
      const reopening = Math.abs(width - closedWidth) <= 2 && closedHeight - lastHeight > minInset
        && performance.now() < trackUntil;
      if (!reopening) {
        closedWidth = width;
        closedHeight = lastHeight;
        closedOffset = lastOffset;
      }
    }
    previewBottom = lastHeight + lastOffset;
    trackUntil = performance.now() + 600;
    scheduleUpdate();
    // 个别 WebKit 版本最终尺寸更新较晚且没有对应的 resize，补读不阻塞前面的帧。
    settleTimer = window.setTimeout(scheduleUpdate, 950);
    if (viewport.scale !== 1 || Math.abs(width - closedWidth) > 2 || closedHeight <= 0
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!opening && event.relatedTarget instanceof Element
      && event.relatedTarget.matches('textarea, input, [contenteditable]')) return;

    const footer = shell.querySelector<HTMLElement>('.chat-composer');
    if (!footer?.animate || Math.abs(Math.round(viewport.height) - lastHeight) > 8) return;
    let inset = closedHeight + closedOffset - previewBottom;
    if (opening) {
      if (!allowEstimate || closedHeight - lastHeight > minInset) return;
      if (keyboard && Math.abs(keyboard.width - width) <= 2) {
        inset = keyboard.inset;
      } else {
        // 全新标签页没有实测值。仅 iPhone 竖屏触摸键盘做保守预移，不修改视口或缓存。
        if (!/iPhone/i.test(ua) || width >= closedHeight || !window.matchMedia('(pointer: coarse)').matches) return;
        inset = Math.round(Math.min(width * 0.85, closedHeight * 0.5));
      }
    }
    if (inset <= minInset || closedHeight - inset < 120) return;
    const delta = -inset;

    // 仅平移输入栏，不让长消息列表随动画逐帧重排。收起时先一次性恢复外壳空间，
    // 否则 overflow:hidden 会把正在下移的输入栏裁掉。
    if (!opening) {
      shell.style.setProperty('--app-height', `${closedHeight}px`);
      shell.style.setProperty('--app-offset-top', `${closedOffset}px`);
    }
    const raised = `translate3d(0, ${delta}px, 0)`;
    const animation = footer.animate({ transform: opening ? ['none', raised] : [raised, 'none'] }, {
      duration: 220, easing: 'ease-out', fill: 'forwards',
    });
    stopPreview = () => {
      animation.cancel();
      if (!opening) {
        shell.style.removeProperty('--app-height');
        shell.style.removeProperty('--app-offset-top');
      }
    };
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

  const releaseComposerGuard = isIOS ? guardComposerScroll(scheduleUpdate) : undefined;
  updateViewport();
  window.addEventListener('resize', scheduleUpdate);
  window.addEventListener('pageshow', resync);
  window.addEventListener('focus', resync);
  document.addEventListener('visibilitychange', resync);
  document.addEventListener('focusin', onFocusChange);
  document.addEventListener('focusout', onFocusChange);
  window.visualViewport?.addEventListener('resize', scheduleUpdate);
  window.visualViewport?.addEventListener('scroll', onViewportScroll, { passive: true });

  return () => {
    releaseComposerGuard?.();
    window.clearTimeout(measureTimer);
    stopMotion();
    if (frame !== null) window.cancelAnimationFrame(frame);
    window.clearTimeout(settleTimer);
    window.removeEventListener('resize', scheduleUpdate);
    window.removeEventListener('pageshow', resync);
    window.removeEventListener('focus', resync);
    document.removeEventListener('visibilitychange', resync);
    document.removeEventListener('focusin', onFocusChange);
    document.removeEventListener('focusout', onFocusChange);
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
function guardComposerScroll(scheduleUpdate: () => void): () => void {
  let shell: HTMLElement | null = null;
  let gesture: { x: number; y: number; target: Element; scrollers?: HTMLElement[] } | null = null;

  function start(event: TouchEvent) {
    gesture = null;
    if (event.touches.length !== 1 || window.visualViewport?.scale !== 1) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const touch = event.touches[0];
    gesture = { x: touch.clientX, y: touch.clientY, target };
  }

  // 点击输入框、键盘收起和横向滑动不必同步读取祖先布局。
  function scrollParents(target: Element) {
    const scrollers: HTMLElement[] = [];
    for (let node: Element | null = target; node && node !== shell; node = node.parentElement) {
      if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight
        && /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) scrollers.push(node);
    }
    return scrollers;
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
    gesture.scrollers ??= scrollParents(gesture.target);
    for (const node of gesture.scrollers) {
      if (node.scrollTop + node.clientHeight < node.scrollHeight - 1) return;
    }
    event.preventDefault();
  }

  function end() {
    if (gesture?.scrollers) scheduleUpdate();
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
