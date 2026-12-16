import { Database } from 'bun:sqlite';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileHeadSync, readFileTailSync } from '../utils/file-slice';
import { numberOrUndefined } from '../utils/number';
import type { AgentTokenUsage } from './agent-providers';
import { CachedSessionStore, StoreThreadService, type ThreadDetails } from './agent-session-store';
import {
  type AntigravityStep,
  ERROR_STEP_TYPE,
  errorStepText,
  finalAnswer,
  isoOf,
  parseStep,
  promptText,
} from './antigravity-transcript';

/**
 * Antigravity CLI (Google, the successor of Gemini CLI) keeps everything under
 * `~/.gemini/antigravity-cli`: one SQLite table lists its conversations, and
 * each has a directory under `brain/` with the transcript in it, beside a
 * database of its own whose rows are protobuf. The databases belong to a
 * running agy, so they are opened readonly per query and anything unexpected
 * reads as empty.
 */
export interface AntigravitySessionInfo {
  sessionId: string;
  cwd: string;
  /** Absolute path of the transcript. */
  path: string;
  title?: string;
  firstPrompt?: string;
  createdAt?: string;
  updatedAt: string;
}

interface SummaryRow {
  conversation_id: string;
  title: string | null;
  preview: string | null;
  workspace_uris: string | null;
  last_modified_time: string | null;
  /** Set on a subagent's, which is a turn of its parent. */
  parent_conversation_id: string | null;
}

export function antigravityDir(home = homedir()): string {
  return join(home, '.gemini', 'antigravity-cli');
}

/** Go's `2026-12-16 04:01:30.341936621+00:00`. */
function isoTime(value: string | null): string | undefined {
  const ms = Date.parse((value ?? '').replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function firstDirectory(uris: string | null): string | undefined {
  try {
    const list = JSON.parse(uris ?? '[]') as unknown;
    const uri = Array.isArray(list) ? list.find((u) => typeof u === 'string' && u.startsWith('file://')) : undefined;
    return uri ? fileURLToPath(uri) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the context is measured against: Antigravity compacts at 512k tokens,
 * and its own `/context` counts up to that rather than to the model's window.
 * Measured for Gemini models only, so another one gets no percent.
 */
const COMPACTS_AT = 512_000;

export function contextUsage(step: AntigravityStep): AgentTokenUsage | undefined {
  const fresh = numberOrUndefined(step.input_tokens);
  if (fresh === undefined) return undefined;
  const contextTokens = fresh + (numberOrUndefined(step.cache_read_tokens) ?? 0);
  const contextMaxTokens = step.model?.startsWith('gemini-') ? COMPACTS_AT : undefined;
  return {
    model: step.model,
    contextTokens,
    contextMaxTokens,
    contextPercent: contextMaxTokens
      ? Math.min(100, Math.round((contextTokens / contextMaxTokens) * 1000) / 10)
      : undefined,
  };
}

const RECAP_MAX_CHARS = 500;

export interface AntigravityTail {
  tokenUsage?: AgentTokenUsage;
  recap?: string;
  recapAt?: string;
}

/** The latest usage and answer in a transcript's text. After a compaction the context is unknown until the next answer. */
export function parseAntigravityTail(text: string): AntigravityTail {
  const tail: AntigravityTail = {};
  let compacted = false;
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0 && !((tail.tokenUsage || compacted) && tail.recap); i--) {
    const step = parseStep(lines[i] ?? '');
    if (step?.type === 'CHECKPOINT') compacted = true;
    if (step?.type !== 'PLANNER_RESPONSE') continue;
    if (!tail.tokenUsage && !compacted) tail.tokenUsage = contextUsage(step);
    const answer = tail.recap ? undefined : finalAnswer(step);
    if (answer) {
      tail.recap = answer.length > RECAP_MAX_CHARS ? `${answer.slice(0, RECAP_MAX_CHARS)}...` : answer;
      tail.recapAt = isoOf(step);
    }
  }
  return tail;
}

const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 512 * 1024;

export class AntigravitySessionStore extends CachedSessionStore<AntigravitySessionInfo> {
  private readonly tails = new Map<string, { size: number; tail: AntigravityTail }>();
  private readonly heads = new Map<string, Pick<AntigravitySessionInfo, 'firstPrompt' | 'createdAt'>>();

  constructor(private readonly root = antigravityDir()) {
    super();
  }

  /** Undefined for what is not a conversation id: it comes in from a URL. */
  transcriptPath(sessionId: string): string | undefined {
    if (!CONVERSATION_ID.test(sessionId)) return undefined;
    return join(this.root, 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
  }

  /** The current usage and latest answer, re-read only when the file has grown. */
  readTail(session: AntigravitySessionInfo): AntigravityTail {
    let size: number;
    try {
      size = statSync(session.path).size;
    } catch {
      return {};
    }
    const cached = this.tails.get(session.path);
    if (cached?.size === size) return cached.tail;
    const tail = parseAntigravityTail(readFileTailSync(session.path, TAIL_BYTES) ?? '');
    this.tails.set(session.path, { size, tail });
    return tail;
  }

  async readTranscript(sessionId: string): Promise<string> {
    const path = this.transcriptPath(sessionId);
    return path ? readFile(path, 'utf8') : '';
  }

  /** The turns that failed without an answer, by their step. */
  readErrors(sessionId: string): Map<number, string> {
    const errors = new Map<number, string>();
    if (!CONVERSATION_ID.test(sessionId)) return errors;
    const rows = this.query<{ idx: number; step_payload: Uint8Array | null }>(
      join(this.root, 'conversations', `${sessionId}.db`),
      `SELECT idx, step_payload FROM steps WHERE step_type = ${ERROR_STEP_TYPE}`,
    );
    for (const { idx, step_payload } of rows) {
      const text = step_payload && errorStepText(step_payload);
      if (text) errors.set(idx, text);
    }
    return errors;
  }

  protected scan(): AntigravitySessionInfo[] {
    return this.query<SummaryRow>(join(this.root, 'conversation_summaries.db'), 'SELECT * FROM conversation_summaries')
      .filter((row) => !row.parent_conversation_id)
      .map((row) => this.toSession(row))
      .filter((s) => s !== undefined);
  }

  private toSession(row: SummaryRow): AntigravitySessionInfo | undefined {
    const path = this.transcriptPath(row.conversation_id);
    const cwd = firstDirectory(row.workspace_uris);
    if (!path || !cwd) return undefined;
    const head = this.readHead(path);
    return {
      sessionId: row.conversation_id,
      cwd,
      path,
      title: row.title || row.preview || undefined,
      ...head,
      updatedAt: isoTime(row.last_modified_time) ?? head.createdAt ?? new Date(0).toISOString(),
    };
  }

  /** The first prompt is not in the list, and is read once. */
  private readHead(path: string): Pick<AntigravitySessionInfo, 'firstPrompt' | 'createdAt'> {
    const known = this.heads.get(path);
    if (known) return known;
    const lines = (readFileHeadSync(path, HEAD_BYTES) ?? '').split('\n');
    const first = lines.map(parseStep).find((s) => s?.type === 'USER_INPUT');
    if (!first) return {};
    const head = { firstPrompt: promptText(first) || undefined, createdAt: isoOf(first) };
    this.heads.set(path, head);
    return head;
  }

  private query<Row>(path: string, sql: string): Row[] {
    if (!existsSync(path)) return [];
    let db: Database | undefined;
    try {
      db = new Database(path, { readonly: true });
      return db.query<Row, []>(sql).all();
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }
}

export class AntigravityService extends StoreThreadService<AntigravitySessionInfo, AntigravitySessionStore> {
  constructor(store = new AntigravitySessionStore()) {
    super(store);
  }

  protected describe(sessions: AntigravitySessionInfo[]): ThreadDetails[] {
    return sessions.map((s) => this.store.readTail(s));
  }
}
