import { onBeforeUnmount, onMounted } from 'vue';

/**
 * Keep the mobile shell inside the visual viewport when the keyboard opens.
 * Read height and offset from the same coordinate system: Safari can update
 * innerHeight and visualViewport at different points during keyboard animation.
 * The fixed body prevents document scrolling; chat panels scroll independently.
 */
export function useAppViewport() {
  let frame: number | null = null;

  function updateViewport() {
    frame = null;
    const viewport = window.visualViewport;
    // 页面被缩放时，可视视口给的是缩放后的几何，已经不是布局依赖的那套 CSS 像素，
    // 保持上一次的取值即可（至少它是自洽的，不会把 .app 撑出布局视口）。
    if (viewport && viewport.scale !== 1) return;

    const height = viewport?.height ?? window.innerHeight;
    const offsetTop = Math.max(0, viewport?.offsetTop ?? 0);
    // Ignore transient invalid measurements instead of collapsing the shell.
    if (!Number.isFinite(height) || height <= 0) return;

    const style = document.documentElement.style;
    // Restrict the composer spacing adjustment to Android Chrome, not Safari
    // or Edge (whose toolbar-sized blank area is a separate issue).
    const ua = navigator.userAgent;
    const isAndroidChrome = /Android/i.test(ua) && /Chrome\//i.test(ua)
      && !/EdgA\/|OPR\/|SamsungBrowser\//i.test(ua);
    style.setProperty('--composer-focus-lift', isAndroidChrome ? '8px' : '0px');
    style.setProperty('--app-height', `${height}px`);
    style.setProperty('--app-offset-top', `${offsetTop}px`);
  }

  function scheduleUpdate() {
    if (frame === null) frame = window.requestAnimationFrame(updateViewport);
  }

  onMounted(() => {
    updateViewport();
    window.addEventListener('resize', scheduleUpdate);
    window.addEventListener('pageshow', scheduleUpdate);
    document.addEventListener('focusin', scheduleUpdate);
    document.addEventListener('focusout', scheduleUpdate);
    window.visualViewport?.addEventListener('resize', scheduleUpdate);
    window.visualViewport?.addEventListener('scroll', scheduleUpdate);
  });

  onBeforeUnmount(() => {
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
  });
}
