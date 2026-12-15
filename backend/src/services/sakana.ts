import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { readFileTailSync } from '../utils/file-slice';
import { numberOrUndefined } from '../utils/number';
import type { AgentTokenUsage } from './agent-providers';
import { CachedSessionStore, StoreThreadService, type ThreadDetails } from './agent-session-store';
import { splitAttachedImages } from './sakana-images';

/**
 * Sakana Code lists its sessions in one SQLite table (`~/.sakana/sessions.db`)
 * and keeps each conversation in the directory it ran in, at
 * `<project>/.sakana/sessions/<id>.jsonl`. The table is therefore the only way
 * to find them all; the row exists from the first prompt on, before the first
 * answer. The database belongs to a running Sakana, so it is opened readonly
 * per query and anything unexpected reads as empty.
 */
export interface SakanaSessionInfo {
  sessionId: string;
  cwd: string;
  /** Absolute path of the transcript. */
  path: string;
  title?: string;
  firstPrompt?: string;
  model?: string;
  createdAt?: string;
  updatedAt: string;
}

/** One line of a transcript; only the fields read here. */
export interface SakanaRecord {
  type?: string;
  /** Unix ms. */
  ts?: number;
  role?: string;
  content?: unknown;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
  tool_call_id?: string;
  exit_code?: number;
  response_items?: Array<{ type?: string; summary?: Array<{ text?: string }> }>;
  tool_output_attachments?: Array<{
    call_id?: string;
    meta?: { mime?: string; decodedBytes?: number; sha256?: string };
  }>;
  /** `compaction` */
  summary?: string;
  /** `turn_failed` */
  message?: string;
  /** `token_usage` */
  context_tokens?: number;
  context_window?: number;
  total_input_tokens?: number;
  total_output_tokens?: number;
  total_cached_input_tokens?: number;
}

interface SessionRow {
  id: string;
  project: string;
  title: string | null;
  name: string | null;
  model: string | null;
  created_at: number | null;
  updated_at: number | null;
}

export function sakanaDbPath(): string {
  return join(homedir(), '.sakana', 'sessions.db');
}

export function parseSakanaRecord(line: string): SakanaRecord | undefined {
  if (!line.trim()) return undefined;
  try {
    const parsed = JSON.parse(line) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as SakanaRecord) : undefined;
  } catch {
    return undefined;
  }
}

export function isoTime(ms: unknown): string | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined;
}

/**
 * A `user` record that is what a tool returned rather than what the person
 * wrote: the model is shown a tool's image as a user turn of its own.
 */
export function isToolImageTurn(record: SakanaRecord): boolean {
  return Array.isArray(record.tool_output_attachments) && record.tool_output_attachments.length > 0;
}

/**
 * What an assistant record says. Sakana has the model end its answer with
 * annotations for itself (`<!--pragma[@std/session-title] {...}-->`), which its
 * own screen leaves out.
 */
export function assistantText(record: SakanaRecord): string {
  return typeof record.content === 'string' ? record.content.replace(/(?:\s*<!--pragma\[(?:(?!-->)[\s\S])*-->)+\s*$/, '') : '';
}

/** The answer that ended a turn. Text beside a tool call is narration on the way to it. */
function finalAnswer(record: SakanaRecord): string | undefined {
  if (record.type !== 'message' || record.role !== 'assistant' || record.tool_calls?.length) return undefined;
  return assistantText(record).trim() || undefined;
}

const RECAP_MAX_CHARS = 500;

export interface SakanaTail {
  tokenUsage?: AgentTokenUsage;
  recap?: string;
  recapAt?: string;
}

/**
 * The latest usage and answer in a transcript's text. The totals are Sakana's
 * own running ones, which start over each time the session is resumed. The
 * window is written as 0 for a model Sakana does not know, which gives no percent.
 */
export function parseSakanaTail(text: string): SakanaTail {
  const tail: SakanaTail = {};
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0 && !(tail.tokenUsage && tail.recap); i--) {
    const record = parseSakanaRecord(lines[i] ?? '');
    if (!record) continue;
    if (!tail.tokenUsage && record.type === 'token_usage') {
      const contextTokens = numberOrUndefined(record.context_tokens);
      const contextMaxTokens = numberOrUndefined(record.context_window) || undefined;
      const input = numberOrUndefined(record.total_input_tokens);
      const output = numberOrUndefined(record.total_output_tokens);
      tail.tokenUsage = {
        contextTokens,
        contextMaxTokens,
        contextPercent:
          contextTokens !== undefined && contextMaxTokens
            ? Math.min(100, Math.round((contextTokens / contextMaxTokens) * 1000) / 10)
            : undefined,
        totalInputTokens: input,
        totalCacheReadTokens: numberOrUndefined(record.total_cached_input_tokens),
        totalOutputTokens: output,
        totalTokens: input !== undefined && output !== undefined ? input + output : undefined,
      };
    }
    const answer = tail.recap ? undefined : finalAnswer(record);
    if (answer) {
      tail.recap = answer.length > RECAP_MAX_CHARS ? `${answer.slice(0, RECAP_MAX_CHARS)}...` : answer;
      tail.recapAt = isoTime(record.ts);
    }
  }
  return tail;
}

/**
 * How the latest turn ended: its answer, or the error it failed with. Nothing
 * for a turn that has not ended, rather than the answer to the one before.
 */
export function parseSakanaTurnEnd(text: string): { text: string; at?: string } | undefined {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const record = parseSakanaRecord(lines[i] ?? '');
    if (!record) continue;
    if (record.type === 'message' && record.role === 'user') return undefined;
    if (record.type === 'turn_failed' && typeof record.message === 'string') {
      return { text: record.message, at: isoTime(record.ts) };
    }
    const answer = finalAnswer(record);
    if (answer) return { text: answer, at: isoTime(record.ts) };
  }
  return undefined;
}

// The usage is written only when a turn ends, so through a long turn it lies
// behind everything that turn has written, the reasoning of each call included.
const TAIL_BYTES = [256 * 1024, 4 * 1024 * 1024];

export class SakanaSessionStore extends CachedSessionStore<SakanaSessionInfo> {
  private readonly tails = new Map<string, { size: number; tail: SakanaTail }>();

  constructor(private readonly dbPath = sakanaDbPath()) {
    super();
  }

  /** The current usage and latest answer, re-read only when the file has grown. */
  readTail(session: SakanaSessionInfo): SakanaTail {
    let size: number;
    try {
      size = statSync(session.path).size;
    } catch {
      return {};
    }
    const cached = this.tails.get(session.path);
    if (cached?.size === size) return cached.tail;
    let tail: SakanaTail = {};
    for (const bytes of TAIL_BYTES) {
      tail = parseSakanaTail(readFileTailSync(session.path, bytes) ?? '');
      if ((tail.tokenUsage && tail.recap) || bytes >= size) break;
    }
    this.tails.set(session.path, { size, tail });
    return tail;
  }

  readTranscript(session: SakanaSessionInfo): Promise<string> {
    return readFile(session.path, 'utf8');
  }

  /** How a session's latest turn ended, read now rather than from the list's cache. */
  readTurnEnd(sessionId: string): { text: string; at?: string } | undefined {
    const session = this.query('WHERE id = ?', sessionId)[0];
    const text = session && readFileTailSync(session.path, 512 * 1024);
    return text === undefined ? undefined : parseSakanaTurnEnd(text);
  }

  protected scan(): SakanaSessionInfo[] {
    return this.query('');
  }

  private query(where: string, ...params: string[]): SakanaSessionInfo[] {
    if (!existsSync(this.dbPath)) return [];
    let db: Database | undefined;
    try {
      db = new Database(this.dbPath, { readonly: true });
      return db
        .query<SessionRow, string[]>(`SELECT * FROM sessions ${where}`)
        .all(...params)
        .filter((row) => row.id && row.project)
        .map(toSession);
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }
}

/** The row's `title` is the first prompt; `name` is the title Sakana or the person gave it. */
function toSession(row: SessionRow): SakanaSessionInfo {
  return {
    sessionId: row.id,
    cwd: row.project,
    path: join(row.project, '.sakana', 'sessions', `${row.id}.jsonl`),
    title: row.name || undefined,
    firstPrompt: splitAttachedImages(row.title ?? '').text || undefined,
    model: row.model || undefined,
    createdAt: isoTime(row.created_at),
    updatedAt: isoTime(row.updated_at) ?? isoTime(row.created_at) ?? new Date(0).toISOString(),
  };
}

export class SakanaService extends StoreThreadService<SakanaSessionInfo, SakanaSessionStore> {
  constructor(store = new SakanaSessionStore()) {
    super(store);
  }

  protected describe(sessions: SakanaSessionInfo[]): ThreadDetails[] {
    return sessions.map((s) => {
      const { tokenUsage, recap, recapAt } = this.store.readTail(s);
      return { tokenUsage: tokenUsage || s.model ? { ...tokenUsage, model: s.model } : undefined, recap, recapAt };
    });
  }
}

const defaultStore = new SakanaSessionStore();

/** The project a session belongs to, which `-C` can make another directory than the process's own. */
export async function sakanaProjectOf(sessionId: string): Promise<string | undefined> {
  return (await defaultStore.findSession(sessionId))?.cwd;
}

export function readSakanaTurnEnd(sessionId: string): { text: string; at?: string } | undefined {
  return defaultStore.readTurnEnd(sessionId);
}
