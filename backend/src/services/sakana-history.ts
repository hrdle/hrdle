import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { TMP_PATHS } from '../../../shared/identity';
import type { ConversationMessage, ToolResultImage, ToolResultInfo, ToolUseInfo } from '../../../shared/types';
import { ListedHistoryProvider } from './agent-history-listing';
import { TOOL_IMAGE_PREFIX } from './conversation-images';
import { attachedImage, splitAttachedImages } from './sakana-images';
import { assistantText, isoTime, isToolImageTurn, parseSakanaRecord, type SakanaRecord, type SakanaSessionInfo, SakanaSessionStore } from './sakana';

type Attachment = NonNullable<SakanaRecord['tool_output_attachments']>[number];
/** The picture a tool showed the model, given the path its call named. */
export type ImageResolver = (path: string, attachment: Attachment) => ToolResultImage | undefined;
/** The picture a prompt carried, given its file name. */
export type AttachedResolver = (name: string) => ToolResultImage | undefined;

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/**
 * The transcript keeps an image's hash and not its bytes, so the picture is
 * the file the call read, and only while it is still the same file: an agent
 * checking its own work overwrites one screenshot again and again. It is copied
 * under the hash, which keeps it after that, and needs no second read.
 */
export function imageFromDisk(cwd: string, dir: string = TMP_PATHS.imagesDir): ImageResolver {
  return (path, { meta }) => {
    const ext = meta?.mime ? EXTENSIONS[meta.mime] : undefined;
    if (!meta?.mime || !ext || !meta.sha256 || !/^[0-9a-f]{64}$/.test(meta.sha256)) return undefined;
    const filename = `${TOOL_IMAGE_PREFIX}${meta.sha256.slice(0, 40)}.${ext}`;
    const target = join(dir, filename);
    try {
      if (!existsSync(target)) {
        const source = isAbsolute(path) ? path : resolve(cwd, path);
        if (statSync(source).size !== meta.decodedBytes) return undefined;
        if (new Bun.CryptoHasher('sha256').update(readFileSync(source)).digest('hex') !== meta.sha256) return undefined;
        mkdirSync(dir, { recursive: true });
        copyFileSync(source, target);
      }
    } catch {
      return undefined;
    }
    return { mediaType: meta.mime, filename };
  };
}

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m;

function toolInput(name: string, raw: unknown): Record<string, unknown> {
  let input: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { input: raw };
    } catch {
      input = { input: raw };
    }
  }
  // A patch names its files only inside its text, and the card's title is the
  // path of the call.
  if (name === 'apply_patch' && typeof input.input === 'string') {
    const path = PATCH_FILE.exec(input.input)?.[1]?.trim();
    if (path) return { path, ...input };
  }
  return input;
}

/** A command that worked says so in two lines ahead of its output. */
const SUCCESS_HEADER = /^exit code 0\nelapsed [^\n]*\n?/;

function toolResult(record: SakanaRecord, toolName: string | undefined): ToolResultInfo {
  const content = typeof record.content === 'string' ? record.content : '';
  // Only a command carries an exit code; any other tool that failed answers
  // with the one line saying why.
  const failed = record.exit_code !== undefined ? record.exit_code !== 0 : /^error: [^\n]*\n?$/.test(content);
  return {
    toolUseId: record.tool_call_id ?? '',
    toolName,
    output: record.exit_code === 0 ? content.replace(SUCCESS_HEADER, '') : content,
    ...(failed ? { isError: true } : {}),
  };
}

function reasoningOf(record: SakanaRecord): string {
  return (record.response_items ?? [])
    .filter((item) => item?.type === 'reasoning')
    .flatMap((item) => item.summary ?? [])
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

/**
 * A Sakana Code transcript as the conversation viewer draws it. Messages are
 * OpenAI chat messages, so a tool's result is its own `tool` message, which
 * becomes the user turn the viewer pairs by `toolUseId`. The system prompt,
 * the middleware records and the token counts are not conversation.
 */
export function parseSakanaSession(
  text: string,
  resolveImage: ImageResolver = () => undefined,
  resolveAttached: AttachedResolver = () => undefined,
): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  const calls = new Map<string, ToolUseInfo>();
  const results = new Map<string, ToolResultInfo>();
  for (const line of text.split('\n')) {
    const record = parseSakanaRecord(line);
    if (!record) continue;
    const timestamp = isoTime(record.ts);
    if (record.type === 'compaction' && typeof record.summary === 'string') {
      messages.push({ role: 'user', content: record.summary, summary: true, timestamp });
      continue;
    }
    if (record.type === 'turn_failed' && typeof record.message === 'string') {
      messages.push({ role: 'assistant', content: `Error: ${record.message}`, timestamp });
      continue;
    }
    if (record.type !== 'message') continue;

    if (record.role === 'user' && isToolImageTurn(record)) {
      for (const attachment of record.tool_output_attachments ?? []) {
        const path = calls.get(attachment.call_id ?? '')?.input.path;
        const result = results.get(attachment.call_id ?? '');
        const image = result && typeof path === 'string' ? resolveImage(path, attachment) : undefined;
        if (result && image) result.images = [...(result.images ?? []), image];
      }
    } else if (record.role === 'user') {
      const { names, text: content } = splitAttachedImages(typeof record.content === 'string' ? record.content : '');
      const images = names.map(resolveAttached).filter((image) => image !== undefined);
      messages.push({ role: 'user', content, timestamp, ...(images.length > 0 ? { images } : {}) });
    } else if (record.role === 'assistant') {
      const toolUse: ToolUseInfo[] = [];
      for (const call of record.tool_calls ?? []) {
        const name = call?.function?.name;
        if (typeof call?.id !== 'string' || typeof name !== 'string') continue;
        const use = { id: call.id, name, input: toolInput(name, call.function?.arguments) };
        calls.set(use.id, use);
        toolUse.push(use);
      }
      const thinking = reasoningOf(record);
      messages.push({
        role: 'assistant',
        content: assistantText(record),
        timestamp,
        ...(thinking ? { thinking } : {}),
        ...(toolUse.length > 0 ? { toolUse } : {}),
      });
    } else if (record.role === 'tool' && typeof record.tool_call_id === 'string') {
      const result = toolResult(record, calls.get(record.tool_call_id)?.name);
      results.set(record.tool_call_id, result);
      messages.push({ role: 'user', content: '', timestamp, toolResult: [result] });
    }
  }
  return messages;
}

/** Reads Sakana Code's session history, from its own list and each project's transcripts. */
export class SakanaHistoryService extends ListedHistoryProvider<SakanaSessionInfo> {
  constructor(
    private readonly store = new SakanaSessionStore(),
    private readonly imagesDir?: string,
  ) {
    super('sakana');
  }

  protected listSessions(): Promise<SakanaSessionInfo[]> {
    return this.store.listSessions();
  }

  async getConversation(sessionId: string): Promise<ConversationMessage[]> {
    const session = await this.store.findSession(sessionId);
    if (!session) return [];
    try {
      return parseSakanaSession(
        await this.store.readTranscript(session),
        imageFromDisk(session.cwd, this.imagesDir),
        (name) => attachedImage(session.cwd, name, this.imagesDir),
      );
    } catch {
      return [];
    }
  }

  /** Its answers name files relative to the directory it runs in. */
  async getConversationCwd(sessionId: string): Promise<string | undefined> {
    return (await this.store.findSession(sessionId))?.cwd;
  }
}
