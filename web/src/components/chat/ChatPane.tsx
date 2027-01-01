import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { ArrowDownToLine, LoaderCircle, RefreshCw } from 'lucide-react';
import { getAppStores } from '../../app/appStores';
import { mergeToolOnlyMessages } from '../../utils/mergeToolOnlyMessages';
import { mergeLocalAndMemoryMessages } from '../../core/memoryHistory';
import type { ChatMessage as ChatMessageType } from '../../protocol/types';
import { cn } from '../../lib/cn';
import { uiPrefsStore } from '../../lib/uiPrefs';
import { useLabels } from '../../lib/useLabels';
import { ChatMessage } from './ChatMessage';
import { SystemLogGroup } from './SystemLogGroup';

/**
 * 会话流。
 *
 * 三件容易写坏、但必须保住的事：
 * 1. **向上加载更早的内容不能跳**：加载前记下第一个可见 `[data-chat-anchor]`
 *    相对容器顶部的偏移，DOM 更新后把它推回原位（本地分页与远端分页都要）。
 * 2. **内容不足一屏要自动补拉**：否则历史只有 2 条时，用户永远滚不到触发点。
 * 3. **用户一动手就停止跟随**：上滑 / 触摸上滑 / 键盘 PageUp / 点开折叠块都算，
 *    只在贴底时才自动滚到底。
 */
const HISTORY_PAGE_SIZE = 15;
const INITIAL_VISIBLE_COUNT = 30;
const LOAD_OLDER_THRESHOLD_PX = 240;
const MAX_ANCHOR_CANDIDATES = 5;

interface ChatItem {
  key: string;
  type: 'message' | 'system-group';
  message?: ChatMessageType;
  messages?: ChatMessageType[];
}

// 后端主动推送和换 ID 的工具续段不属于本地等待。历史合并也可能把已落库的
// 思考、工具、图片扣光，留下仅带状态的 live-tail；必须在分组前去掉它。
function visibleMessage(message: ChatMessageType): boolean {
  if (message.role !== 'assistant' || message.isRemoteHistory || message.localRequest
    || message.status === 'stopped' || message.status === 'error') return true;
  return Boolean(message.content?.trim() || message.think?.trim() || message.toolEvents?.length
    || message.images?.length || message.files?.length || message.attachments?.length
    || message.statusMessage?.trim());
}

export function ChatPane() {
  const t = useLabels();
  const { sessions, controller, agent } = getAppStores();

  const activeSessionId = useStore(sessions.store, (state) => state.activeSessionId);
  /** 列表为空时也必须有东西可渲染：连接/错误日志落在 fallbackSession 里。 */
  const activeSession = useStore(sessions.store, (state) => (
    state.sessions.find((session) => session.id === state.activeSessionId) || state.fallbackSession
  ));
  /** 固定在会话区顶部的本地系统事件（跨 fallbackSession 与真实会话保留）。 */
  const systemEvents = useStore(sessions.store, (state) => state.systemEvents);
  const memoryRecords = useStore(controller.store, (state) => state.memoryRecords);
  const memoryHasMore = useStore(controller.store, (state) => state.memoryHasMore);
  const memoryLoading = useStore(controller.store, (state) => state.memoryLoading);
  const memoryError = useStore(controller.store, (state) => state.memoryError);
  const memoryReadMode = useStore(controller.store, (state) => state.memoryReadMode);
  const historyLoadedSessionId = useStore(controller.store, (state) => state.historyLoadedSessionId);
  const canSend = useStore(agent.store, (state) => state.canSend);
  const showDebugInfo = useStore(uiPrefsStore, (state) => state.showDebugInfo);

  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_COUNT);
  const [shouldAutoScroll, setShouldAutoScroll] = useState(true);
  const [hasNewContent, setHasNewContent] = useState(false);

  const containerRef = useRef<HTMLElement | null>(null);
  const anchorRef = useRef<{
    candidates: Array<{ element: HTMLElement; offset: number }>;
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);
  const restorePendingRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  /** 同一会话的同一批历史只补拉一次。 */
  const lastFillKeyRef = useRef('');
  /** ResizeObserver 里读到的最新跟随状态（不想因为它重建 observer）。 */
  const autoScrollRef = useRef(shouldAutoScroll);
  const conversationLocal = useMemo(
    () => (activeSession?.messages || []).filter((message) => message.isSubTalk !== 1
      && !(message.role === 'system' && !message.isRemoteHistory) && visibleMessage(message)),
    [activeSession?.messages],
  );

  const hasOlderLocal = conversationLocal.length > visibleCount;

  const items = useMemo<ChatItem[]>(() => {
    const slice = conversationLocal.slice(Math.max(0, conversationLocal.length - visibleCount));
    const merged = mergeToolOnlyMessages(mergeLocalAndMemoryMessages(slice, memoryRecords).filter(visibleMessage));
    // 取代 Jerry (9dabf76) 的 tool-group key：该 key 仅在有工具时才生效，think 先到、工具后到时
    // key 会突变导致整条 ChatMessage 卸载重建并闪烁。改用合并层锚定的首条消息 id（renderKey）。
    const usedKeys = new Set<string>();
    return merged
      .filter((message) => message.isSubTalk !== 1 && !(message.role === 'system' && !message.isRemoteHistory))
      .map((message, index): ChatItem => {
        const baseKey = message.renderKey || message.id;
        let key = baseKey;
        if (usedKeys.has(key)) key = message.id;
        if (usedKeys.has(key)) key = `${message.id}:${index}`;
        usedKeys.add(key);
        return { key, type: 'message', message };
      });
  }, [conversationLocal, memoryRecords, visibleCount]);

  const itemsRef = useRef<ChatItem[]>(items);
  itemsRef.current = items;

  /**
   * 只在「末尾那条消息有变化」时变化。
   * **不能带 `items.length`**：向上加载更早历史会让它变大，那样界面会误判成
   * 「有新内容」，把浮钮亮起来、还可能把用户顶到底部。
   */
  const streamSignature = useMemo(() => {
    const last = items[items.length - 1];
    const message = last?.type === 'message' ? last.message : last?.messages?.[last.messages.length - 1];
    if (!message) return 'empty';
    return [
      message.id,
      message.status || '',
      message.content?.length ?? 0,
      message.think?.length ?? 0,
      message.toolEvents?.length ?? 0,
      message.images?.length ?? 0,
      message.files?.length ?? 0,
    ].join(':');
  }, [items]);

  const pinToBottom = useCallback(() => {
    const element = containerRef.current;
    if (!element || !autoScrollRef.current || restorePendingRef.current) return;
    const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
    if (Math.abs(bottom - element.scrollTop) > 1) element.scrollTop = bottom;
    lastScrollTopRef.current = bottom;
  }, []);

  const scrollToBottom = useCallback(() => {
    autoScrollRef.current = true;
    setShouldAutoScroll(true);
    setHasNewContent(false);
    anchorRef.current = null;
    restorePendingRef.current = false;
    pinToBottom();
  }, [pinToBottom]);

  const captureAnchor = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const candidates: Array<{ element: HTMLElement; offset: number }> = [];
    for (const item of element.querySelectorAll<HTMLElement>('[data-chat-anchor]')) {
      const rect = item.getBoundingClientRect();
      if (rect.bottom <= top) continue;
      candidates.push({ element: item, offset: rect.top - top });
      if (candidates.length >= MAX_ANCHOR_CANDIDATES) break;
    }
    anchorRef.current = {
      candidates,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
    };
  }, []);

  // 只在容器或内容尺寸真的改变时跟随；同一行的流式 token 不再强制布局。
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(pinToBottom);
    observer.observe(element);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [pinToBottom]);

  // 切会话：重置分页与跟随状态。
  useLayoutEffect(() => {
    autoScrollRef.current = true;
    setVisibleCount(INITIAL_VISIBLE_COUNT);
    setShouldAutoScroll(true);
    setHasNewContent(false);
    anchorRef.current = null;
    restorePendingRef.current = false;
    lastFillKeyRef.current = '';
    pinToBottom();
  }, [activeSessionId, pinToBottom]);

  const previousTail = useRef({ activeSessionId, streamSignature });
  // 离开底部本身不是新内容，只比较同一会话的末条变化。
  useLayoutEffect(() => {
    const previous = previousTail.current;
    previousTail.current = { activeSessionId, streamSignature };
    if (!shouldAutoScroll) {
      if (previous.activeSessionId === activeSessionId && previous.streamSignature !== streamSignature && streamSignature !== 'empty') setHasNewContent(true);
      return;
    }
    if (typeof ResizeObserver === 'undefined') pinToBottom();
  }, [activeSessionId, streamSignature, shouldAutoScroll, pinToBottom]);

  // 用户在网络等待期间仍可滚动。Zustand 同步通知时旧 DOM 还在，提交整批历史时再取锚点。
  useLayoutEffect(() => controller.store.subscribe((state, previous) => {
    if (previous.memoryReadMode !== 'older' || state.memoryReadMode !== null
      || state.memoryRecords === previous.memoryRecords || !state.historyLoadedSessionId) return;
    captureAnchor();
    restorePendingRef.current = true;
  }), [controller, captureAnchor]);

  // 分页 / 远端历史更新后还原锚点，让读者停在原来那一行。
  useLayoutEffect(() => {
    const element = containerRef.current;
    const anchor = anchorRef.current;
    if (!restorePendingRef.current) return;
    restorePendingRef.current = false;
    anchorRef.current = null;
    if (!element || !anchor) return;
    const matched = anchor.candidates.find((candidate) => element.contains(candidate.element));
    const delta = matched
      ? matched.element.getBoundingClientRect().top - element.getBoundingClientRect().top - matched.offset
      : element.scrollHeight - anchor.scrollHeight;
    if (Math.abs(delta) > 0.5) element.scrollTop += delta;
    lastScrollTopRef.current = element.scrollTop;
  }, [visibleCount, memoryRecords]);

  const pauseFollowing = useCallback(() => {
    if (!autoScrollRef.current) return;
    autoScrollRef.current = false;
    setShouldAutoScroll(false);
  }, []);

  const maybeLoadOlder = useCallback((): boolean => {
    if (restorePendingRef.current || memoryLoading || memoryReadMode) return false;
    if (hasOlderLocal) {
      captureAnchor();
      restorePendingRef.current = true;
      setVisibleCount((count) => count + HISTORY_PAGE_SIZE);
      return true;
    }
    if (memoryHasMore && !memoryError
      && canSend && activeSessionId && historyLoadedSessionId === activeSessionId) {
      const key = `${activeSessionId}:${visibleCount}:${memoryRecords.length}:${memoryRecords[0]?.create_id ?? 0}`;
      if (lastFillKeyRef.current === key || !controller.requestMemoryHistory()) return false;
      lastFillKeyRef.current = key;
      return true;
    }
    return false;
  }, [
    activeSessionId,
    canSend,
    captureAnchor,
    controller,
    hasOlderLocal,
    historyLoadedSessionId,
    memoryError,
    memoryHasMore,
    memoryLoading,
    memoryReadMode,
    memoryRecords,
    visibleCount,
  ]);

  // 历史加载成功后，内容不足一屏或仍停在顶部预加载区时自动继续补拉，避免快速滚顶后卡死。
  useEffect(() => {
    if (historyLoadedSessionId !== activeSessionId) {
      lastFillKeyRef.current = '';
      return;
    }

    const element = containerRef.current;
    if (!element || element.clientHeight <= 0) return;

    const shortContent = element.scrollHeight <= element.clientHeight + 1;
    const stuckAtTop = !shouldAutoScroll && element.scrollTop < LOAD_OLDER_THRESHOLD_PX;
    if (!shortContent && !stuckAtTop) {
      lastFillKeyRef.current = '';
      return;
    }
    if (memoryLoading || memoryReadMode || memoryError || !canSend || !activeSessionId) return;

    if (hasOlderLocal || memoryRecords.length) maybeLoadOlder();
  }, [activeSessionId, canSend, hasOlderLocal, historyLoadedSessionId, items.length,
    maybeLoadOlder, memoryError, memoryLoading, memoryReadMode, memoryRecords, shouldAutoScroll]);

  const onScroll = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const previous = lastScrollTopRef.current;
    const current = element.scrollTop;
    // 贴底与锚点恢复已记录目标位置。只跳过位置完全相同的回调，不吞掉紧接着的用户滚动。
    if (current === previous) return;
    // Safari 回弹会产生负值和超过最大值的 scrollTop，不能把回弹当作用户上滑。
    const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
    const top = Math.max(0, Math.min(bottom, current));
    lastScrollTopRef.current = top;
    if (top < previous && bottom - top > 1) {
      pauseFollowing();
      if (top < LOAD_OLDER_THRESHOLD_PX) maybeLoadOlder();
    } else if (top > previous && bottom - top < 8 && !autoScrollRef.current) {
      autoScrollRef.current = true;
      setShouldAutoScroll(true);
      setHasNewContent(false);
    }
  }, [maybeLoadOlder, pauseFollowing]);

  const retryHistory = () => {
    lastFillKeyRef.current = '';
    controller.retryMemoryHistory();
  };

  /** 这个会话一条历史都没有（本地没有、服务端也没有）：显示空态引导，而不是「没有更早记录」。 */
  const sessionIsEmpty = !conversationLocal.length && !memoryRecords.length;

  const handleDeleteMemory = useCallback((createId: number) => {
    controller.deleteMemoryMessage(createId);
  }, [controller]);

  const handlePreviewFile = useCallback((file: Parameters<typeof controller.openFilePreview>[0]) => {
    controller.openFilePreview(file);
  }, [controller]);

  const handleResendUserMessage = useCallback((messageId: string) => {
    const source = itemsRef.current
      .map((item) => item.message)
      .find((message) => message?.id === messageId && message.role === 'user');
    if (!source) return;
    if (source.isRemoteHistory) {
      if (source.content.trim()) {
        agent.sendText(source.content);
        scrollToBottom();
      }
      return;
    }
    if (!source.content.trim() && !source.attachments?.length) return;
    agent.sendText(source.content, (source.attachments || []).map((attachment) => ({ ...attachment })));
    scrollToBottom();
  }, [agent, scrollToBottom]);

  const handleUpdateAndResend = useCallback((messageId: string, content: string) => {
    const history = itemsRef.current
      .map((item) => item.message)
      .find((message) => message?.id === messageId && message.role === 'user' && message.isRemoteHistory);
    if (history) {
      agent.sendText(content);
      scrollToBottom();
      return;
    }
    const updated = sessions.updateMessageContent(messageId, content);
    if (updated) agent.resendEditedText(messageId, content);
    scrollToBottom();
  }, [agent, scrollToBottom, sessions]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <SystemLogGroup key={activeSessionId} messages={systemEvents} />
      <section
        ref={containerRef as React.RefObject<HTMLElement>}
        aria-label={t.conversation}
        onScroll={onScroll}
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse' && event.clientX >= event.currentTarget.getBoundingClientRect().right - 20) {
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
          const startY = touchStartYRef.current;
          const currentY = event.touches[0]?.clientY;
          // 只在明确往历史方向滑时打断跟随。分页交给 scroll，避免每个 touchmove 读布局。
          if (startY !== null && currentY !== undefined && currentY - startY > 8) {
            touchStartYRef.current = null;
            pauseFollowing();
          }
        }}
        onKeyDown={(event) => {
          if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) {
            pauseFollowing();
            if (event.currentTarget.scrollTop < LOAD_OLDER_THRESHOLD_PX) maybeLoadOlder();
          }
        }}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-none [overflow-anchor:none] px-3 py-3 [scrollbar-gutter:stable] max-[820px]:px-2.5"
      >
        <div ref={contentRef} className="mx-auto w-full min-w-0 max-w-[46rem]">
          {memoryLoading && !items.length ? (
            <div className="flex items-center justify-center gap-2 py-6 text-fg-muted" role="status">
              <LoaderCircle size={14} className="animate-spin" />
              <span className="text-2xs">{t.loadingMemory}</span>
            </div>
          ) : null}

          {memoryError ? (
            <div className="mb-2 flex items-center gap-2 rounded-sm border border-line bg-card-muted px-2 py-1.5" role="alert">
              <span className="min-w-0 flex-1 text-2xs text-[var(--state-error)]">{memoryError}</span>
              <button
                type="button"
                onClick={retryHistory}
                title={t.retry}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-muted hover:bg-card-active hover:text-fg"
              >
                <RefreshCw size={12} />
              </button>
            </div>
          ) : null}

          {!items.length && !memoryLoading ? (
            <p className="py-10 text-center text-xs text-fg-faint">
              {sessionIsEmpty ? t.empty : t.noEarlierMemory}
            </p>
          ) : null}

          {items.length > 0 && memoryLoading ? (
            <div className="mb-2 flex items-center justify-center gap-1.5 py-1 text-fg-faint" role="status">
              <LoaderCircle size={13} className="animate-spin" />
              <span className="text-2xs">{t.loadingMemory}</span>
            </div>
          ) : items.length > 0 && !memoryError
            && (hasOlderLocal || (memoryHasMore && historyLoadedSessionId === activeSessionId && canSend)) ? (
              <div className="mb-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    pauseFollowing();
                    lastFillKeyRef.current = '';
                    maybeLoadOlder();
                  }}
                  className="rounded-full border border-line px-2.5 py-1 text-2xs text-fg-muted hover:bg-card-muted hover:text-fg"
                >
                  {t.loadMore}
                </button>
              </div>
            ) : null}

          <div className="grid min-w-0 grid-cols-1 gap-3">
            {items.map((item) => (
              <div key={item.key} data-chat-anchor={item.key} className="min-w-0">
                {item.message ? (
                  <ChatMessage
                    message={item.message}
                    memoryDeleteDisabled={!canSend || memoryReadMode !== null}
                    onDeleteMemory={handleDeleteMemory}
                    onResend={handleResendUserMessage}
                    onUpdateAndResend={handleUpdateAndResend}
                    onPreviewFile={handlePreviewFile}
                    onInteract={pauseFollowing}
                    showDebugInfo={showDebugInfo}
                  />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </section>

      {!shouldAutoScroll ? (
        <button
          type="button"
          onClick={scrollToBottom}
          className={cn(
            'absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-2.5 py-1.5 text-2xs shadow-[0_8px_24px_-10px_rgba(0,0,0,0.7)] hover:bg-card-muted',
            hasNewContent ? 'text-fg' : 'text-fg-muted',
          )}
          title={hasNewContent ? t.newChatContent : t.scrollToBottom}
        >
          <ArrowDownToLine size={14} />
          {hasNewContent ? t.newChatContent : null}
        </button>
      ) : null}
    </div>
  );
}
