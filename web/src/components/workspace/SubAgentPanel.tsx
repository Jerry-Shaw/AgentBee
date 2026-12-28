import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { mergeLocalAndMemoryMessages } from '../../core/memoryHistory';
import { mergeToolOnlyMessages } from '../../utils/mergeToolOnlyMessages';
import { childHistoryKey, collectChildMessages } from '../../lib/subAgents';
import { cn } from '../../lib/cn';
import { uiPrefsStore } from '../../lib/uiPrefs';
import { useLabels } from '../../lib/useLabels';
import { ChatMessage } from '../chat/ChatMessage';

/**
 * 专家会话面板（桌面浮起卡片 / 移动端抽屉共用同一份实现）。
 *
 * 不变量：
 * - 子窗口历史按 `window_type: 1 + worker_name` 独立分页，走 `controller.requestChildHistory`；
 * - 合并 tool-only 时用 `{ childWindow: true }`，**先保留原始 `isSubTalk` 身份完成合并**
 *   （外层 map 覆盖成 0 只是展示归类，不能提前改，否则合并规则会错）；
 * - 子记忆删除走 `deleteChildMemoryMessage`，主窗口的删除入口在这里不出现。
 */
const PAGE_SIZE = 50;
const LOAD_OLDER_THRESHOLD_PX = 240;
const MAX_ANCHOR_CANDIDATES = 5;

export function SubAgentPanel({ agentName }: { agentName: string }) {
  const t = useLabels();
  const { sessions, controller, agent } = getAppStores();

  const list = useStore(sessions.store, (state) => state.sessions);
  const activeSessionId = useStore(sessions.store, (state) => state.activeSessionId);
  const histories = useStore(controller.store, (state) => state.childHistories);
  const canSend = useStore(agent.store, (state) => state.canSend);
  const showDebugInfo = useStore(uiPrefsStore, (state) => state.showDebugInfo);

  const session = list.find((item) => item.id === activeSessionId);
  const key = childHistoryKey(activeSessionId, agentName);
  const history = histories[key];
  const records = history?.records || [];
  const loading = Boolean(history?.loading);
  const historyError = history?.error || '';
  const hasMore = Boolean(history?.hasMore);

  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const containerRef = useRef<HTMLDivElement>(null);
  /** 用户贴底时才跟随新内容；往上翻过就停手，别抢滚动位置。 */
  const followRef = useRef(true);
  /** 加载更早内容前记下前几个可见 `[data-chat-anchor]` 相对容器顶部的偏移，避免合并或底部流式增长导致跳动。 */
  const anchorRef = useRef<{
    candidates: Array<{ element: HTMLElement; offset: number }>;
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);
  const restorePendingRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const lastFillKeyRef = useRef('');
  const touchStartYRef = useRef<number | null>(null);

  const localMessages = useMemo(
    () => collectChildMessages(session?.messages || [], agentName),
    [session?.messages, agentName],
  );

  const allMessages = useMemo(
    () => mergeLocalAndMemoryMessages(localMessages, records)
      .map((message) => ({ ...message, isSubTalk: 1, WindowName: agentName })),
    [agentName, localMessages, records],
  );

  const items = useMemo(
    () => mergeToolOnlyMessages(allMessages.slice(-visibleCount), { childWindow: true })
      // 合并完成之后再统一成「不是子进程气泡」，只是展示归类。
      .map((message) => ({ ...message, isSubTalk: 0 })),
    [allMessages, visibleCount],
  );

  const signature = useMemo(() => {
    const last = items[items.length - 1];
    if (!last) return '0';
    return [
      last.id,
      last.status || '',
      last.content?.length ?? 0,
      last.think?.length ?? 0,
      last.toolEvents?.length ?? 0,
      last.images?.length ?? 0,
      last.files?.length ?? 0,
    ].join(':');
  }, [items]);

  const scrollToBottom = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    lastScrollTopRef.current = element.scrollTop;
    followRef.current = true;
    anchorRef.current = null;
    restorePendingRef.current = false;
  }, []);

  const captureAnchor = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const candidates = Array.from(element.querySelectorAll<HTMLElement>('[data-chat-anchor]'))
      .filter((item) => item.getBoundingClientRect().bottom > top)
      .slice(0, MAX_ANCHOR_CANDIDATES)
      .map((item) => ({ element: item, offset: item.getBoundingClientRect().top - top }));
    anchorRef.current = {
      candidates,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
    };
  }, []);

  const pauseFollowing = useCallback(() => {
    followRef.current = false;
  }, []);

  // 换专家：重置分页并直接落底（打开面板就该看到最新一条）。
  useLayoutEffect(() => {
    setVisibleCount(PAGE_SIZE);
    anchorRef.current = null;
    restorePendingRef.current = false;
    lastFillKeyRef.current = '';
    followRef.current = true;
    const frame = window.requestAnimationFrame(scrollToBottom);
    return () => window.cancelAnimationFrame(frame);
  }, [agentName, scrollToBottom]);

  // 新内容 / 流式增长：贴底就跟随。
  useLayoutEffect(() => {
    if (followRef.current) scrollToBottom();
  }, [scrollToBottom, signature]);

  // 分页 / 子历史回来后还原元素锚点，读者停在原来那一行（不受底部流式增长影响）。
  useLayoutEffect(() => {
    const element = containerRef.current;
    const anchor = anchorRef.current;
    if (!restorePendingRef.current) return;
    if (loading) return;
    restorePendingRef.current = false;
    anchorRef.current = null;
    if (!element || !anchor) return;
    const matched = anchor.candidates.find((candidate) => element.contains(candidate.element));
    const delta = matched
      ? matched.element.getBoundingClientRect().top - element.getBoundingClientRect().top - matched.offset
      : element.scrollHeight - anchor.scrollHeight;
    if (Math.abs(delta) > 0.5) element.scrollTop += delta;
    lastScrollTopRef.current = element.scrollTop;
  }, [visibleCount, records.length, loading]);

  const maybeLoadOlder = useCallback((): boolean => {
    if (loading) return false;
    if (allMessages.length > visibleCount) {
      captureAnchor();
      restorePendingRef.current = true;
      followRef.current = false;
      setVisibleCount((count) => count + PAGE_SIZE);
      return true;
    }
    if (!hasMore || historyError) return false;
    captureAnchor();
    restorePendingRef.current = true;
    followRef.current = false;
    controller.requestChildHistory(true);
    return true;
  }, [allMessages.length, captureAnchor, controller, hasMore, historyError, loading, visibleCount]);

  // 快速滚到顶部后若仍停留在预加载区，自动继续拉取下一页，不必反复上下滚动。
  useEffect(() => {
    const element = containerRef.current;
    if (!element || element.clientHeight <= 0) return;
    if (followRef.current || element.scrollTop >= LOAD_OLDER_THRESHOLD_PX) {
      lastFillKeyRef.current = '';
      return;
    }
    if (loading || historyError) return;
    const fillKey = `${key}:${visibleCount}:${records.length}:${records[0]?.create_id ?? 0}`;
    if (lastFillKeyRef.current === fillKey) return;
    if (maybeLoadOlder()) lastFillKeyRef.current = fillKey;
  }, [allMessages.length, historyError, key, loading, maybeLoadOlder, records, visibleCount]);

  const onScroll = () => {
    const element = containerRef.current;
    if (!element) return;
    const previous = lastScrollTopRef.current;
    lastScrollTopRef.current = element.scrollTop;

    if (element.scrollTop < previous) {
      pauseFollowing();
    } else if (
      element.scrollTop > previous
      && element.scrollHeight - element.scrollTop - element.clientHeight < 8
    ) {
      followRef.current = true;
    }

    if (element.scrollTop >= LOAD_OLDER_THRESHOLD_PX) return;
    maybeLoadOlder();
  };

  const loadOlder = () => {
    const element = containerRef.current;
    if (!element || loading) return;
    maybeLoadOlder();
  };

  return (
    <div
      ref={containerRef}
      onScroll={onScroll}
      onPointerDown={(event) => {
        if (event.clientX >= event.currentTarget.getBoundingClientRect().right - 20) {
          pauseFollowing();
        }
      }}
      onWheel={(event) => {
        if (event.deltaY < 0) {
          pauseFollowing();
          if (event.currentTarget.scrollTop < LOAD_OLDER_THRESHOLD_PX) maybeLoadOlder();
        }
      }}
      onTouchStart={(event) => {
        touchStartYRef.current = event.touches[0]?.clientY ?? null;
      }}
      onTouchMove={(event) => {
        pauseFollowing();
        const startY = touchStartYRef.current;
        const currentY = event.touches[0]?.clientY;
        if (startY !== null && currentY !== undefined && currentY - startY > 8
          && event.currentTarget.scrollTop < LOAD_OLDER_THRESHOLD_PX) {
          maybeLoadOlder();
        }
      }}
      onKeyDown={(event) => {
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) {
          pauseFollowing();
          if (event.currentTarget.scrollTop < LOAD_OLDER_THRESHOLD_PX) maybeLoadOlder();
        }
      }}
      aria-label={`${t.subAgents}: ${agentName}`}
      className={cn(
        'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 [scrollbar-gutter:stable]',
        'max-[820px]:px-2.5',
      )}
    >
      {loading && !items.length ? (
        <div className="flex items-center justify-center gap-2 py-6 text-fg-muted" role="status">
          <LoaderCircle size={14} className="animate-spin" />
          <span className="text-2xs">{t.loadingMemory}</span>
        </div>
      ) : null}

      {historyError ? (
        <div className="mb-2 flex items-center gap-2 rounded-sm border border-line bg-card-muted px-2 py-1.5" role="alert">
          <span className="min-w-0 flex-1 text-2xs text-[var(--state-error)]">{historyError}</span>
          <button
            type="button"
            onClick={() => controller.requestChildHistory(history?.mode === 'older')}
            title={t.retry}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-muted hover:bg-card-active hover:text-fg"
          >
            <RefreshCw size={12} />
          </button>
        </div>
      ) : null}

      {!historyError && (hasMore || allMessages.length > visibleCount) ? (
        <div className="mb-2 flex justify-center">
          <button
            type="button"
            onClick={loadOlder}
            disabled={loading}
            className="rounded-full border border-line px-2.5 py-1 text-2xs text-fg-muted hover:bg-card-muted hover:text-fg disabled:opacity-45"
          >
            {t.loadOlder}
          </button>
        </div>
      ) : null}

      {!items.length && !loading ? (
        <p className="py-10 text-center text-xs text-fg-faint">{t.noMessages}</p>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-3">
        {items.map((message) => {
          const key = message.renderKey || message.id;
          return (
            <div key={key} data-chat-anchor={key} className="min-w-0">
              <ChatMessage
                message={message}
                serverIdentityOnly
                copyOnly
                memoryDeleteDisabled={!canSend}
                onDeleteMemory={(createId) => controller.deleteChildMemoryMessage(createId)}
                onPreviewFile={(file) => controller.openFilePreview(file)}
                onInteract={pauseFollowing}
                childWindow
                showDebugInfo={showDebugInfo}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
