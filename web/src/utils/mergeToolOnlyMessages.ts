import type { ChatMessage, ToolEvent } from '../protocol/types';

function joinThink(parts: Array<string | undefined>): string {
  return parts.map(part => (part || '').trim()).filter(Boolean).join('\n\n');
}

/** Display-only grouping: never mutate stored messages or cross a conversation boundary. */
export function mergeToolOnlyMessages(messages: ChatMessage[], options: { childWindow?: boolean } = {}): ChatMessage[] {
  const output: ChatMessage[] = [];
  let pending: ChatMessage[] = [];

  // Intermediate assistant steps carry reasoning and/or tool calls without final output.
  function isProcessOnly(message: ChatMessage): boolean {
    return message.role === 'assistant'
      && Boolean(message.toolEvents?.length || message.think?.trim())
      && !message.content?.trim()
      && !message.images?.length && !message.files?.length && !message.attachments?.length
      && !message.statusMessage?.trim() && message.status !== 'stopped' && message.status !== 'error';
  }

  function sameContext(left: ChatMessage, right: ChatMessage): boolean {
    // A process-only bubble merges forward into the next assistant bubble — content,
    // reasoning, or another tool step — mirroring the memory-render grouping.
    // Only a user bubble or a conversation-context change breaks the run; the
    // transport messageId is intentionally NOT a boundary here.
    if (right.role !== 'assistant') return false;
    if (options.childWindow) return (left.WindowName || '') === (right.WindowName || '');
    if ((left.isSubTalk || 0) !== (right.isSubTalk || 0)) return false;
    if ((left.WindowName || '') !== (right.WindowName || '')) return false;
    const leftSender = left.senderName || left.sender;
    const rightSender = right.senderName || right.sender;
    if (leftSender && rightSender && leftSender !== rightSender) return false;
    return true;
  }

  function combine(target: ChatMessage, prefix: ChatMessage[]): ChatMessage {
    const toolEvents = [...prefix.flatMap(message => message.toolEvents || []), ...(target.toolEvents || [])];
    const think = joinThink([...prefix.map(message => message.think), target.think]);
    const renderKey = prefix.length ? (prefix[0].renderKey || prefix[0].id) : target.renderKey;
    return {
      ...target,
      ...(renderKey ? { renderKey } : {}),
      ...(think ? { think } : {}),
      ...(toolEvents.length ? { toolEvents } : {}),
    };
  }

  function flush() {
    if (!pending.length) return;
    output.push(combine(pending[pending.length - 1], pending.slice(0, -1)));
    pending = [];
  }

  for (const source of messages) {
    const hasMissingCreateId = (event: ToolEvent): boolean => (
      event.memoryCreateId === undefined || Boolean(event.calls?.some(hasMissingCreateId))
    );
    const withSource = (event: ToolEvent): ToolEvent => ({
      ...event,
      memoryCreateId: event.memoryCreateId ?? source.memoryCreateId,
      calls: event.calls?.map(withSource),
    });
    const message = source.toolEvents?.length
      && source.memoryCreateId !== undefined
      && source.toolEvents.some(hasMissingCreateId)
      ? { ...source, toolEvents: source.toolEvents.map(withSource) } : source;
    // Main-process bubbles are not targets; keep pending child tools for the next reply.
    if (options.childWindow && message.role === 'assistant' && message.sender === 'AgentBee') {
      if (pending.length && (pending[0].WindowName || '') !== (message.WindowName || '')) flush();
      output.push(message);
      continue;
    }
    if (pending.length && !sameContext(pending[pending.length - 1], message)) flush();
    if (isProcessOnly(message)) {
      pending.push(message);
    } else if (pending.length) {
      output.push(combine(message, pending));
      pending = [];
    } else {
      output.push(message);
    }
  }
  flush();
  return output;
}