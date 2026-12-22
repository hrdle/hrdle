import { stat } from 'node:fs/promises';
import type { ConversationMessage } from '../../../shared/types';
import { endsLine, readBytes, readCompleteLines, readLinesBackward } from '../utils/jsonl-tail';
import { externalizeImagesInPlace } from './conversation-images';

/**
 * How many messages a page of a conversation holds: the first one sent and
 * each one read in above it. A long session's transcript runs to hundreds of
 * megabytes and thousands of messages, which took seconds to read and to
 * receive before anything was drawn; the reader is looking at the end.
 */
export const PAGE_MESSAGES = 150;
/**
 * How far past a page's size its top is moved to reach the start of a turn,
 * so a tool's result does not open the page without the call it answers.
 */
export const PAGE_MESSAGES_TO_TURN = 600;
/** The same limit in bytes: a turn full of screenshots is long before it is many. */
const PAGE_BYTES_TO_TURN = 32 * 1024 * 1024;

/**
 * A held tail this far behind is not read on from when a conversation is
 * opened: its end is found sooner from the end.
 */
const MAX_CATCH_UP_BYTES = 8 * 1024 * 1024;

const MAX_TAILS = 16;
const MAX_WEIGHT = 64 * 1024 * 1024;
/**
 * A tail asked for this recently is on someone's screen, and kept whatever the
 * limits say: let go, it would be read and sent whole at the next poll, which
 * would push out another that is.
 */
const IN_USE_MS = 60_000;

/** How much of a file is compared to tell that it is still the one that was read. */
const MARK_BYTES = 256;

/**
 * What a record is to a page's edge. A page opens at a `turn` (the person's
 * own words), or at a `message` when the turn is too long; never at a
 * `result`. A `lead` belongs to the turn right after it and is no message
 * itself.
 */
export type RecordPlace = 'turn' | 'lead' | 'message' | 'result';

export interface TranscriptParser<R> {
  /** Everything read so far, a turn still being written included. */
  readonly messages: ConversationMessage[];
  /** Reads one record; the index of the first message it added or changed, if any. */
  push(record: R): number | undefined;
}

/** An agent's transcript that is one JSON record a line and only ever appended to. */
export interface TranscriptFormat<R> {
  read(line: string): R | undefined;
  place(record: R): RecordPlace | undefined;
  /**
   * The calls a record makes and the ones it answers, by id. No page opens
   * between the two: the answer would be read without its call, or an image
   * without the card it goes on.
   */
  calls(record: R): { made?: string[]; answered?: string[] };
  parser(): TranscriptParser<R>;
}

export interface TranscriptSource {
  path: string;
  // biome-ignore lint/suspicious/noExplicitAny: each agent's record is its own type, read only by its own format
  format: TranscriptFormat<any>;
}

/** The end of a conversation, and what a later request names it by. */
export interface ConversationTail {
  messages: ConversationMessage[];
  cursor: string;
  /** Where the page above is read from; absent when these start the conversation. */
  older?: number;
}

/** What changed since a cursor: `messages` replace those from index `from` of the tail. */
export type ConversationChange =
  | { cursor: string; unchanged: true }
  | { cursor: string; from: number; messages: ConversationMessage[] }
  | (ConversationTail & { reset: true });

export type OlderPage = { messages: ConversationMessage[]; older?: number } | { stale: true };

export function parseTranscript<R>(format: TranscriptFormat<R>, text: string): ConversationMessage[] {
  const parser = format.parser();
  for (const line of text.split('\n')) {
    const record = format.read(line);
    if (record !== undefined) parser.push(record);
  }
  return parser.messages;
}

/** Feeds a parser lines, moving images out to files as they are met so no more than a line's are held. */
function feeder({ format }: TranscriptSource, imagesDir: string | undefined) {
  const parser = format.parser();
  let first = Number.POSITIVE_INFINITY;
  return {
    messages: parser.messages,
    push(line: string) {
      const record = format.read(line);
      const at = record === undefined ? undefined : parser.push(record);
      if (at === undefined) return;
      first = Math.min(first, at);
      for (let i = at; i < parser.messages.length; i++) externalizeImagesInPlace(parser.messages[i]!, imagesDir);
    },
    /** The first message changed since this was last asked, or none. */
    takeChanged(): number | undefined {
      const at = first;
      first = Number.POSITIVE_INFINITY;
      return at < parser.messages.length ? at : undefined;
    },
  };
}

/** Names messages whose format gives them no id, by the page they are on and their place in it. */
function nameMessages(messages: ConversationMessage[], top: number, from = 0): void {
  for (let i = from; i < messages.length; i++) messages[i]!.id ??= `${top}:${i}`;
}

async function pageTop(
  { path, format }: TranscriptSource,
  end: number,
  want: number,
): Promise<{ start: number; hasOlder: boolean }> {
  let count = 0;
  let start = 0;
  let settled: RecordPlace | undefined;
  let hasOlder = false;
  const unmade = new Set<string>();
  await readLinesBackward(path, end, (line, lineStart) => {
    const record = format.read(line);
    if (record === undefined) return false;
    const { made = [], answered = [] } = format.calls(record);
    for (const id of answered) unmade.add(id);
    for (const id of made) unmade.delete(id);
    const place = format.place(record);
    if (!place) return false;
    if (place === 'lead') {
      if (settled === 'turn') {
        start = lineStart;
        settled = 'lead';
      }
      return false;
    }
    if (settled) {
      hasOlder = true;
      return true;
    }
    count++;
    start = lineStart;
    const over = Math.max(count / PAGE_MESSAGES_TO_TURN, (end - lineStart) / PAGE_BYTES_TO_TURN);
    // An answer whose call is nowhere to be found must not hold the edge for good.
    if (unmade.size > 0 && over < 2) return false;
    if ((place === 'turn' && count >= want) || (place === 'message' && over >= 1)) settled = place;
    return false;
  });
  return { start: hasOlder ? start : 0, hasOlder };
}

const NEWLINE = 0x0a;

/** What the line at `top` starts with; '0' while there is no whole line there. */
async function markAt(path: string, top: number): Promise<string> {
  const bytes = await readBytes(path, top, top + MARK_BYTES);
  const newline = bytes.indexOf(NEWLINE);
  if (newline < 0 && bytes.length < MARK_BYTES) return '0';
  return Bun.hash.crc32(newline < 0 ? bytes : bytes.subarray(0, newline)).toString(16);
}

/** What comes right before `end`. */
async function markBefore(path: string, end: number): Promise<number> {
  return Bun.hash.crc32(await readBytes(path, Math.max(0, end - MARK_BYTES), end));
}

interface Tail {
  path: string;
  ino: number;
  /** The byte the tail starts at. */
  top: number;
  hasOlder: boolean;
  /** The file's text at `top`, for a cursor to be checked against once this tail is gone. */
  mark: string;
  /** Bytes read; everything before it is in `messages`. */
  end: number;
  /**
   * The file's text right before `end`. A file written over in place, or
   * deleted and made again, can keep its inode and be longer than it was.
   */
  endMark: number;
  feed: ReturnType<typeof feeder>;
  /** Tells this tail from another read of the same bytes, whose changes are counted anew. */
  epoch: string;
  /** The first message each change touched, in order; a cursor is a place in it. */
  changes: number[];
  /** How many messages it opened with. */
  opened: number;
  /** The size of each message, and of them all. */
  sizes: number[];
  weight: number;
  usedAt: number;
}

const cursorOf = (t: Tail) => `${t.epoch}.${t.changes.length}.${t.ino}.${t.top}.${t.mark}`;

interface Cursor {
  epoch: string;
  rev: number;
  ino: number;
  top: number;
  mark: string;
}

function parseCursor(cursor: string): Cursor | null {
  const m = /^([0-9a-f]+)\.(\d+)\.(\d+)\.(\d+)\.([0-9a-f]+)$/.exec(cursor);
  return m ? { epoch: m[1]!, rev: Number(m[2]), ino: Number(m[3]), top: Number(m[4]), mark: m[5]! } : null;
}

/** Whether the file is still the one a cursor was given for. */
async function isFileOf(path: string, at: Cursor): Promise<boolean> {
  const { ino, size } = await stat(path);
  if (ino !== at.ino || size < at.top) return false;
  return (at.top === 0 || (await endsLine(path, at.top))) && (await markAt(path, at.top)) === at.mark;
}

/**
 * Conversations read from their end. The end that was sent is kept parsed, so
 * asking again costs the lines written since; what precedes it is read when it
 * is scrolled to. A server that has forgotten a tail (restarted, or out of
 * room) reads it again from the byte the client's cursor names, so a reader
 * far up the conversation keeps what they hold.
 */
export class TranscriptPages {
  /** Least recently used first. */
  private tails = new Map<string, Tail>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly imagesDir?: string,
    private readonly limits = { tails: MAX_TAILS, weight: MAX_WEIGHT, inUseMs: IN_USE_MS },
  ) {}

  open(source: TranscriptSource): Promise<ConversationTail> {
    return this.queued(source.path, () => this.openNow(source));
  }

  changesSince(source: TranscriptSource, cursor: string): Promise<ConversationChange> {
    return this.queued(source.path, async () => {
      const at = parseCursor(cursor);
      const reset = async () => ({ reset: true as const, ...(await this.openNow(source)) });
      if (!at) return reset();
      const key = `${source.path}\0${at.top}`;
      let tail = this.tails.get(key);
      if (tail && !(await this.catchUp(tail))) return reset();
      if (!tail) {
        if (!(await isFileOf(source.path, at))) return reset();
        tail = await this.read(source, at.top, at.top > 0);
      }
      if (tail.ino !== at.ino || tail.mark !== at.mark) return reset();
      this.keep(tail);
      const next = cursorOf(tail);
      if (next === cursor) return { cursor, unchanged: true };
      const from = tail.epoch === at.epoch ? Math.min(...tail.changes.slice(at.rev)) : 0;
      return { cursor: next, from, messages: tail.feed.messages.slice(from) };
    });
  }

  /** The page above byte `older`, of the file `cursor` was read from. */
  async older(source: TranscriptSource, cursor: string, older: number): Promise<OlderPage> {
    const at = parseCursor(cursor);
    if (!at || older <= 0 || !(await isFileOf(source.path, at)) || !(await endsLine(source.path, older))) return { stale: true };
    return this.page(source, older, PAGE_MESSAGES);
  }

  /** At least the last `count` messages, when there are that many. */
  async last(source: TranscriptSource, count: number): Promise<ConversationMessage[]> {
    let messages: ConversationMessage[] = [];
    let end: number | undefined = (await stat(source.path)).size;
    while (end !== undefined && messages.length < count) {
      const page = await this.page(source, end, Math.min(count, PAGE_MESSAGES));
      messages = [...page.messages, ...messages];
      end = page.older;
    }
    return messages.slice(-count);
  }

  /** The whole conversation, a chunk of the file at a time so other requests are answered in between. */
  async all(source: TranscriptSource): Promise<ConversationMessage[]> {
    const feed = feeder(source, this.imagesDir);
    await readCompleteLines(source.path, 0, feed.push);
    return feed.messages;
  }

  private async page(source: TranscriptSource, end: number, want: number): Promise<{ messages: ConversationMessage[]; older?: number }> {
    const { start, hasOlder } = await pageTop(source, end, want);
    const feed = feeder(source, this.imagesDir);
    await readCompleteLines(source.path, start, feed.push, end);
    nameMessages(feed.messages, start);
    return { messages: feed.messages, ...(hasOlder ? { older: start } : {}) };
  }

  private async openNow(source: TranscriptSource): Promise<ConversationTail> {
    // The last one read, unless so much has been written since that it is no
    // longer just the end.
    const held = [...this.tails.values()].reverse().find((t) => t.path === source.path);
    const near = held && (await stat(source.path)).size - held.end <= MAX_CATCH_UP_BYTES;
    let tail = near && (await this.catchUp(held)) && held.feed.messages.length <= held.opened + PAGE_MESSAGES ? held : undefined;
    if (!tail) {
      const { size } = await stat(source.path);
      const { start, hasOlder } = await pageTop(source, size, PAGE_MESSAGES);
      tail = await this.read(source, start, hasOlder);
    }
    this.keep(tail);
    return { messages: [...tail.feed.messages], cursor: cursorOf(tail), ...(tail.hasOlder ? { older: tail.top } : {}) };
  }

  private async read(source: TranscriptSource, top: number, hasOlder: boolean): Promise<Tail> {
    const { ino } = await stat(source.path);
    const tail: Tail = {
      path: source.path,
      ino,
      top,
      hasOlder,
      mark: await markAt(source.path, top),
      end: top,
      endMark: await markBefore(source.path, top),
      feed: feeder(source, this.imagesDir),
      epoch: crypto.randomUUID().slice(0, 8),
      changes: [],
      opened: 0,
      sizes: [],
      weight: 0,
      usedAt: 0,
    };
    if (!(await this.catchUp(tail))) throw new Error('the transcript was replaced while it was read');
    tail.opened = tail.feed.messages.length;
    return tail;
  }

  /** Reads what was written since; false when the file is no longer the one that was read. */
  private async catchUp(tail: Tail): Promise<boolean> {
    let end: number | null = null;
    try {
      const { ino, size } = await stat(tail.path);
      if (ino === tail.ino && size >= tail.end && (await markBefore(tail.path, tail.end)) === tail.endMark) {
        end = size === tail.end ? size : await readCompleteLines(tail.path, tail.end, tail.feed.push);
      }
      if (end !== null && end > tail.end) tail.endMark = await markBefore(tail.path, end);
    } catch (err) {
      // Some of the lines may be in it already, and would be added again.
      this.forget(tail.path);
      throw err;
    }
    if (end === null) {
      this.forget(tail.path);
      return false;
    }
    tail.end = end;
    const changed = tail.feed.takeChanged();
    if (changed !== undefined) {
      const { messages } = tail.feed;
      nameMessages(messages, tail.top, changed);
      tail.changes.push(changed);
      for (const size of tail.sizes.splice(changed)) tail.weight -= size;
      for (let i = changed; i < messages.length; i++) {
        const size = JSON.stringify(messages[i]).length;
        tail.sizes.push(size);
        tail.weight += size;
      }
    }
    return true;
  }

  private forget(path: string): void {
    for (const [key, t] of this.tails) if (t.path === path) this.tails.delete(key);
  }

  private keep(tail: Tail): void {
    const key = `${tail.path}\0${tail.top}`;
    this.tails.delete(key);
    this.tails.set(key, tail);
    const now = Date.now();
    tail.usedAt = now;
    let weight = 0;
    for (const t of this.tails.values()) weight += t.weight;
    for (const [oldest, t] of this.tails) {
      if (t === tail || now - t.usedAt < this.limits.inUseMs) break;
      if (this.tails.size <= this.limits.tails && weight <= this.limits.weight) break;
      this.tails.delete(oldest);
      weight -= t.weight;
    }
  }

  /** One read of a file at a time: two at once would both append the same lines to its tail. */
  private queued<T>(path: string, run: () => Promise<T>): Promise<T> {
    const turn = (this.queues.get(path) ?? Promise.resolve()).then(run, run);
    const done = turn.catch(() => {}).then(() => {
      if (this.queues.get(path) === done) this.queues.delete(path);
    });
    this.queues.set(path, done);
    return turn;
  }
}

/** The server's one reader, so the chat, the history and the glasses share what is held. */
export const transcriptPages = new TranscriptPages();
