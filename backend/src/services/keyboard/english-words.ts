import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const JAPANESE = /[\u3041-\u3096\u30a1-\u30fa\u4e00-\u9fff]/;
/** Longer than this was pasted, or written by another agent. */
const MAX_PROMPT = 400;
/** A line with no Japanese and more words than this is a log, code or a passage, not something typed. */
const MAX_LATIN_LINE_WORDS = 6;
const MAX_WORD = 24;
/** Once may be a typo, or a secret pasted in. */
const MIN_PROMPTS = 2;
/** Prompts that open with the same English before a program, not the person, is taken to have written it. */
const FIXED_OPENING = 10;
const MAX_WORDS = 2000;
const READ_CHUNK = 1 << 20;

/** What the person typed in a prompt, or null when it is not theirs: a message between agents, a command, a paste. */
export function typedText(display: string): string | null {
  const text = display.replace(/\[(Pasted text|Image) #\d+[^\]]*\]/g, ' ').trim();
  // `[main] ...`, `<task-notification>` and `{...}` are how agents and hooks write to a pane.
  if (!text || /^[[<{/]/.test(text) || text.length > MAX_PROMPT) return null;
  return text;
}

/** A key, a hash or an id: letters and digits by turns. Not `rg353-os` or `IPv6`. */
function looksRandom(word: string): boolean {
  if (/^[0-9a-f]{7,}$/i.test(word) && /\d/.test(word)) return true;
  const turns = word.match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g)?.length ?? 0;
  return turns >= 3;
}

/**
 * The English a prompt opens with, where a program could have put it before
 * the person's own words: three words, or fewer up to a colon. `git push して`
 * opens with nothing of the kind.
 */
export function openingOf(text: string): string {
  return /^[A-Za-z][\w'-]*(?:(?: [A-Za-z][\w'-]*){2}(?![\w'-])|(?: [A-Za-z][\w'-]*)?:(?!\/))/.exec(text)?.[0] ?? '';
}

/** The English words of one prompt, each once, as written. */
export function wordsOf(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const plain = line
      .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s\u3000-\u9fff\uff00-\uffef]+/gi, ' ')
      .replace(/[\w.+-]+@[\w.-]+/g, ' ')
      // A path, whichever way it starts; `/` alone between two words too.
      .replace(/[\w.~@-]*(?:\/[\w.@~-]*)+/g, ' ');
    if (!JAPANESE.test(plain) && plain.trim().split(/\s+/).length > MAX_LATIN_LINE_WORDS) continue;
    for (const [match] of plain.matchAll(/(?<![A-Za-z0-9_.-])[A-Za-z][A-Za-z0-9_.-]*/g)) {
      const word = match.replace(/[._-]+$/, '');
      if (word.length >= 2 && word.length <= MAX_WORD && !looksRandom(word)) found.add(word);
    }
  }
  return [...found];
}

interface Opening {
  prompts: number;
  /** What it added to the tallies, taken back once it proves to be fixed. */
  added: string[];
}

interface Tally {
  count: number;
  last: number;
  spellings: Map<string, number>;
}

/** Counts words over prompts as they come, oldest first. */
export class WordCounter {
  private readonly tallies = new Map<string, Tally>();
  private readonly openings = new Map<string, Opening>();
  private readonly seen = new Set<number | bigint>();

  add(display: string, timestamp: number): void {
    const text = typedText(display);
    if (!text) return;
    // The same wording with another number in it is one message sent again.
    const wording = Bun.hash(text.replace(/\d+/g, '0'));
    if (this.seen.has(wording)) return;
    this.seen.add(wording);
    const words = wordsOf(text);
    const head = openingOf(text);
    if (!head) {
      for (const word of words) this.count(word, 1, timestamp);
      return;
    }
    const own = new Set(wordsOf(text.slice(head.length)));
    const opening = this.openings.get(head) ?? { prompts: 0, added: [] };
    this.openings.set(head, opening);
    opening.prompts++;
    if (opening.prompts === FIXED_OPENING) {
      for (const word of opening.added.splice(0)) this.count(word, -1, 0);
    }
    for (const word of words) {
      if (!own.has(word)) {
        if (opening.prompts >= FIXED_OPENING) continue;
        opening.added.push(word);
      }
      this.count(word, 1, timestamp);
    }
  }

  private count(word: string, by: 1 | -1, timestamp: number): void {
    const key = word.toLowerCase();
    const tally = this.tallies.get(key) ?? { count: 0, last: 0, spellings: new Map() };
    tally.count += by;
    tally.last = Math.max(tally.last, timestamp);
    tally.spellings.set(word, (tally.spellings.get(word) ?? 0) + by);
    this.tallies.set(key, tally);
  }

  /** Most used first, and of two used alike the one used last. */
  words(max = MAX_WORDS): string[] {
    return [...this.tallies.values()]
      .filter((t) => t.count >= MIN_PROMPTS)
      .sort((a, b) => b.count - a.count || b.last - a.last)
      .slice(0, max)
      .map((t) => [...t.spellings].reduce((best, s) => (s[1] > best[1] ? s : best))[0]);
  }
}

/**
 * The words of what was sent to Claude Code on this machine, from the history
 * it keeps. The file only grows, so each call reads what was added since the
 * last; the words never leave this server but to its own keyboard.
 */
export class EnglishWordHistory {
  private counter = new WordCounter();
  private file = '';
  private read = 0;
  private running: Promise<string[]> | null = null;

  constructor(private readonly path = join(homedir(), '.claude', 'history.jsonl')) {}

  words(): Promise<string[]> {
    this.running ??= this.update().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async update(): Promise<string[]> {
    const handle = await open(this.path, 'r').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (!handle) return [];
    try {
      const { ino, size } = await handle.stat();
      if (String(ino) !== this.file || size < this.read) {
        this.counter = new WordCounter();
        this.file = String(ino);
        this.read = 0;
      }
      const buffer = Buffer.allocUnsafe(READ_CHUNK);
      while (this.read < size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(READ_CHUNK, size - this.read), this.read);
        // A line still being written, or cut by the chunk, is read again from its start.
        const end = buffer.subarray(0, bytesRead).lastIndexOf(0x0a) + 1;
        if (end === 0) {
          if (bytesRead < READ_CHUNK) break;
          this.read += bytesRead;
          continue;
        }
        for (const line of buffer.toString('utf8', 0, end).split('\n')) this.addLine(line);
        this.read += end;
      }
    } finally {
      await handle.close();
    }
    return this.counter.words();
  }

  private addLine(line: string): void {
    if (!line) return;
    try {
      const { display, timestamp } = JSON.parse(line);
      if (typeof display === 'string') this.counter.add(display, Number(timestamp) || 0);
    } catch {
      // The tail of a line longer than a chunk, or one Claude Code cut short.
    }
  }
}

export const englishWordHistory = new EnglishWordHistory();
