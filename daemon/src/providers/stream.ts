import type { AgentEvent } from '../protocol';

interface StreamEventLike {
  type?: string;
  index?: number;
  content_block?: { type?: string; name?: string };
  delta?: { type?: string; text?: string; thinking?: string };
}

/**
 * Normalize Anthropic-style raw SSE events (`stream_event` lines from `--include-partial-messages`)
 * into litebuddy AgentEvents. Both CodeBuddy and Claude Code share this event shape.
 */
export function parseStreamEvent(msg: Record<string, unknown>): AgentEvent[] {
  const ev = msg.event as StreamEventLike | undefined;
  if (!ev || typeof ev !== 'object') return [];
  const type = ev.type;
  if (type === 'content_block_start') {
    const blockType = ev.content_block?.type;
    if (blockType === 'thinking' || blockType === 'redacted_thinking') {
      return [{ type: 'thinking.start' }];
    }
    // A new text/tool block means the preceding thinking block has finished
    return [{ type: 'thinking.end' }];
  }
  if (type === 'content_block_delta') {
    const delta = ev.delta;
    if (!delta) return [];
    if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
      return [{ type: 'thinking.delta', text: delta.thinking }];
    }
    if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
      return [{ type: 'text.delta', text: delta.text }];
    }
    return [];
  }
  if (type === 'message_delta' || type === 'message_stop') {
    return [{ type: 'thinking.end' }];
  }
  return [];
}
