import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import type { ConversationMessage, ToolResultImage, ToolUseInfo, ToolResultInfo } from '../../../shared/types';
import { externalizeImages } from './conversation-images';

interface RolloutEvent {
  timestamp?: string;
  type?: string;
  payload?: {
    type?: string;
    message?: string;
    name?: string;
    arguments?: string;
    call_id?: string;
    output?: unknown;
    item?: RolloutItem;
    role?: string;
    content?: Array<{ type?: string; text?: string; image_url?: string }>;
    summary?: Array<{ type?: string; text?: string }>;
    local_images?: unknown;
    images?: unknown;
  };
}

/** `event_msg/item_completed`'s item; only the fields read here. */
interface RolloutItem {
  type?: string;
  id?: string;
  content?: Array<{ type?: string; text?: string; path?: string }>;
  command?: unknown;
  path?: string;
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

const DATA_URL = /^data:(image\/[\w.+-]+);base64,(.+)$/s;

function imageFromUrl(url: unknown): ToolResultImage | null {
  if (typeof url !== 'string') return null;
  const m = DATA_URL.exec(url);
  return m ? { mediaType: m[1]!, data: m[2]! } : null;
}

/** The images in a message's or a tool output's parts (`input_image` data URLs). */
function partImages(parts: unknown): ToolResultImage[] {
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part) =>
    part && typeof part === 'object' && (part as { type?: unknown }).type === 'input_image'
      ? [imageFromUrl((part as { image_url?: unknown }).image_url)].filter((i): i is ToolResultImage => i !== null)
      : [],
  );
}

/** A tool output's text: a string as it is, a list of parts as its text parts joined. */
function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (!Array.isArray(output)) return '';
  return output
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
    .filter(Boolean)
    .join('\n');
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
    case 'ImageView': {
      const path = typeof item.path === 'string' ? item.path.replace(/^file:\/\//, '') : '';
      use = { id, name: 'view_image', input: { path } };
      output = '';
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
 * command it ran. Images are the exception, because only those copies carry
 * the bytes: the items name a file (`local_image`, `ImageView`'s `path`) that
 * may be a temporary copy long gone. So the person's images come from the
 * user `message` before its `UserMessage` item, and a `view_image`'s from the
 * `input_image` in the script output that follows it; a script's image with
 * no `view_image` waiting for it is not shown, since nothing says what it is.
 * `reasoning` summaries become the turn's thinking. `function_call` stays read, because a tool such as
 * `request_user_input` still arrives that way and has no item.
 */
export class CodexConversationService {
  private dbPath: string;
  private imagesDir: string | undefined;

  constructor(dbPath = join(homedir(), '.codex', 'state_5.sqlite'), imagesDir?: string) {
    this.dbPath = dbPath;
    this.imagesDir = imagesDir;
  }

  async getConversation(threadId: string): Promise<ConversationMessage[]> {
    const rolloutPath = this.lookupRolloutPath(threadId);
    if (!rolloutPath) return [];
    return externalizeImages(this.parseRollout(rolloutPath), this.imagesDir);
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
    let userImages: ToolResultImage[] = [];
    const awaitingImage: ToolResultInfo[] = [];

    const flush = () => {
      if (!current) return;
      const hasContent = !!current.content || !!current.thinking || !!current.toolUse?.length || !!current.toolResult?.length;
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

      if (event.type === 'response_item' && payload.type === 'message') {
        if (payload.role === 'user') userImages = partImages(payload.content);
        continue;
      }

      if (event.type === 'response_item' && payload.type === 'reasoning') {
        const text = (Array.isArray(payload.summary) ? payload.summary : [])
          .map((part) => (typeof part?.text === 'string' ? part.text : ''))
          .filter(Boolean)
          .join('\n\n');
        if (!text) continue;
        const turn = ensureRole('assistant', ts);
        turn.thinking = turn.thinking ? `${turn.thinking}\n\n${text}` : text;
        continue;
      }

      if (event.type === 'event_msg' && payload.type === 'user_message') {
        flush();
        const content = typeof payload.message === 'string' ? payload.message : '';
        const attached = [payload.local_images, payload.images].some((list) => Array.isArray(list) && list.length > 0);
        const images = attached ? userImages : [];
        userImages = [];
        if (content || images.length) messages.push({ role: 'user', content, timestamp: ts, ...(images.length ? { images } : {}) });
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
          const attached = Array.isArray(item.content) && item.content.some((part) => part?.type === 'local_image' || part?.type === 'image');
          const images = attached ? userImages : [];
          userImages = [];
          if (content || images.length) messages.push({ role: 'user', content, timestamp: ts, ...(images.length ? { images } : {}) });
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
        if (item.type === 'ImageView') awaitingImage.push(tool.result);
        continue;
      }

      if (event.type === 'response_item' && payload.type === 'custom_tool_call_output') {
        for (const image of partImages(payload.output)) {
          const result = awaitingImage.shift();
          if (!result) break;
          result.images = [...(result.images ?? []), image];
        }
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
        const turn = ensureRole('user', ts);
        const result: ToolResultInfo = {
          toolUseId: callId,
          toolName: callIdToName.get(callId),
          output: outputText(payload.output),
        };
        const images = partImages(payload.output);
        if (images.length) result.images = images;
        turn.toolResult = turn.toolResult ? [...turn.toolResult, result] : [result];
      }
    }

    flush();
    return messages;
  }
}
