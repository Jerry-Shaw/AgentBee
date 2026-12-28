import type { ChatMessage, MemoryRecord, MessageRole, RemoteSession } from '../protocol/types';
import { decodeMemoryData } from '../protocol/memoryData';
import { matchesHistoryIdentity, remainingLiveOutput, sameHistoryContext } from '../utils/historyIdentity';
import { historyPrecedesBlock, unmatchedBlockPlacement } from '../utils/historyPlacement';

/**
 * 历史记录 ↔ 本地消息的合并规则。**框架无关**、纯函数。
 *
 * 这里原本长在 App.vue 的 script 里（那不是它该待的地方）。搬出来是为了让 React 版的
 * ChatPane 能直接复用，且能被单测覆盖。规则本身一条没改：
 * - 本地消息的位置是**顺序锚点**，合并时先匹配再删除任何东西；
 * - 服务端记录按 `create_id` 排序去重；
 * - 未匹配上的本地轮次要整块插入（不允许历史把 user / loading 的一对拆开）；
 * - 工具调用段落合并进下一条 assistant 回复，但绝不把历史工具记录折进正在流的 assistant。
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function toNonNegativeInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function parseMemoryRecords(value: unknown): MemoryRecord[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item) => {
    if (!isRecord(item)) return [];
    const createId = Number(item.create_id);
    if (!Number.isSafeInteger(createId) || createId <= 0) return [];

    const role = typeof item.role === 'string' && ['user', 'assistant', 'system', 'tool'].includes(item.role)
      ? item.role as MessageRole
      : 'system';
    const time = typeof item.create_time === 'string' && item.create_time
      ? item.create_time : new Date(Math.floor(createId / 1000)).toLocaleString('zh-CN');
    const messageId = (typeof item.message_id === 'string' ? item.message_id.trim() : '')
      || (typeof item.messageId === 'string' ? item.messageId.trim() : '') || undefined;
    const payload = 'data' in item ? decodeMemoryData(item.data, createId, time) : undefined;
    if (payload) {
      payload.messageId = messageId;
      if (typeof item.WindowName === 'string') payload.WindowName = item.WindowName;
      if (typeof item.isSubTalk === 'number') payload.isSubTalk = item.isSubTalk;
      const source = (event: NonNullable<ChatMessage['toolEvents']>[number]) => {
        event.memoryCreateId = createId;
        event.calls?.forEach(source);
      };
      payload.toolEvents?.forEach(source);
    }
    const content = typeof item.content === 'string'
      ? item.content
      : JSON.stringify(item.content ?? '', null, 2);

    return [{
      messageId,
      content: payload?.content ?? content,
      payload,
      rawData: JSON.stringify(item.data),
      worker_name: typeof item.worker_name === 'string' ? item.worker_name : undefined,
      create_id: createId,
      create_time: typeof item.create_time === 'string' && item.create_time
        ? item.create_time
        : new Date(Math.floor(createId / 1000)).toLocaleString('zh-CN'),
      level: typeof item.level === 'string' ? item.level : 'misc',
      role,
    }];
  });
}

/** 解析后端 listSessions 的返回，容错掉任何缺 session_id 的脏数据。 */
export function parseRemoteSessions(value: unknown): RemoteSession[] {
  const list = Array.isArray(value) ? value : [];
  const seen = new Set<string>();

  return list.flatMap((item) => {
    if (!isRecord(item)) return [];
    const id = String(item.session_id ?? item.sessionId ?? item.id ?? '').trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);

    const name = [item.session_name, item.sessionName, item.name]
      .find((candidate): candidate is string => typeof candidate === 'string' && candidate.trim() !== '');
    const time = [item.create_time, item.createTime, item.created_at]
      .find((candidate) => typeof candidate === 'string' || typeof candidate === 'number');
    const lastTime = [item.last_time, item.lastTime, item.updated_at, item.update_time]
      .find((candidate) => typeof candidate === 'string' || typeof candidate === 'number');

    return [{
      session_id: id,
      session_name: name,
      create_time: time as string | number | undefined,
      last_time: lastTime as string | number | undefined,
    }];
  });
}

export function sortUniqueMemoryRecords(records: MemoryRecord[]): MemoryRecord[] {
  const uniqueRecords = new Map<number, MemoryRecord>();
  records.forEach((record) => uniqueRecords.set(record.create_id, record));
  return Array.from(uniqueRecords.values())
    .sort((left, right) => left.create_id - right.create_id);
}

export function memoryRecordListsEqual(left: MemoryRecord[], right: MemoryRecord[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((record, index) => {
    const candidate = right[index];
    return record.create_id === candidate.create_id &&
      record.create_time === candidate.create_time &&
      record.role === candidate.role &&
      record.level === candidate.level &&
      record.content === candidate.content &&
      record.messageId === candidate.messageId &&
      record.rawData === candidate.rawData &&
      record.worker_name === candidate.worker_name;
  });
}

export function mergeLocalAndMemoryMessages(
  localMessages: ChatMessage[],
  records: MemoryRecord[],
  onMatch?: (record: MemoryRecord, local: ChatMessage) => void,
): ChatMessage[] {
  // Match before removing anything: local positions are ordering anchors.
  const matches = new Map<number, number[]>();
  const owners = new Map<number, number>();
  // Reserve every ID match before allowing content-based fallback.
  localMessages.forEach((local, localIndex) => {
    if (!local.messageId) return;
    const indices: number[] = [];
    records.forEach((record, recordIndex) => {
      if (owners.has(recordIndex) || !matchesHistoryIdentity(local, record)) return;
      indices.push(recordIndex);
      owners.set(recordIndex, localIndex);
      onMatch?.(record, local);
    });
    if (indices.length) matches.set(localIndex, indices);
  });

  localMessages.forEach((local, localIndex) => {
    if (matches.has(localIndex)) return;
    const assistant = local.role === 'assistant';
    if (!assistant && local.status === 'loading') return;
    let start = 0;
    if (assistant) {
      for (let j = localIndex - 1; j >= 0; j--) {
        if (localMessages[j].role !== 'user') continue;
        const anchor = matches.get(j);
        if (!anchor) return;
        start = anchor[anchor.length - 1] + 1;
        break;
      }
      if (!start) {
        for (let j = records.length - 1; j >= 0; j--) {
          if (records[j].role === 'user') { start = j + 1; break; }
        }
      }
    }
    const end = assistant ? records.findIndex((r, i) => i >= start && r.role === 'user') : -1;
    const signature = getMessageSignature(local.role, local.content);
    const index = records.findIndex((record, i) => !owners.has(i)
      && i >= start && (end < 0 || i < end)
      && (assistant || !local.messageId || !record.messageId)
      && record.role === local.role && record.content.trim().length > 0
      && getMessageSignature(record.role, record.content) === signature
      && sameHistoryContext(local, record));
    if (index < 0) return;
    matches.set(localIndex, [index]);
    owners.set(index, localIndex);
    onMatch?.(records[index], local);
  });

  const messages: ChatMessage[] = [];
  let recordCursor = 0;
  const emitHistoryThrough = (end: number) => {
    while (recordCursor <= end) {
      const index = recordCursor++;
      const message = memoryRecordToChatMessage(records[index]);
      const owner = owners.get(index);
      const group = owner === undefined ? undefined : matches.get(owner);
      // Retain the local view key when one local node becomes history.
      if (owner !== undefined && group?.length === 1) {
        message.id = localMessages[owner].id;
      }
      messages.push(message);
    }
  };

  let unmatchedBlockEnd = 0;
  localMessages.forEach((local, localIndex) => {
    const indices = matches.get(localIndex);
    if (indices) {
      emitHistoryThrough(indices[indices.length - 1]);
      if (local.role === 'assistant') {
        // A saved tool step is not proof that the entire assistant turn is saved.
        // Keep only output not covered by the snapshot, without mutating storage.
        const remainder = remainingLiveOutput(local, indices.map(index => records[index]));
        const hasRemainder = Boolean(remainder.content || remainder.think
          || remainder.toolEvents?.length || remainder.images?.length || remainder.files?.length);
        // 已落库的同轮正文已覆盖本地输出，不再追加空的等待气泡。仅工具步骤仍可继续等待。
        const savedReply = indices.some(index => Boolean(records[index].content.trim()));
        if (hasRemainder || (local.status === 'loading' && !savedReply)) {
          messages.push({ ...remainder, id: `${local.id}-live-tail`, isRemoteHistory: false });
        }
      }
      return;
    }
    // Place unmatched turns as indivisible blocks: stale cached turns belong
    // before newer history, but history must not split a user/loading pair.
    if (localIndex >= unmatchedBlockEnd) {
      const block = unmatchedBlockPlacement(localMessages, localIndex, index => matches.has(index));
      unmatchedBlockEnd = block.end;
      // A saved user/tool step may already anchor this live turn. Keep its
      // unanchored continuation adjacent rather than draining newer history.
      const continuesAnchoredTurn = local.role !== 'user'
        && localIndex > 0 && matches.has(localIndex - 1);
      while (!continuesAnchoredTurn && recordCursor < records.length) {
        const owner = owners.get(recordCursor);
        if (owner !== undefined && owner > localIndex) break;
        if (!historyPrecedesBlock(records[recordCursor].create_time, block)) break;
        emitHistoryThrough(recordCursor);
      }
    }
    // Keep local insertion order, including the user question and its loading
    // assistant. Do not sort them independently by client/server wall clocks.
    messages.push(local);
  });
  emitHistoryThrough(records.length - 1);
  return groupToolMessages(messages);
}

function joinThink(parts: Array<string | undefined>): string {
  return parts.map((part) => (part || '').trim()).filter(Boolean).join('\n\n');
}

/** Accumulate consecutive intermediate thinking/tool records into the next assistant response. */
export function groupToolMessages(messages: ChatMessage[]): ChatMessage[] {
  const grouped: ChatMessage[] = [];
  let pending: ChatMessage | undefined;
  const hasFinalOutput = (message: ChatMessage) =>
    Boolean(
      message.content?.trim()
      || message.images?.length
      || message.files?.length
      || message.attachments?.length
      || message.statusMessage?.trim()
      || message.status === 'stopped'
      || message.status === 'error',
    );
  const isAssistantOrTool = (message: ChatMessage) =>
    message.role === 'assistant' || message.role === 'tool';
  const combine = (target: ChatMessage, prefix: ChatMessage): ChatMessage => {
    const toolEvents = [...(prefix.toolEvents || []), ...(target.toolEvents || [])];
    const think = joinThink([prefix.think, target.think]);
    const renderKey = prefix.renderKey || prefix.id;
    return {
      ...target,
      renderKey,
      ...(think ? { think } : {}),
      ...(toolEvents.length ? { toolEvents } : {}),
    };
  };
  const flush = () => {
    if (pending) grouped.push(pending);
    pending = undefined;
  };

  for (const message of messages) {
    // Mirror the streaming rule: process-only bubbles (thinking and/or tool calls
    // without final content) keep accumulating into the next assistant bubble, and
    // only a user bubble (or a conversation-context change) starts a new bubble.
    const compatible = pending && isAssistantOrTool(message) &&
      pending.WindowName === message.WindowName &&
      pending.isSubTalk === message.isSubTalk &&
      (!pending.sender || !message.sender || pending.sender === message.sender);
    if (pending && !compatible) flush();

    const processOnly = isAssistantOrTool(message) && !hasFinalOutput(message) &&
      Boolean(message.toolEvents?.length || message.think?.trim());
    if (processOnly) {
      pending = pending
        ? combine(message, pending)
        : {
          ...message,
          ...(message.toolEvents?.length ? { toolEvents: [...message.toolEvents] } : {}),
        };
      continue;
    }

    if (pending && message.role === 'assistant' && hasFinalOutput(message)) {
      grouped.push(combine(message, pending));
      pending = undefined;
      continue;
    }

    flush();
    grouped.push(message);
  }
  flush();
  return grouped;
}

export function memoryRecordToChatMessage(record: MemoryRecord): ChatMessage {
  return {
    id: `memory-${record.create_id}`,
    messageId: record.messageId,
    role: record.role,
    ...record.payload,
    content: record.content,
    sender: record.payload?.sender || record.worker_name,
    senderName: record.payload?.senderName || record.worker_name,
    time: record.create_time,
    status: record.role === 'assistant' ? 'done' : undefined,
    memoryCreateId: record.create_id,
    isRemoteHistory: true,
  };
}

export function getMessageSignature(
  role: ChatMessage['role'],
  content: string,
): string {
  return `${role}\u0000${content.replace(/\r\n/g, '\n').trim()}`;
}
