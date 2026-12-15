import type { ToolResultImage } from '../../../shared/types';

/**
 * A Gemini CLI transcript (`chats/session-*.jsonl`) as the conversation it
 * stands for. The file is a log of edits, not a list of turns: a message is
 * written again under its id as it grows, and later lines rewrite, remove or
 * roll back earlier ones. Measured on Gemini CLI 0.73.0.
 */

export interface GeminiPart {
  text?: string;
  /** The text is the model's thinking. */
  thought?: boolean;
  functionCall?: unknown;
  functionResponse?: GeminiFunctionResponse;
  inlineData?: { mimeType?: string; data?: string };
}

export interface GeminiFunctionResponse {
  id?: string;
  name?: string;
  response?: { output?: unknown; error?: unknown };
  parts?: GeminiPart[];
}

export interface GeminiToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
  /** `scheduled` until it has run or been refused, then `success`, `error` or `cancelled`. */
  status?: string;
  result?: GeminiPart[];
}

export interface GeminiTokens {
  /** The whole prompt, what the cache served included. */
  input?: number;
  output?: number;
  cached?: number;
  thoughts?: number;
  tool?: number;
  total?: number;
}

export interface GeminiRecord {
  id?: string;
  timestamp?: string;
  type?: string;
  content?: string | GeminiPart[];
  /** A user message as it was typed, when `content` also carries the files it named. */
  displayContent?: string | GeminiPart[];
  thoughts?: Array<{ subject?: string; description?: string }>;
  tokens?: GeminiTokens;
  model?: string;
  toolCalls?: GeminiToolCall[];
  /** The first line only. */
  sessionId?: string;
  startTime?: string;
  kind?: string;
  $set?: { summary?: string; messages?: GeminiRecord[] };
  $patch?: { updates?: GeminiRecord[]; removeIds?: string[] };
  $rewindTo?: string;
}

/** What `/compress` carries the conversation forward with. */
export interface GeminiMessage extends GeminiRecord {
  summary?: boolean;
}

export interface GeminiTranscript {
  messages: GeminiMessage[];
  title?: string;
}

/** Gemini's own reply to the summary it compressed the conversation into. */
const COMPRESSION_ACK = 'Got it. Thanks for the additional context!';

export function parseGeminiRecord(line: string): GeminiRecord | undefined {
  if (!line.trim()) return undefined;
  try {
    const parsed = JSON.parse(line) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as GeminiRecord) : undefined;
  } catch {
    return undefined;
  }
}

export function partsText(content: GeminiRecord['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (typeof p?.text === 'string' && !p.thought ? p.text : '')).join('');
}

export function partsImages(parts: GeminiPart[] | undefined): ToolResultImage[] {
  return (parts ?? []).flatMap((p) => {
    const { mimeType, data } = p?.inlineData ?? {};
    return mimeType?.startsWith('image/') && data ? [{ mediaType: mimeType, data }] : [];
  });
}

/** Context it adds for the model, and its word that Shift+Tab left plan mode. */
const OWN_NOTE = /^\s*(?:<(?:session|hook)_context>|User has manually exited Plan Mode\.)/;

/** What the person typed, or undefined for a user message Gemini wrote itself. */
export function promptText(message: GeminiMessage): string | undefined {
  if (message.type !== 'user' || message.summary) return undefined;
  if (Array.isArray(message.content) && message.content.some((p) => p?.functionResponse)) return undefined;
  const text = partsText(message.displayContent ?? message.content);
  return OWN_NOTE.test(text) ? undefined : text;
}

/**
 * Every line applied in order. Two edits are not followed to the letter,
 * because what they take away is what a reader is looking for:
 *
 * - A failed or stopped request rolls back to before its prompt, and then says
 *   why. The prompt and what had been done for it stay, with the error under it.
 * - A compression removes everything said so far, after writing a summary and
 *   a copy of the turns it keeps. The original turns stay and the copies go.
 *
 * Text cut out of the end of a file reads too: an edit naming a message that is
 * not there is passed over.
 */
export function replayGemini(text: string): GeminiTranscript {
  let messages: GeminiMessage[] = [];
  let title: string | undefined;
  let rolledBack: GeminiMessage[] = [];

  const remove = (gone: (m: GeminiMessage, index: number) => boolean) => {
    const removed = messages.filter(gone);
    const prompt = removed.findIndex((m) => promptText(m) !== undefined);
    if (prompt >= 0) rolledBack = removed.slice(prompt);
    messages = messages.filter((m, i) => !gone(m, i));
  };

  const put = (record: GeminiRecord) => {
    const at = messages.findIndex((m) => m.id === record.id);
    if (at >= 0) {
      messages[at] = record;
      return;
    }
    if (record.type === 'error' || (record.type === 'info' && partsText(record.content))) messages.push(...rolledBack);
    rolledBack = [];
    messages.push(record);
  };

  for (const line of text.split('\n')) {
    const record = parseGeminiRecord(line);
    if (!record) continue;
    if (record.$set) {
      if (typeof record.$set.summary === 'string') title = record.$set.summary;
      if (Array.isArray(record.$set.messages)) messages = [...record.$set.messages];
    } else if (typeof record.$rewindTo === 'string') {
      const from = messages.findIndex((m) => m.id === record.$rewindTo);
      if (from >= 0) remove((_, i) => i >= from);
    } else if (record.$patch) {
      const { updates = [], removeIds = [] } = record.$patch;
      const removed = new Set(removeIds);
      const ack = messages.findLastIndex((m) => m.type === 'gemini' && partsText(m.content) === COMPRESSION_ACK);
      const compressed = ack > 0 && !removed.has(messages[ack]!.id ?? '') && messages.slice(0, ack - 1).some((m) => removed.has(m.id ?? ''));
      if (compressed) {
        messages = [...messages.slice(0, ack - 1), { ...messages[ack - 1]!, summary: true }];
      } else if (removed.size > 0) {
        remove((m) => removed.has(m.id ?? ''));
      }
      for (const update of updates) {
        const at = messages.findIndex((m) => m.id === update.id);
        if (at < 0) continue;
        const message = messages[at]!;
        // A call in an update is its id and its new result, and no more.
        const results = new Map((update.toolCalls ?? []).map((c) => [c.id, c.result]));
        messages[at] = {
          ...message,
          ...update,
          ...(message.toolCalls && {
            toolCalls: message.toolCalls.map((c) => ({ ...c, result: results.get(c.id) ?? c.result })),
          }),
        };
      }
    } else if (record.type && record.id) {
      put(record);
    }
  }
  return { messages, title };
}

/** An API error arrives as a JSON body inside its message. */
export function errorText(message: GeminiMessage): string {
  const text = partsText(message.content);
  const body = /^\[API Error: (\{[\s\S]*\})\]?/.exec(text)?.[1];
  if (!body) return text;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    return typeof parsed.error?.message === 'string' ? parsed.error.message : text;
  } catch {
    return text;
  }
}

/** The answer that ended a turn. Text beside a tool call is narration on the way to it. */
export function finalAnswer(message: GeminiMessage): string | undefined {
  if (message.type !== 'gemini' || message.toolCalls?.length) return undefined;
  return partsText(message.content).trim() || undefined;
}

/**
 * How the latest turn ended: its answer, or the error it failed with. Nothing
 * for a turn that has not ended, rather than the answer to the one before.
 */
export function turnEndOf(messages: GeminiMessage[]): { text: string; at?: string } | undefined {
  for (const message of messages.toReversed()) {
    if (message.type === 'user') return undefined;
    const text = message.type === 'error' ? errorText(message) : finalAnswer(message);
    if (text) return { text, at: message.timestamp };
  }
  return undefined;
}

/** The call whose answer the turn is waiting on, with the questions it asks. */
export function pendingCall(messages: GeminiMessage[], name: string): GeminiToolCall | undefined {
  const last = messages.findLast((m) => m.type === 'gemini');
  return last?.toolCalls?.find((c) => c.name === name && c.status === 'scheduled');
}
