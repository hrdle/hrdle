import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { TMP_PATHS } from '../../../shared/identity';
import type { ConversationMessage, ToolResultImage, ToolResultInfo, ToolUseInfo } from '../../../shared/types';
import { ListedHistoryProvider } from './agent-history-listing';
import { TOOL_IMAGE_PREFIX } from './conversation-images';
import { attachedImage, splitAttachedImages } from './sakana-images';
import { assistantText, isoTime, isToolImageTurn, parseSakanaRecord, type SakanaRecord, type SakanaSessionInfo, SakanaSessionStore } from './sakana';
import { parseTranscript, type TranscriptFormat, type TranscriptParser, type TranscriptSource } from './transcript-pages';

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

function createSakanaParser(resolveImage: ImageResolver, resolveAttached: AttachedResolver): TranscriptParser<SakanaRecord> {
  const messages: ConversationMessage[] = [];
  const calls = new Map<string, ToolUseInfo>();
  const results = new Map<string, { result: ToolResultInfo; at: number }>();
  let first: number | undefined;

  const touch = (at: number) => {
    first = first === undefined ? at : Math.min(first, at);
  };
  const add = (message: ConversationMessage) => {
    messages.push(message);
    touch(messages.length - 1);
  };

  const read = (record: SakanaRecord): void => {
    const timestamp = isoTime(record.ts);
    if (record.type === 'compaction' && typeof record.summary === 'string') {
      add({ role: 'user', content: record.summary, summary: true, timestamp });
      return;
    }
    if (record.type === 'turn_failed' && typeof record.message === 'string') {
      add({ role: 'assistant', content: `Error: ${record.message}`, timestamp });
      return;
    }
    if (record.type !== 'message') return;

    if (record.role === 'user' && isToolImageTurn(record)) {
      for (const attachment of record.tool_output_attachments ?? []) {
        const path = calls.get(attachment.call_id ?? '')?.input.path;
        const held = results.get(attachment.call_id ?? '');
        const result = held?.result;
        const image = result && typeof path === 'string' ? resolveImage(path, attachment) : undefined;
        if (held && image) {
          held.result.images = [...(held.result.images ?? []), image];
          touch(held.at);
        }
      }
    } else if (record.role === 'user') {
      const { names, text: content } = splitAttachedImages(typeof record.content === 'string' ? record.content : '');
      const images = names.map(resolveAttached).filter((image) => image !== undefined);
      add({ role: 'user', content, timestamp, ...(images.length > 0 ? { images } : {}) });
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
      add({
        role: 'assistant',
        content: assistantText(record),
        timestamp,
        ...(thinking ? { thinking } : {}),
        ...(toolUse.length > 0 ? { toolUse } : {}),
      });
    } else if (record.role === 'tool' && typeof record.tool_call_id === 'string') {
      const result = toolResult(record, calls.get(record.tool_call_id)?.name);
      results.set(record.tool_call_id, { result, at: messages.length });
      add({ role: 'user', content: '', timestamp, toolResult: [result] });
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
 * A Sakana Code transcript as the conversation viewer draws it. Messages are
 * OpenAI chat messages, so a tool's result is its own `tool` message, which
 * becomes the user turn the viewer pairs by `toolUseId`. The system prompt,
 * the middleware records and the token counts are not conversation.
 */
export const sakanaFormat = (
  resolveImage: ImageResolver = () => undefined,
  resolveAttached: AttachedResolver = () => undefined,
): TranscriptFormat<SakanaRecord> => ({
  read: parseSakanaRecord,
  place(record) {
    if (record.type === 'compaction' || record.type === 'turn_failed') return 'message';
    if (record.type !== 'message') return undefined;
    if (record.role === 'user') return isToolImageTurn(record) ? 'result' : 'turn';
    if (record.role === 'assistant') return 'message';
    return record.role === 'tool' ? 'result' : undefined;
  },
  calls: (record) => ({
    made: (record.tool_calls ?? []).flatMap((call) => call?.id ?? []),
    answered: [record.tool_call_id, ...(record.tool_output_attachments ?? []).map((a) => a.call_id)].filter((id) => id !== undefined),
  }),
  parser: () => createSakanaParser(resolveImage, resolveAttached),
});

export const parseSakanaSession = (
  text: string,
  resolveImage?: ImageResolver,
  resolveAttached?: AttachedResolver,
): ConversationMessage[] => parseTranscript(sakanaFormat(resolveImage, resolveAttached), text);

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
      return parseTranscript(this.format(session), await this.store.readTranscript(session));
    } catch {
      return [];
    }
  }

  /** Its answers name files relative to the directory it runs in. */
  async getConversationCwd(sessionId: string): Promise<string | undefined> {
    return (await this.store.findSession(sessionId))?.cwd;
  }

  async getTranscript(sessionId: string): Promise<TranscriptSource | undefined> {
    const session = await this.store.findSession(sessionId);
    return session ? { path: session.path, format: this.format(session) } : undefined;
  }

  private format({ cwd }: SakanaSessionInfo): TranscriptFormat<SakanaRecord> {
    return sakanaFormat(imageFromDisk(cwd, this.imagesDir), (name) => attachedImage(cwd, name, this.imagesDir));
  }
}
