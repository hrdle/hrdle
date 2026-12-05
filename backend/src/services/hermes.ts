import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { numberOrUndefined } from '../utils/number';
import type { AgentTokenUsage } from './agent-providers';
import { CachedSessionStore, StoreThreadService, type ThreadDetails } from './agent-session-store';
import { withoutNativeImageNotes } from './hermes-image-hints';

/**
 * Hermes Agent (Nous Research) keeps every session in SQLite: `state.db` in its
 * home (`$HERMES_HOME`, default `~/.hermes`), and one more per named profile at
 * `profiles/<name>/state.db`. Read the way `opencode.ts` reads its store: open
 * readonly per query, close in a finally, and degrade to nothing rather than
 * throw - the file belongs to a gateway process that writes it continuously.
 *
 * The schema moves fast (66 columns on `sessions` at schema 33, and its own
 * docs call the published list abridged), so rows are read with `SELECT *` and
 * picked apart here. A column that disappears costs a field, not the listing.
 *
 * Sessions that are not a conversation someone had in a directory are left
 * out: delegated subagents, cron and kanban workers, and anything with no
 * working directory (a Telegram or Discord chat through the gateway).
 */

export interface HermesSessionInfo {
  sessionId: string;
  cwd: string;
  /** The database the session lives in: the default home or a profile's. */
  dbPath: string;
  title?: string;
  firstPrompt?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  /** Hermes's own figure: billed when the provider reported one, else its estimate. */
  costUsd?: number;
  createdAt?: string;
  updatedAt: string;
}

/** The gateway's per-session policy rows in `state_meta`. */
export const POLICY_KEY_PREFIX = 'gateway.local_policy.v1:';

const NOT_A_CONVERSATION = new Set(['subagent', 'cron', 'kanban']);
const RECAP_MAX_CHARS = 500;

export function hermesHome(): string {
  return process.env.HERMES_HOME || join(homedir(), '.hermes');
}

/** The default store, then each named profile's. */
export function hermesDbPaths(home = hermesHome()): string[] {
  const paths = [join(home, 'state.db')];
  const profiles = join(home, 'profiles');
  try {
    for (const name of readdirSync(profiles)) paths.push(join(profiles, name, 'state.db'));
  } catch {
    // no profiles
  }
  return paths.filter((p) => existsSync(p));
}

function secondsToIso(seconds: unknown): string | undefined {
  const n = numberOrUndefined(seconds);
  return n !== undefined && n > 0 ? new Date(n * 1000).toISOString() : undefined;
}

function textOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Runs `fn` against a readonly connection, or returns `fallback`. */
export function readHermesDb<T>(dbPath: string, fn: (db: Database) => T, fallback: T): T {
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    return fn(db);
  } catch {
    return fallback;
  } finally {
    db?.close();
  }
}

type Row = Record<string, unknown>;

export function sessionFromRow(row: Row, dbPath: string): HermesSessionInfo | undefined {
  const sessionId = textOrUndefined(row.id);
  const cwd = textOrUndefined(row.cwd);
  if (!sessionId || !cwd) return undefined;
  if (typeof row.source === 'string' && NOT_A_CONVERSATION.has(row.source)) return undefined;
  if (row.hidden === 1) return undefined;
  const createdAt = secondsToIso(row.started_at);
  const actual = numberOrUndefined(row.actual_cost_usd);
  return {
    sessionId,
    cwd,
    dbPath,
    title: textOrUndefined(row.title),
    model: textOrUndefined(row.model),
    inputTokens: numberOrUndefined(row.input_tokens),
    outputTokens: numberOrUndefined(row.output_tokens),
    cacheReadTokens: numberOrUndefined(row.cache_read_tokens),
    // An actual cost of 0 next to a positive estimate is "not reported yet",
    // which is how a fresh OpenRouter session reads.
    costUsd: actual ? actual : numberOrUndefined(row.estimated_cost_usd),
    createdAt,
    updatedAt: secondsToIso(row.last_activity_at) ?? secondsToIso(row.ended_at) ?? createdAt ?? new Date(0).toISOString(),
  };
}

/**
 * The directory of each terminal session, from the gateway's per-session
 * policy. A session begun with `/new` inside a running TUI is written to
 * `sessions` without a `cwd`, though it is the same terminal in the same
 * directory; the policy row still has it. Chat platforms (Telegram, Discord)
 * have no `local` platform here and stay without one.
 */
function localPolicyCwds(db: Database): Map<string, string> {
  const result = new Map<string, string>();
  try {
    const rows = db.query<{ key: string; cwd: unknown; platform: unknown }, [string]>(`
      SELECT key, json_extract(value, '$.policy.cwd') AS cwd, json_extract(value, '$.entry.platform') AS platform
      FROM state_meta WHERE key LIKE ? || '%'
    `).all(POLICY_KEY_PREFIX);
    for (const row of rows) {
      if (row.platform === 'local' && typeof row.cwd === 'string' && row.cwd) {
        result.set(row.key.slice(POLICY_KEY_PREFIX.length), row.cwd);
      }
    }
  } catch {
    // no state_meta, or a shape this does not read: sessions keep their own cwd
  }
  return result;
}

function placeholders(count: number): string {
  return new Array(count).fill('?').join(',');
}

export class HermesSessionStore extends CachedSessionStore<HermesSessionInfo> {
  constructor(private readonly dbPaths: () => string[] = () => hermesDbPaths()) {
    super();
  }

  protected scan(): HermesSessionInfo[] {
    const all: HermesSessionInfo[] = [];
    for (const dbPath of this.dbPaths()) {
      all.push(...readHermesDb(dbPath, (db) => {
        const policyCwds = localPolicyCwds(db);
        const sessions = db.query<Row, []>('SELECT * FROM sessions').all()
          .map((row) => sessionFromRow(row.cwd || typeof row.id !== 'string' ? row : { ...row, cwd: policyCwds.get(row.id) }, dbPath))
          .filter((s): s is HermesSessionInfo => !!s);
        if (sessions.length === 0) return [];
        const prompts = firstTextBySession(db, sessions.map((s) => s.sessionId), 'user', 'MIN');
        // A history row shows words only: an image turn's notes would put a raw
        // path where the prompt goes. An image-only turn has no words to show.
        for (const s of sessions) {
          const first = prompts.get(s.sessionId)?.text;
          s.firstPrompt = first ? withoutNativeImageNotes(first) || undefined : undefined;
        }
        return sessions;
      }, [] as HermesSessionInfo[]));
    }
    return all.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  /** One session's message rows, oldest first. */
  async getMessageRows(sessionId: string): Promise<Row[]> {
    const session = await this.findSession(sessionId);
    if (!session) return [];
    return readHermesDb(session.dbPath, (db) =>
      db.query<Row, [string]>('SELECT * FROM messages WHERE session_id = ? ORDER BY id').all(sessionId), [] as Row[]);
  }

  /** Last assistant text of each session, grouped by database. */
  getRecaps(sessions: HermesSessionInfo[]): Map<string, { recap: string; recapAt?: string }> {
    const result = new Map<string, { recap: string; recapAt?: string }>();
    const byDb = new Map<string, string[]>();
    for (const s of sessions) byDb.set(s.dbPath, [...(byDb.get(s.dbPath) ?? []), s.sessionId]);
    for (const [dbPath, ids] of byDb) {
      const texts = readHermesDb(dbPath, (db) => firstTextBySession(db, ids, 'assistant', 'MAX'), new Map());
      for (const [id, { text, at }] of texts) {
        const trimmed = text.trim();
        result.set(id, {
          recap: trimmed.length > RECAP_MAX_CHARS ? `${trimmed.slice(0, RECAP_MAX_CHARS)}…` : trimmed,
          recapAt: secondsToIso(at),
        });
      }
    }
    return result;
  }
}

/**
 * The first (MIN) or last (MAX) non-blank message of `role` in each session.
 * SQLite's bare-column rule for a single min()/max() aggregate supplies the
 * matching row's content. A summary injected by compaction is not anyone's
 * words, and an archived copy is a duplicate of a live row.
 */
function firstTextBySession(
  db: Database,
  sessionIds: string[],
  role: 'user' | 'assistant',
  pick: 'MIN' | 'MAX',
): Map<string, { text: string; at?: number }> {
  const result = new Map<string, { text: string; at?: number }>();
  if (sessionIds.length === 0) return result;
  const columns = new Set(db.query<{ name: string }, []>('PRAGMA table_info(messages)').all().map((c) => c.name));
  const filters = [
    columns.has('_compressed_summary') ? 'AND coalesce(_compressed_summary, 0) = 0' : '',
    columns.has('active') ? 'AND coalesce(active, 1) = 1' : '',
  ].join(' ');
  const rows = db.query<{ session_id: string; content: string | null; timestamp: number | null }, string[]>(`
    SELECT session_id, content, timestamp, ${pick}(id)
    FROM messages
    WHERE session_id IN (${placeholders(sessionIds.length)})
      AND role = '${role}'
      AND length(trim(coalesce(content, ''), ' ' || char(10) || char(9) || char(13))) > 0
      ${filters}
    GROUP BY session_id
  `).all(...sessionIds);
  for (const row of rows) {
    if (row.content) result.set(row.session_id, { text: row.content, at: row.timestamp ?? undefined });
  }
  return result;
}

function tokenUsageOf(s: HermesSessionInfo): AgentTokenUsage | undefined {
  if (s.inputTokens === undefined && s.outputTokens === undefined && !s.model) return undefined;
  return {
    // Hermes records totals per session, not the context of the last request,
    // so there is no context figure or percentage to show.
    totalInputTokens: s.inputTokens,
    totalCacheReadTokens: s.cacheReadTokens,
    totalOutputTokens: s.outputTokens,
    totalTokens: s.inputTokens !== undefined || s.outputTokens !== undefined
      ? (s.inputTokens ?? 0) + (s.outputTokens ?? 0)
      : undefined,
    model: s.model,
  };
}

/** Exact Hermes sessions by native session id, for the active-sessions list. */
export class HermesService extends StoreThreadService<HermesSessionInfo, HermesSessionStore> {
  constructor(store = new HermesSessionStore()) {
    super(store);
  }

  protected describe(sessions: HermesSessionInfo[]): ThreadDetails[] {
    const recaps = this.store.getRecaps(sessions);
    return sessions.map((s) => ({
      tokenUsage: tokenUsageOf(s),
      recap: recaps.get(s.sessionId)?.recap,
      recapAt: recaps.get(s.sessionId)?.recapAt,
    }));
  }
}
