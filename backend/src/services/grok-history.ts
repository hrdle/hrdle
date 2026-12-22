import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversationMessage, ToolResultInfo, ToolUseInfo } from '../../../shared/types';
import { ListedHistoryProvider } from './agent-history-listing';
import { GrokSessionStore, type GrokSessionInfo } from './grok';
import { parseTranscript, type TranscriptFormat, type TranscriptParser, type TranscriptSource } from './transcript-pages';

interface GrokChatRecord {
  type?: string;
  content?: unknown;
  synthetic_reason?: string;
  prompt_index?: number;
  tool_calls?: Array<{ id?: string; name?: string; arguments?: string }>;
  tool_call_id?: string;
}

/** Flatten a Grok content field (plain string or `[{type:'text',text}]` parts). */
function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/** Headless (`grok -p`) prompts arrive wrapped in `<user_query>` tags. */
function stripUserQueryWrapper(text: string): string {
  const match = text.match(/^\s*<user_query>\n?([\s\S]*?)\n?<\/user_query>\s*$/);
  return match ? match[1] : text;
}

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : { value };
  } catch {
    return { raw };
  }
}

/** A prompt the person gave, rather than context Grok put in their place. */
const isPrompt = (record: GrokChatRecord) => record.synthetic_reason === undefined && record.prompt_index !== undefined;

function createGrokParser(): TranscriptParser<GrokChatRecord> {
  const messages: ConversationMessage[] = [];
  let current: ConversationMessage | null = null;
  const callIdToName = new Map<string, string>();
  let first: number | undefined;

  const add = (message: ConversationMessage) => {
    messages.push(message);
    first = messages.length - 1;
  };
  const ensureRole = (role: 'user' | 'assistant'): ConversationMessage => {
    if (current?.role !== role) {
      current = { role, content: '' };
      add(current);
    }
    first = messages.length - 1;
    return current;
  };

  const read = (record: GrokChatRecord): void => {
    if (record.type === 'user') {
      if (!isPrompt(record)) return;
      current = null;
      const content = stripUserQueryWrapper(contentText(record.content)).trim();
      if (content) add({ role: 'user', content });
      return;
    }

    if (record.type === 'assistant') {
      const content = contentText(record.content);
      const toolCalls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
      if (!content && toolCalls.length === 0) return;
      const turn = ensureRole('assistant');
      if (content) {
        turn.content = turn.content ? `${turn.content}\n\n${content}` : content;
      }
      for (const call of toolCalls) {
        const id = typeof call.id === 'string' ? call.id : '';
        const name = typeof call.name === 'string' ? call.name : 'tool';
        if (id) callIdToName.set(id, name);
        const tool: ToolUseInfo = { id, name, input: parseToolArguments(call.arguments) };
        turn.toolUse = turn.toolUse ? [...turn.toolUse, tool] : [tool];
      }
      return;
    }

    if (record.type === 'tool_result') {
      const callId = typeof record.tool_call_id === 'string' ? record.tool_call_id : '';
      const turn = ensureRole('user');
      const result: ToolResultInfo = {
        toolUseId: callId,
        toolName: callIdToName.get(callId),
        output: contentText(record.content),
      };
      turn.toolResult = turn.toolResult ? [...turn.toolResult, result] : [result];
    }
  };

  return {
    messages,
    push(record) {
      first = undefined;
      read(record);
      return first;
    },
  };
}

/**
 * Collapse a Grok `chat_history.jsonl` into Claude-shaped conversation turns:
 *  - `user` with `prompt_index`      → role=user (real prompts; records with a
 *    `synthetic_reason` or no index are injected context, not conversation)
 *  - `assistant`                     → role=assistant text + ToolUseInfo from
 *    `tool_calls`
 *  - `tool_result`                   → ToolResultInfo on a user turn (toolName
 *    resolved from the matching tool_call id)
 *  - `system` / `reasoning`          → dropped (reasoning is encrypted)
 */
export const grokFormat: TranscriptFormat<GrokChatRecord> = {
  read(line) {
    try {
      return (JSON.parse(line) as GrokChatRecord | null) ?? undefined;
    } catch {
      return undefined;
    }
  },
  place(record) {
    if (record.type === 'user') return isPrompt(record) ? 'turn' : undefined;
    if (record.type === 'assistant') return 'message';
    return record.type === 'tool_result' ? 'result' : undefined;
  },
  calls: (record) => ({
    made: Array.isArray(record.tool_calls) ? record.tool_calls.flatMap((call) => call?.id ?? []) : [],
    answered: record.type === 'tool_result' && record.tool_call_id ? [record.tool_call_id] : [],
  }),
  parser: createGrokParser,
};

export const parseGrokChatHistory = (text: string): ConversationMessage[] => parseTranscript(grokFormat, text);

/** Reads Grok Build session history from `~/.grok/sessions`. */
export class GrokHistoryService extends ListedHistoryProvider<GrokSessionInfo> {
  constructor(private readonly store = new GrokSessionStore()) {
    super('grok');
  }

  protected listSessions(): Promise<GrokSessionInfo[]> {
    return this.store.listSessions();
  }

  async getConversation(sessionId: string): Promise<ConversationMessage[]> {
    const session = await this.store.findSession(sessionId);
    if (!session) return [];
    try {
      const text = await readFile(join(session.dir, 'chat_history.jsonl'), 'utf8');
      return parseGrokChatHistory(text);
    } catch {
      return [];
    }
  }

  async getTranscript(sessionId: string): Promise<TranscriptSource | undefined> {
    const session = await this.store.findSession(sessionId);
    return session ? { path: join(session.dir, 'chat_history.jsonl'), format: grokFormat } : undefined;
  }
}
