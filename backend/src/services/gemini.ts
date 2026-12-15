import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readFileHeadSync, readFileTailSync } from '../utils/file-slice';
import { numberOrUndefined } from '../utils/number';
import type { AgentTokenUsage } from './agent-providers';
import { CachedSessionStore, StoreThreadService, type ThreadDetails } from './agent-session-store';
import { splitAttachedImages } from './gemini-images';
import {
  finalAnswer,
  type GeminiMessage,
  type GeminiToolCall,
  parseGeminiRecord,
  pendingCall,
  promptText,
  replayGemini,
  turnEndOf,
} from './gemini-transcript';

/**
 * Gemini CLI gives each project a directory under `~/.gemini/tmp`, named by a
 * slug and holding the project's path in `.project_root`. Its conversations
 * are `chats/session-<time>-<start of the id>.jsonl` there; a subagent's is in
 * a directory named after its parent, and is a turn of that one rather than a
 * session of its own. Gemini deletes what is older than thirty days.
 */
export interface GeminiSessionInfo {
  sessionId: string;
  cwd: string;
  /** Absolute path of the transcript. */
  path: string;
  title?: string;
  firstPrompt?: string;
  createdAt?: string;
  updatedAt: string;
  /**
   * The file lost its first line, so `sessionId` is only the start of the id,
   * from the file's name. A Gemini that starts deletes every conversation of
   * the project nobody has spoken in yet, one open in another pane included,
   * and that pane then goes on writing without the line. Gemini itself cannot
   * resume such a conversation.
   */
  headless?: boolean;
}

const DEFAULT_TOKEN_LIMIT = 1_048_576;
const GEMMA_4_TOKEN_LIMIT = 256_000;

/** The context window as Gemini CLI itself counts it: one size for every model but Gemma 4. */
export function geminiTokenLimit(model: string | undefined): number {
  return model?.startsWith('gemma-4') ? GEMMA_4_TOKEN_LIMIT : DEFAULT_TOKEN_LIMIT;
}

const RECAP_MAX_CHARS = 500;

export interface GeminiTail {
  title?: string;
  /** When the last message was written. */
  lastAt?: string;
  tokenUsage?: AgentTokenUsage;
  recap?: string;
  recapAt?: string;
}

export function parseGeminiTail(text: string): GeminiTail {
  const { messages, title } = replayGemini(text);
  const tail: GeminiTail = { title, lastAt: messages.findLast((m) => m.timestamp)?.timestamp };
  const answered = messages.findLast((m) => m.type === 'gemini' && m.tokens);
  if (answered) {
    // After a compression the context is unknown until the next answer.
    const compressedSince = messages.lastIndexOf(answered) < messages.findLastIndex((m) => m.summary);
    const contextTokens = compressedSince ? undefined : numberOrUndefined(answered.tokens?.input);
    const contextMaxTokens = geminiTokenLimit(answered.model);
    tail.tokenUsage = {
      contextTokens,
      contextMaxTokens,
      contextPercent:
        contextTokens === undefined ? undefined : Math.min(100, Math.round((contextTokens / contextMaxTokens) * 1000) / 10),
      model: answered.model,
    };
  }
  const last = messages.findLast((m) => finalAnswer(m));
  if (last) {
    const answer = finalAnswer(last)!;
    tail.recap = answer.length > RECAP_MAX_CHARS ? `${answer.slice(0, RECAP_MAX_CHARS)}...` : answer;
    tail.recapAt = last.timestamp;
  }
  return tail;
}

// A picture a tool read is written into the transcript twice, which can push
// the last answer out of the shorter slice.
const TAIL_BYTES = [256 * 1024, 4 * 1024 * 1024];
const HEAD_BYTES = 256 * 1024;

interface Head {
  /** Absent when the file has lost its first line. */
  sessionId?: string;
  createdAt?: string;
  firstPrompt?: string;
}

/** The session's id and first prompt; undefined for a subagent's conversation. */
export function parseGeminiHead(text: string): Head | undefined {
  const lines = text.split('\n');
  const meta = parseGeminiRecord(lines[0] ?? '');
  if (!meta || (meta.kind && meta.kind !== 'main')) return undefined;
  let firstPrompt: string | undefined;
  for (const line of lines) {
    const record = parseGeminiRecord(line);
    const prompt = record && promptText(record);
    if (!prompt) continue;
    firstPrompt = splitAttachedImages(prompt).text || undefined;
    break;
  }
  return { sessionId: meta.sessionId, createdAt: meta.startTime, firstPrompt };
}

function readTitle(path: string): string | undefined {
  try {
    const line = readFileSync(path, 'utf8')
      .split('\n')
      .findLast((l) => l.startsWith('{"$set":') && l.includes('"summary":'));
    return line ? parseGeminiRecord(line)?.$set?.summary : undefined;
  } catch {
    return undefined;
  }
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function geminiTmpDir(home = homedir()): string {
  return join(home, '.gemini', 'tmp');
}

/** The directory Gemini keeps for a project, when it has one. */
export function geminiProjectTempDir(cwd: string, tmpDir = geminiTmpDir()): string | undefined {
  try {
    const { projects } = JSON.parse(readFileSync(join(dirname(tmpDir), 'projects.json'), 'utf8')) as { projects?: Record<string, string> };
    const slug = projects?.[cwd];
    const dir = slug && join(tmpDir, slug);
    return dir && existsSync(dir) ? dir : undefined;
  } catch {
    return undefined;
  }
}

export class GeminiSessionStore extends CachedSessionStore<GeminiSessionInfo> {
  private readonly heads = new Map<string, Head | undefined>();
  private readonly tails = new Map<string, { size: number; tail: GeminiTail }>();

  constructor(private readonly tmpDir = geminiTmpDir()) {
    super();
  }

  /** The current usage, title and latest answer, re-read only when the file has changed size. */
  readTail(path: string, size = statSync(path, { throwIfNoEntry: false })?.size ?? 0): GeminiTail {
    const cached = this.tails.get(path);
    if (cached?.size === size) return cached.tail;
    let tail: GeminiTail = {};
    for (const bytes of TAIL_BYTES) {
      tail = parseGeminiTail(readFileTailSync(path, bytes) ?? '');
      if ((tail.tokenUsage && tail.recap) || bytes >= size) break;
    }
    // Written once, after the first turns, so a long conversation leaves it
    // behind the slice.
    if (!tail.title) {
      tail.title = cached ? cached.tail.title : size > TAIL_BYTES[0]! ? readTitle(path) : undefined;
    }
    this.tails.set(path, { size, tail });
    return tail;
  }

  readTranscript(session: GeminiSessionInfo): Promise<string> {
    return readFile(session.path, 'utf8');
  }

  /** The conversations of a session's subagents, which are billed as its own. */
  subagentTranscripts(session: GeminiSessionInfo): string[] {
    const dir = join(dirname(session.path), session.sessionId);
    return listDir(dir)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => join(dir, name));
  }

  async findSession(sessionId: string): Promise<GeminiSessionInfo | undefined> {
    const found = await super.findSession(sessionId);
    if (found) return found;
    const headless = (await this.listSessions()).find((s) => s.headless && sessionId.startsWith(s.sessionId));
    return headless && { ...headless, sessionId };
  }

  /** The end of a session's conversation, read now rather than from the list's cache. */
  readLatest(sessionId: string): GeminiMessage[] {
    const path = this.pathOf(sessionId);
    return path ? replayGemini(readFileTailSync(path, TAIL_BYTES[1]!) ?? '').messages : [];
  }

  private pathOf(sessionId: string): string | undefined {
    const part = `-${sessionId.slice(0, 8)}.jsonl`;
    return this.files().find((f) => f.path.endsWith(part) && (this.headOf(f.path)?.sessionId ?? sessionId) === sessionId)?.path;
  }

  private files(): Array<{ path: string; project: string }> {
    return listDir(this.tmpDir).flatMap((slug) => {
      const chats = join(this.tmpDir, slug, 'chats');
      return listDir(chats)
        .filter((name) => name.startsWith('session-') && name.endsWith('.jsonl'))
        .map((name) => ({ path: join(chats, name), project: join(this.tmpDir, slug) }));
    });
  }

  /** Read once: the first prompt of a conversation does not change. */
  private headOf(path: string): Head | undefined {
    if (this.heads.has(path)) return this.heads.get(path);
    const head = parseGeminiHead(readFileHeadSync(path, HEAD_BYTES) ?? '');
    if (head?.firstPrompt) this.heads.set(path, head);
    return head;
  }

  protected scan(): GeminiSessionInfo[] {
    const roots = new Map<string, string | undefined>();
    const sessions = new Map<string, GeminiSessionInfo>();
    for (const { path, project } of this.files()) {
      if (!roots.has(project)) {
        roots.set(project, (readFileHeadSync(join(project, '.project_root'), 4096) ?? '').trim() || undefined);
      }
      const cwd = roots.get(project);
      const stat = statSync(path, { throwIfNoEntry: false });
      const head = cwd && stat ? this.headOf(path) : undefined;
      if (!cwd || !stat || !head) continue;
      const start = /-([0-9a-f]{8})\.jsonl$/.exec(path)?.[1];
      const sessionId = head.sessionId ?? start;
      if (!sessionId) continue;
      const tail = this.readTail(path, stat.size);
      const session: GeminiSessionInfo = {
        sessionId,
        ...(head.sessionId ? {} : { headless: true }),
        cwd,
        path,
        title: tail.title,
        firstPrompt: head.firstPrompt,
        createdAt: head.createdAt,
        // Not the file's own time: a Gemini that starts adds a title to the
        // conversation before it.
        updatedAt: tail.lastAt ?? stat.mtime.toISOString(),
      };
      const known = sessions.get(session.sessionId);
      if (!known || known.updatedAt < session.updatedAt) sessions.set(session.sessionId, session);
    }
    return [...sessions.values()];
  }
}

export class GeminiService extends StoreThreadService<GeminiSessionInfo, GeminiSessionStore> {
  constructor(store = new GeminiSessionStore()) {
    super(store);
  }

  protected async wanted(ids: Set<string>): Promise<GeminiSessionInfo[]> {
    const found = await Promise.all([...ids].map((id) => this.store.findSession(id)));
    return found.filter((s) => s !== undefined);
  }

  protected describe(sessions: GeminiSessionInfo[]): ThreadDetails[] {
    return sessions.map((s) => {
      const { tokenUsage, recap, recapAt } = this.store.readTail(s.path);
      return { tokenUsage, recap, recapAt };
    });
  }
}

const defaultStore = new GeminiSessionStore();

export function readGeminiTurnEnd(sessionId: string): { text: string; at?: string } | undefined {
  return turnEndOf(defaultStore.readLatest(sessionId));
}

/** A tool call of this session that is waiting on the person. */
export function readGeminiPendingCall(sessionId: string, name: string): GeminiToolCall | undefined {
  return pendingCall(defaultStore.readLatest(sessionId), name);
}
