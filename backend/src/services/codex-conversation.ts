import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import type { ConversationMessage, ToolUseInfo, ToolResultInfo } from '../../../shared/types';

interface RolloutEvent {
  timestamp?: string;
  type?: string;
  payload?: {
    type?: string;
    message?: string;
    name?: string;
    arguments?: string;
    call_id?: string;
    output?: string;
    item?: RolloutItem;
  };
}

/** `event_msg/item_completed`'s item; only the fields read here. */
interface RolloutItem {
  type?: string;
  id?: string;
  content?: Array<{ type?: string; text?: string }>;
  command?: unknown;
  cwd?: string;
  aggregated_output?: string;
  stdout?: string;
  stderr?: string;
  status?: string;
  changes?: Record<string, unknown>;
  kind?: string;
  query?: string;
  action?: unknown;
  results?: Array<{ title?: string; url?: string }>;
}

interface ThreadRow {
  rollout_path: string | null;
}

function parseFunctionArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : { value };
  } catch {
    return { raw };
  }
}

function itemText(item: RolloutItem): string {
  if (!Array.isArray(item.content)) return '';
  return item.content
    .map(part => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n');
}

/** Codex runs every command as `[shell, -lc, script]`; the script is what was asked for. */
function commandText(command: unknown): string {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command)) return '';
  const argv = command.filter((a): a is string => typeof a === 'string');
  if (argv.length === 3 && (argv[1] === '-lc' || argv[1] === '-c')) return argv[2];
  return argv.join(' ');
}

function itemFailed(item: RolloutItem): boolean {
  return typeof item.status === 'string' && item.status !== 'completed';
}

/** A tool item as the call and its result, or null for an item that is not a tool. */
function toolFromItem(item: RolloutItem): { use: ToolUseInfo; result: ToolResultInfo } | null {
  const id = typeof item.id === 'string' ? item.id : '';
  let use: ToolUseInfo;
  let output: string;
  switch (item.type) {
    case 'CommandExecution': {
      const input: Record<string, unknown> = { cmd: commandText(item.command) };
      if (typeof item.cwd === 'string') input.workdir = item.cwd.replace(/^file:\/\//, '');
      use = { id, name: 'exec_command', input };
      output = item.aggregated_output || [item.stdout, item.stderr].filter(Boolean).join('\n');
      break;
    }
    case 'FileChange': {
      const changes = item.changes && typeof item.changes === 'object' ? item.changes : {};
      const paths = Object.keys(changes);
      use = { id, name: 'apply_patch', input: { path: paths[0] ?? '', changes } };
      output = [item.stdout, item.stderr].filter(Boolean).join('\n');
      break;
    }
    case 'Extension': {
      const input: Record<string, unknown> = {};
      if (item.query) input.query = item.query;
      if (item.action !== undefined) input.action = item.action;
      use = { id, name: item.kind || 'extension', input };
      output = (Array.isArray(item.results) ? item.results : [])
        .map(r => [r?.title, r?.url].filter(Boolean).join(' '))
        .filter(Boolean)
        .join('\n');
      break;
    }
    default:
      return null;
  }
  const result: ToolResultInfo = { toolUseId: id, toolName: use.name, output: output ?? '' };
  if (itemFailed(item)) result.isError = true;
  return { use, result };
}

/**
 * Reads conversation messages from a Codex thread's rollout JSONL.
 *
 * Codex emits a stream of events; we collapse them into Claude-shaped
 * conversation turns:
 *  - `event_msg/user_message`            → role=user
 *  - `event_msg/agent_message`           → role=assistant content (multiple
 *    agent_messages between tool calls join with blank lines)
 *  - `response_item/function_call`       → ToolUseInfo on the active
 *    assistant turn
 *  - `response_item/function_call_output`→ ToolResultInfo on the next
 *    user turn (toolName is looked up from the matching call_id)
 *
 * Rollouts from newer Codex CLIs write neither `user_message` nor
 * `agent_message`; each turn's pieces arrive as `event_msg/item_completed`
 * instead, and those items are the only source read for them:
 *  - `UserMessage` / `AgentMessage` → the same turns as above
 *  - `CommandExecution`, `FileChange`, `Extension` → a ToolUseInfo and its
 *    ToolResultInfo at once, paired by the item id
 * The `response_item` copies (`message`, `custom_tool_call`) are left alone:
 * the user `message` carries injected environment context, and a
 * `custom_tool_call` is the JavaScript that drove the tool rather than the
 * command it ran. `function_call` stays read, because a tool such as
 * `request_user_input` still arrives that way and has no item.
 */
export class CodexConversationService {
  private dbPath: string;

  constructor(dbPath = join(homedir(), '.codex', 'state_5.sqlite')) {
    this.dbPath = dbPath;
  }

  async getConversation(threadId: string): Promise<ConversationMessage[]> {
    const rolloutPath = this.lookupRolloutPath(threadId);
    if (!rolloutPath) return [];
    return this.parseRollout(rolloutPath);
  }

  private lookupRolloutPath(threadId: string): string | null {
    if (!existsSync(this.dbPath)) return null;
    let db: Database | undefined;
    try {
      db = new Database(this.dbPath, { readonly: true });
      const row = db.query<ThreadRow, [string]>(
        'SELECT rollout_path FROM threads WHERE id = ? LIMIT 1',
      ).get(threadId);
      return row?.rollout_path ?? null;
    } catch {
      return null;
    } finally {
      db?.close();
    }
  }

  /** Exposed for tests. */
  parseRollout(rolloutPath: string): ConversationMessage[] {
    if (!existsSync(rolloutPath)) return [];
    let text: string;
    try {
      text = readFileSync(rolloutPath, 'utf8');
    } catch {
      return [];
    }

    const messages: ConversationMessage[] = [];
    let current: ConversationMessage | null = null;
    const callIdToName = new Map<string, string>();

    const flush = () => {
      if (!current) return;
      const hasContent = !!current.content || !!current.toolUse?.length || !!current.toolResult?.length;
      if (hasContent) messages.push(current);
      current = null;
    };

    const ensureRole = (role: 'user' | 'assistant', timestamp?: string): ConversationMessage => {
      if (current?.role !== role) {
        flush();
        current = { role, content: '', timestamp };
      }
      return current as ConversationMessage;
    };

    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let event: RolloutEvent;
      try {
        event = JSON.parse(trimmed) as RolloutEvent;
      } catch {
        continue;
      }

      const payload = event.payload;
      if (!payload) continue;
      const ts = event.timestamp;

      if (event.type === 'event_msg' && payload.type === 'user_message') {
        flush();
        const content = typeof payload.message === 'string' ? payload.message : '';
        if (content) messages.push({ role: 'user', content, timestamp: ts });
        continue;
      }

      if (event.type === 'event_msg' && payload.type === 'agent_message') {
        const content = typeof payload.message === 'string' ? payload.message : '';
        if (!content) continue;
        const turn = ensureRole('assistant', ts);
        turn.content = turn.content ? `${turn.content}\n\n${content}` : content;
        turn.timestamp ??= ts;
        continue;
      }

      if (event.type === 'event_msg' && payload.type === 'item_completed' && payload.item) {
        const item = payload.item;
        if (item.type === 'UserMessage') {
          flush();
          const content = itemText(item);
          if (content) messages.push({ role: 'user', content, timestamp: ts });
          continue;
        }
        if (item.type === 'AgentMessage') {
          const content = itemText(item);
          if (!content) continue;
          const turn = ensureRole('assistant', ts);
          turn.content = turn.content ? `${turn.content}\n\n${content}` : content;
          continue;
        }
        const tool = toolFromItem(item);
        if (!tool) continue;
        const call = ensureRole('assistant', ts);
        call.toolUse = call.toolUse ? [...call.toolUse, tool.use] : [tool.use];
        const reply = ensureRole('user', ts);
        reply.toolResult = reply.toolResult ? [...reply.toolResult, tool.result] : [tool.result];
        continue;
      }

      if (event.type === 'response_item' && payload.type === 'function_call') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : '';
        const name = typeof payload.name === 'string' ? payload.name : 'tool';
        if (callId) callIdToName.set(callId, name);
        const turn = ensureRole('assistant', ts);
        const tool: ToolUseInfo = {
          id: callId,
          name,
          input: parseFunctionArguments(payload.arguments),
        };
        turn.toolUse = turn.toolUse ? [...turn.toolUse, tool] : [tool];
        continue;
      }

      if (event.type === 'response_item' && payload.type === 'function_call_output') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : '';
        const output = typeof payload.output === 'string' ? payload.output : '';
        const turn = ensureRole('user', ts);
        const result: ToolResultInfo = {
          toolUseId: callId,
          toolName: callIdToName.get(callId),
          output,
        };
        turn.toolResult = turn.toolResult ? [...turn.toolResult, result] : [result];
      }
    }

    flush();
    return messages;
  }
}
