import type { ChatMessage } from '../protocol/types';

/**
 * 专家（子窗口）摘要。
 *
 * 数据来源只有两处，都是真实的：
 * 1. 后端 `listChatGroups` 返回的 worker 名单（`subAgentGroups`）；
 * 2. 当前会话里 `isSubTalk === 1` 的消息的 `WindowName` / `status` / `time`。
 *
 * 不推测、不编造：没有消息的专家就显示「0 条」，状态留空由界面当「已完成」处理。
 */
export interface SubAgentSummary {
  name: string;
  count: number;
  lastActive: string;
  status: string;
}

/** 子历史在 `controller.childHistories` 里的键，必须与 chatController 内部一致。 */
export function childHistoryKey(sessionId: string, worker: string): string {
  return JSON.stringify([sessionId, worker]);
}

export function buildSubAgentSummaries(
  groupNames: readonly string[],
  messages: readonly ChatMessage[],
): SubAgentSummary[] {
  const agents = new Map<string, SubAgentSummary>();

  for (const rawName of groupNames) {
    const name = rawName?.trim();
    if (name && !agents.has(name)) agents.set(name, { name, count: 0, lastActive: '', status: '' });
  }

  for (const message of messages) {
    if (message.isSubTalk !== 1) continue;
    const name = message.WindowName?.trim();
    if (!name) continue;
    const existing = agents.get(name);
    if (existing) {
      existing.count += 1;
      if (message.time) existing.lastActive = message.time;
      if (message.status) existing.status = message.status;
      continue;
    }
    agents.set(name, {
      name,
      count: 1,
      lastActive: message.time || '',
      status: message.status || '',
    });
  }

  return Array.from(agents.values());
}

/** 某个专家在这个会话里的本地消息（子窗口自己产生的那些）。 */
export function collectChildMessages(
  messages: readonly ChatMessage[],
  worker: string,
): ChatMessage[] {
  return messages.filter((message) => message.isSubTalk === 1 && message.WindowName?.trim() === worker.trim());
}
