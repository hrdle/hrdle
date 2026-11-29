import type { ConversationMessage, ToolResultInfo, ToolUseInfo } from '../../../shared/types';
import { ListedHistoryProvider } from './agent-history-listing';
import { HermesSessionStore, type HermesSessionInfo } from './hermes';

type Row = Record<string, unknown>;

function text(value: unknown): string {
  if (typeof value !== 'string') return '';
  // Multimodal turns are stored as the provider's content-part list.
  if (value.startsWith('[')) {
    try {
      const parts = JSON.parse(value) as Array<{ type?: unknown; text?: unknown }>;
      if (Array.isArray(parts)) {
        return parts
          .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
          .map((p) => p.text as string)
          .join('\n')
          .trim();
      }
    } catch {
      // plain text that happens to start with a bracket
    }
  }
  return value.trim();
}

function toolCalls(raw: unknown): ToolUseInfo[] {
  if (typeof raw !== 'string' || !raw) return [];
  let calls: unknown;
  try {
    calls = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(calls)) return [];
  const result: ToolUseInfo[] = [];
  for (const call of calls as Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>) {
    const id = typeof call?.id === 'string' ? call.id : '';
    const name = typeof call?.function?.name === 'string' ? call.function.name : 'tool';
    let input: Record<string, unknown> = {};
    const args = call?.function?.arguments;
    if (typeof args === 'string') {
      try {
        const parsed = JSON.parse(args);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
      } catch {
        input = { arguments: args };
      }
    } else if (args && typeof args === 'object') {
      input = args as Record<string, unknown>;
    }
    result.push({ id, name, input });
  }
  return result;
}

function secondsToIso(value: unknown): string | undefined {
  return typeof value === 'number' && value > 0 ? new Date(value * 1000).toISOString() : undefined;
}

/**
 * Hermes message rows as Claude-shaped turns. The rows are OpenAI chat
 * messages: `user`, `assistant` (text and/or `tool_calls` JSON), and `tool`
 * with the `tool_call_id` it answers - the shape `ConversationViewer` pairs by
 * `toolUseId` once the result is put on a user turn.
 *
 * Compaction keeps history in place: archived rows (`active = 0`) stay, and
 * the retained context is re-inserted as live copies carrying the same
 * `message_uid`. So rows are read in id order and a uid seen once is not shown
 * again; the summary compaction injects (`_compressed_summary`) is nobody's
 * words and is dropped.
 */
export function parseHermesMessages(rows: Row[]): ConversationMessage[] {
  const result: ConversationMessage[] = [];
  const seen = new Set<string>();
  let current: ConversationMessage | null = null;

  const flush = () => {
    if (current && (current.content || current.toolUse?.length || current.toolResult?.length || current.thinking)) {
      result.push(current);
    }
    current = null;
  };
  const turn = (role: 'user' | 'assistant', row: Row): ConversationMessage => {
    if (current?.role !== role) {
      flush();
      current = { role, content: '', id: String(row.id), timestamp: secondsToIso(row.timestamp) };
    }
    return current as ConversationMessage;
  };

  for (const row of rows) {
    const uid = typeof row.message_uid === 'string' ? row.message_uid : undefined;
    if (uid) {
      if (seen.has(uid)) continue;
      seen.add(uid);
    }
    if (row._compressed_summary) continue;

    if (row.role === 'user') {
      const body = text(row.content);
      if (!body) continue;
      const t = turn('user', row);
      t.content = t.content ? `${t.content}\n\n${body}` : body;
    } else if (row.role === 'assistant') {
      const t = turn('assistant', row);
      const thinking = text(row.reasoning_content) || text(row.reasoning);
      if (thinking) t.thinking = t.thinking ? `${t.thinking}\n\n${thinking}` : thinking;
      const body = text(row.content);
      if (body) t.content = t.content ? `${t.content}\n\n${body}` : body;
      const calls = toolCalls(row.tool_calls);
      if (calls.length) t.toolUse = [...(t.toolUse ?? []), ...calls];
    } else if (row.role === 'tool') {
      const t = turn('user', row);
      const result: ToolResultInfo = {
        toolUseId: typeof row.tool_call_id === 'string' ? row.tool_call_id : '',
        toolName: typeof row.tool_name === 'string' ? row.tool_name : undefined,
        output: typeof row.content === 'string' ? row.content : '',
      };
      t.toolResult = [...(t.toolResult ?? []), result];
    }
  }
  flush();
  return result;
}

/** Hermes session history across the default store and every profile's. */
export class HermesHistoryService extends ListedHistoryProvider<HermesSessionInfo> {
  constructor(private readonly store = new HermesSessionStore()) {
    super('hermes');
  }

  protected listSessions(): Promise<HermesSessionInfo[]> {
    return this.store.listSessions();
  }

  async getConversation(sessionId: string): Promise<ConversationMessage[]> {
    return parseHermesMessages(await this.store.getMessageRows(sessionId));
  }
}
