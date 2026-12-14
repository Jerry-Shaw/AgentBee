import { useMemo } from 'react';
import { useStore } from 'zustand';
import { getAppStores } from '../app/appStores';
import { buildSubAgentSummaries, type SubAgentSummary } from './subAgents';

/**
 * 当前会话的专家列表。
 *
 * 会员名单来自后端 `listChatGroups`（存在 controller 的 `subAgentGroups`），
 * 计数与状态来自会话里真实存在的子窗口消息。会话切成空列表时返回空数组，
 * 调用方据此**不渲染**入口（宁可不显示，也不给一个点开是空的按钮）。
 */
export function useSubAgentSummaries(): SubAgentSummary[] {
  const { sessions, controller } = getAppStores();
  const list = useStore(sessions.store, (state) => state.sessions);
  const activeSessionId = useStore(sessions.store, (state) => state.activeSessionId);
  const groups = useStore(controller.store, (state) => state.subAgentGroups);

  const messages = list.find((session) => session.id === activeSessionId)?.messages;

  return useMemo(
    () => buildSubAgentSummaries(groups[activeSessionId] || [], messages || []),
    [activeSessionId, groups, messages],
  );
}
