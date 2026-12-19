import { watch, type FSWatcher } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createConversationLineParser } from './session-history';
import { ClaudeCodeService } from './claude-code';
import type { ConversationMessage } from '../../../shared/types';
import { claudeProjectDirName } from '../utils/claude-project-path';
import { readCompleteLines, readLinesBackward } from '../utils/jsonl-tail';

type ConversationListener = (newMessages: ConversationMessage[]) => void;
type FoundListener = (ccSessionId: string) => void;

/** How often, and for how long, a transcript that does not exist yet is looked for. */
const AWAIT_TRANSCRIPT_MS = 2000;
const AWAIT_TRANSCRIPT_FOR_MS = 10 * 60_000;

/**
 * How long after a write the new lines are read. Not reset by further writes:
 * an agent running tools writes several times a second, and a delay that
 * restarts on each one holds the chat back for as long as the burst lasts.
 */
const READ_AFTER_WRITE_MS = 50;

/**
 * How many messages a page of the conversation holds: the first one sent and
 * each one read in above it. A long session's transcript runs to tens of
 * megabytes and four thousand messages, which a phone on mobile data took
 * seconds to receive before it drew anything; the reader is looking at the end.
 */
const PAGE_MESSAGES = 150;
/**
 * How far past a page's size its top is moved to reach the start of a turn,
 * so a tool's result does not open the page without the call it answers.
 */
const PAGE_MESSAGES_TO_TURN = 600;

/** Messages and, when there are more above them, where to read them from. */
export interface ConversationPage {
  messages: ConversationMessage[];
  /** The byte offset the page starts at; absent when it starts the conversation. */
  olderCursor?: number;
}

const startsTurn = (m: ConversationMessage) => m.role === 'user' && !m.toolResult?.length;

const defaultProjectsDir = join(homedir(), '.claude', 'projects');
const defaultClaudeCode = new ClaudeCodeService();

async function endsLine(filePath: string, offset: number): Promise<boolean> {
  const handle = await open(filePath, 'r');
  try {
    const byte = new Uint8Array(1);
    const { bytesRead } = await handle.read(byte, 0, 1, offset - 1);
    return bytesRead === 1 && byte[0] === 0x0a;
  } finally {
    await handle.close();
  }
}

function pathToProjectName(path: string): string {
  return claudeProjectDirName(path);
}

export class ConversationWatcher {
  private claudeProjectsDir: string;
  private claudeCodeService: ClaudeCodeService;

  /** `projectsDir` is for tests, which cannot redirect Bun's cached `os.homedir()`. */
  constructor(projectsDir?: string) {
    this.claudeProjectsDir = projectsDir ?? defaultProjectsDir;
    this.claudeCodeService = projectsDir ? new ClaudeCodeService(projectsDir) : defaultClaudeCode;
  }

  private watcher: FSWatcher | null = null;
  private filePath: string | null = null;
  private ccSessionId: string | null = null;
  /** Bytes of the transcript already read; everything before it has been sent. */
  private offset = 0;
  private parseLine = createConversationLineParser();
  private listeners = new Set<ConversationListener>();
  private foundListeners = new Set<FoundListener>();
  private awaitTimer: ReturnType<typeof setInterval> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private reading = false;
  /** Where the messages sent at the start begin, when there are more above. */
  private olderCursor: number | undefined;
  private pendingRead = false;

  /**
   * Start watching a conversation jsonl.
   *
   * The pane's own Claude session id is the only thing that names the file.
   * Without one there is nothing to watch: the newest transcript under the
   * working directory belongs to whichever agent there wrote last, which with
   * two agents in one directory is a different conversation from the one on
   * screen. An id that resolves to nothing shows nothing for the same reason -
   * the lookup already searches every project, so anything else it could find
   * would be another pane's conversation presented as this one's.
   *
   * Returns the end of the conversation (empty when there is no id or no
   * transcript; `getCcSessionId()` tells those apart from an empty
   * transcript). What precedes it is read with `readOlder`.
   */
  async start(workingDir: string, agentSessionId?: string): Promise<ConversationMessage[]> {
    // Re-entrant start: close any previous fs.watch before re-initialising.
    // Otherwise the old watcher leaks and its change events trigger reparse
    // against the overwritten filePath, delivering the wrong file's
    // conversation. Listeners are kept — they belong to the subscriber.
    this.closeWatcher();

    if (!agentSessionId) return [];
    const session = await this.claudeCodeService.getSessionById(agentSessionId, workingDir);
    if (!session?.sessionId) {
      // Claude Code writes the transcript only once the first prompt goes in,
      // and a new session is announced to herdr before that. Looked up once,
      // a conversation started from the chat view stayed "not found" for good.
      this.awaitTranscript(workingDir, agentSessionId);
      return [];
    }
    return this.attach(session, workingDir);
  }

  private async attach(
    session: { sessionId: string; projectDirName?: string; projectPath?: string; filePath?: string },
    workingDir: string,
  ): Promise<ConversationMessage[]> {
    // The directory the transcript is in, not the directory it is about: a
    // project directory name is decided when the agent starts and a rename of
    // the working directory afterwards leaves the two disagreeing.
    const projectDirName =
      session.projectDirName ?? pathToProjectName(session.projectPath || workingDir);
    const filePath =
      session.filePath ?? join(this.claudeProjectsDir, projectDirName, `${session.sessionId}.jsonl`);

    this.filePath = filePath;
    this.ccSessionId = session.sessionId;

    this.parseLine = createConversationLineParser();
    let messages: ConversationMessage[] = [];
    try {
      const { size } = await stat(filePath);
      const top = await this.pageTop(filePath, size);
      this.offset = top.start;
      this.olderCursor = top.hasOlder ? top.start : undefined;
      messages = await this.readNewMessages();
    } catch {
      this.offset = 0;
      this.olderCursor = undefined;
    }

    try {
      this.watcher = watch(filePath, { persistent: false }, () => this.onChange());
    } catch (err) {
      console.warn(`[conversation-watcher] failed to watch ${filePath}:`, err);
    }

    return messages;
  }

  private awaitTranscript(workingDir: string, agentSessionId: string): void {
    const startedAt = Date.now();
    let looking = false;
    this.awaitTimer = setInterval(async () => {
      if (looking) return;
      if (Date.now() - startedAt > AWAIT_TRANSCRIPT_FOR_MS) {
        this.stopAwaiting();
        return;
      }
      looking = true;
      try {
        // A new transcript is written where the working directory says. Only
        // once it is there is the full lookup run - that one scans every
        // project when it misses, which is too much to repeat every tick.
        try {
          await stat(join(this.claudeProjectsDir, pathToProjectName(workingDir), `${agentSessionId}.jsonl`));
        } catch {
          return;
        }
        const session = await this.claudeCodeService.getSessionById(agentSessionId, workingDir);
        if (!session?.sessionId || !this.awaitTimer) return;
        this.stopAwaiting();
        const messages = await this.attach(session, workingDir);
        for (const listener of this.foundListeners) listener(session.sessionId);
        if (messages.length > 0) {
          for (const listener of this.listeners) listener(messages);
        }
      } catch (err) {
        console.warn('[conversation-watcher] looking for a transcript failed:', err);
      } finally {
        looking = false;
      }
    }, AWAIT_TRANSCRIPT_MS);
  }

  private stopAwaiting(): void {
    if (this.awaitTimer) clearInterval(this.awaitTimer);
    this.awaitTimer = null;
  }

  /** Told when a transcript that did not exist at `start` turns up. */
  onFound(listener: FoundListener): () => void {
    this.foundListeners.add(listener);
    return () => {
      this.foundListeners.delete(listener);
    };
  }

  onUpdate(listener: ConversationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private onChange() {
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.readAndNotify();
    }, READ_AFTER_WRITE_MS);
  }

  /**
   * The messages in lines written since the last read. A transcript is only
   * ever appended to, so reading from where the last read stopped costs the
   * size of the new lines, not of the conversation - which runs to a hundred
   * megabytes in a long session and took half a second to re-read whole.
   */
  private async readNewMessages(): Promise<ConversationMessage[]> {
    const filePath = this.filePath;
    if (!filePath) return [];
    const messages: ConversationMessage[] = [];
    const collect = (line: string) => {
      const message = this.parseLine(line);
      if (message) messages.push(message);
    };
    try {
      let next = await readCompleteLines(filePath, this.offset, collect);
      if (next === null) {
        // Shorter than what was read: not the file that was read. Start it
        // over, and send nothing - the client already holds a conversation and
        // cannot tell which of these messages it has.
        this.parseLine = createConversationLineParser();
        next = await readCompleteLines(filePath, 0, (line) => this.parseLine(line));
        messages.length = 0;
      }
      if (filePath === this.filePath && next !== null) this.offset = next;
    } catch {
      return [];
    }
    return messages;
  }

  /**
   * Where a page that ends at `end` starts: far enough back for
   * `PAGE_MESSAGES`, then on to the start of a turn. Lines are parsed out of
   * order here, so only to count them; the page itself is parsed forwards.
   */
  private async pageTop(filePath: string, end: number): Promise<{ start: number; hasOlder: boolean }> {
    const parse = createConversationLineParser();
    let count = 0;
    let start = 0;
    let top: ConversationMessage | null = null;
    let hasOlder = false;
    await readLinesBackward(filePath, end, (line, lineStart) => {
      const message = parse(line);
      if (!message) return false;
      if (top && count >= PAGE_MESSAGES) {
        const settled = startsTurn(top) || (count >= PAGE_MESSAGES_TO_TURN && !top.toolResult?.length);
        if (settled) {
          hasOlder = true;
          return true;
        }
      }
      count++;
      top = message;
      start = lineStart;
      return false;
    });
    return { start: hasOlder ? start : 0, hasOlder };
  }

  /** Where the first messages sent begin, for `readOlder`; absent when they start the conversation. */
  getOlderCursor(): number | undefined {
    return this.olderCursor;
  }

  /**
   * The page of messages that ends where `cursor` says a page begins. A cursor
   * that is not a line start in the watched file (the file was replaced) reads
   * as the start of the conversation rather than as half a line.
   */
  async readOlder(cursor: number): Promise<ConversationPage> {
    const filePath = this.filePath;
    if (!filePath || cursor <= 0 || cursor > this.offset) return { messages: [] };
    try {
      if (!(await endsLine(filePath, cursor))) return { messages: [] };
      const top = await this.pageTop(filePath, cursor);
      const parse = createConversationLineParser();
      const messages: ConversationMessage[] = [];
      await readCompleteLines(
        filePath,
        top.start,
        (line) => {
          const message = parse(line);
          if (message) messages.push(message);
        },
        cursor,
      );
      return top.hasOlder ? { messages, olderCursor: top.start } : { messages };
    } catch {
      return { messages: [] };
    }
  }

  private async readAndNotify(): Promise<void> {
    if (!this.filePath || !this.ccSessionId) return;
    if (this.reading) {
      this.pendingRead = true;
      return;
    }
    this.reading = true;
    try {
      const filePath = this.filePath;
      const newMessages = await this.readNewMessages();
      if (newMessages.length === 0 || filePath !== this.filePath) return;
      for (const listener of this.listeners) {
        try {
          listener(newMessages);
        } catch (err) {
          console.warn('[conversation-watcher] listener error:', err);
        }
      }
    } finally {
      this.reading = false;
      if (this.pendingRead) {
        this.pendingRead = false;
        void this.readAndNotify();
      }
    }
  }

  private closeWatcher(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        /* ignore */
      }
      this.watcher = null;
    }
  }

  stop(): void {
    this.closeWatcher();
    this.stopAwaiting();
    this.listeners.clear();
    this.foundListeners.clear();
    this.filePath = null;
    this.ccSessionId = null;
    this.offset = 0;
    this.olderCursor = undefined;
  }

  getCcSessionId(): string | null {
    return this.ccSessionId;
  }
}
