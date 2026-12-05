import type { ConversationMessage, ToolResultImage, ToolResultInfo, ToolUseInfo } from '../../../shared/types';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TMP_PATHS } from '../../../shared/identity';
import { ListedHistoryProvider } from './agent-history-listing';
import { externalizeImages } from './conversation-images';
import { imageMediaType, splitNativeImageNotes } from './hermes-image-hints';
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

const STEER_OPEN = /^\[OUT-OF-BAND USER MESSAGE[^\]]*\]\s*/;
const STEER_CLOSE = /\s*\[\/OUT-OF-BAND USER MESSAGE\]\s*$/;
const INTERNAL_MARKER = /__HERMES_[A-Z]+_[0-9a-f]+__/g;

/** What a person sent mid-turn, without the wrapper Hermes delivers it in. */
export function unwrapSteer(content: string): string {
  return content.replace(STEER_OPEN, '').replace(STEER_CLOSE, '').trim();
}

/**
 * The one line a gateway-written row stands for: Hermes's own `display_text`
 * when it left one, else the first line of the content with its internal
 * markers taken out.
 */
export function noticeText(row: Row): string {
  const meta = typeof row.display_metadata === 'string' ? safeJson(row.display_metadata) : undefined;
  const display = meta && typeof meta.display_text === 'string' ? meta.display_text.trim() : '';
  if (display) return display;
  const first = text(row.content)
    .split('\n')
    .map((line) => line.replace(INTERNAL_MARKER, '').trim())
    .find((line) => line && !line.startsWith('[INTERNAL NOTIFICATION'));
  return (first ?? '').replace(/^\[/, '').replace(/\]$/, '');
}

function safeJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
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
 * Hermes message rows as Claude-shaped turns. `display_kind` is honoured:
 * `hidden` rows are not shown, and a user row the gateway wrote becomes a
 * notice. The rows are OpenAI chat messages: `user`, `assistant` (text
 * and/or `tool_calls` JSON), and `tool` with the `tool_call_id` it answers -
 * the shape `ConversationViewer` pairs by `toolUseId` once the result is put
 * on a user turn.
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
    const kind = typeof row.display_kind === 'string' && row.display_kind ? row.display_kind : undefined;
    if (kind === 'hidden') continue;

    // A user row Hermes wrote itself (a background process finishing, a
    // delegation returning) is a turn to the agent but nobody's words: one
    // line, shown as a notice. A message sent mid-turn (`steer`) is the
    // person's, delivered inside a wrapper.
    if (row.role === 'user' && kind && kind !== 'steer') {
      const notice = noticeText(row);
      if (!notice) continue;
      flush();
      result.push({ role: 'user', content: notice, id: String(row.id), timestamp: secondsToIso(row.timestamp), system: true });
      continue;
    }

    if (row.role === 'user') {
      const body = kind === 'steer' ? unwrapSteer(text(row.content)) : text(row.content);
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
  constructor(
    private readonly store = new HermesSessionStore(),
    /** Where attached images are written out, for tests that cannot use /tmp. */
    private readonly imagesDir: string = TMP_PATHS.imagesDir,
  ) {
    super('hermes');
  }

  protected listSessions(): Promise<HermesSessionInfo[]> {
    return this.store.listSessions();
  }

  async getConversation(sessionId: string): Promise<ConversationMessage[]> {
    const messages = parseHermesMessages(await this.store.getMessageRows(sessionId));
    await attachNativeImages(messages);
    // The images are read into bytes here, so they are written out and served
    // by name: the phone polls this every few seconds, and base64 in every
    // reply is the payload the file route exists to avoid.
    return externalizeImages(messages, this.imagesDir);
  }
}

/** A local image file read into a `ToolResultImage`, or null when it is not one. */
async function readImageFile(path: string): Promise<ToolResultImage | null> {
  const mediaType = imageMediaType(path);
  if (!mediaType) return null;
  try {
    return { mediaType, data: (await readFile(path)).toString('base64') };
  } catch {
    return null;
  }
}

/**
 * Turn Hermes's image notes on a user turn into drawn images: the paths and
 * client-sent names are read and attached, and the notes come out of the words.
 * A turn whose files are all gone is left as it was, so an unreadable image
 * still says something rather than showing nothing.
 */
async function attachNativeImages(messages: ConversationMessage[]): Promise<void> {
  for (const message of messages) {
    if (message.role !== 'user' || message.system) continue;
    const { text, paths, names } = splitNativeImageNotes(message.content);
    if (paths.length === 0 && names.length === 0) continue;
    // A `[User attached image:]` names a basename in this server's upload
    // directory (the same one `/api/images` serves); a path note is already
    // absolute, on the machine the conversation runs on.
    const sources = [...paths, ...names.map((name) => join(TMP_PATHS.imagesDir, name))];
    const images = (await Promise.all(sources.map(readImageFile))).filter(
      (image): image is ToolResultImage => image !== null,
    );
    if (images.length === 0) continue;
    message.content = text;
    message.images = [...(message.images ?? []), ...images];
  }
}
