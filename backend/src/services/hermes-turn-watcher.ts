import { watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import { HermesSessionStore, readHermesDb } from './hermes';

/**
 * A finished Hermes turn, seen in its database rather than heard from a hook.
 *
 * Hermes can run shell hooks, but each one needs a line in its config and a
 * first-use approval inside the TUI, so a hook-based notification is one more
 * thing a fresh install lacks. Every turn is written to `state.db` as it
 * happens, though, and the assistant row that ends one carries
 * `finish_reason = 'stop'` where a row that calls tools carries `tool_calls`.
 * That row is the same event, from a source that needs nothing configured.
 *
 * Only sessions live in a pane are watched, and only rows written after the
 * watch began are reported: a session's history is not news.
 */
export interface HermesLiveSession {
  sessionId: string;
  cwd?: string;
}

export interface HermesTurnEnd {
  sessionId: string;
  cwd?: string;
  /** Tool names called during the turn, for the kind of work it was. */
  tools: string[];
  /** The text of the row that ended it. */
  text: string;
}

const DEBOUNCE_MS = 300;

interface Tracked {
  dbPath: string;
  cwd?: string;
  /** Highest message id already accounted for. */
  lastId: number;
}

interface Row {
  id: number;
  role: string;
  content: string | null;
  tool_calls: string | null;
  finish_reason: string | null;
}

function toolNames(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const calls = JSON.parse(raw) as Array<{ function?: { name?: unknown } }>;
    return Array.isArray(calls)
      ? calls.map((c) => c?.function?.name).filter((n): n is string => typeof n === 'string')
      : [];
  } catch {
    return [];
  }
}

/** Rows after `lastId`, and the turn they end, if one ends among them. */
export function turnEndIn(rows: Row[]): { lastId: number; end?: { tools: string[]; text: string } } {
  let lastId = 0;
  let tools: string[] = [];
  let end: { tools: string[]; text: string } | undefined;
  for (const row of rows) {
    lastId = Math.max(lastId, row.id);
    if (row.role === 'user') tools = [];
    if (row.role !== 'assistant') continue;
    for (const name of toolNames(row.tool_calls)) if (!tools.includes(name)) tools.push(name);
    if (row.finish_reason === 'stop') {
      end = { tools, text: row.content ?? '' };
      tools = [];
    }
  }
  return { lastId, end };
}

export class HermesTurnWatcher {
  private readonly tracked = new Map<string, Tracked>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly onTurnEnd: (turn: HermesTurnEnd) => void,
    private readonly store = new HermesSessionStore(),
  ) {}

  async track(live: HermesLiveSession[]): Promise<void> {
    const wanted = new Map(live.map((s) => [s.sessionId, s]));
    for (const id of this.tracked.keys()) if (!wanted.has(id)) this.tracked.delete(id);
    for (const [sessionId, session] of wanted) {
      if (this.tracked.has(sessionId)) continue;
      const found = await this.store.findSession(sessionId).catch(() => undefined);
      if (!found) continue;
      const lastId = readHermesDb(found.dbPath, (db) =>
        db.query<{ id: number | null }, [string]>('SELECT max(id) AS id FROM messages WHERE session_id = ?').get(sessionId)?.id ?? 0, -1);
      if (lastId < 0) continue;
      this.tracked.set(sessionId, { dbPath: found.dbPath, cwd: session.cwd ?? found.cwd, lastId });
    }
    this.syncWatchers();
  }

  /**
   * One watcher per database directory. SQLite in WAL mode writes `-wal`
   * first and folds it back at a checkpoint, and either file may be replaced,
   * so the directory is watched rather than a file whose inode can go away.
   */
  private syncWatchers(): void {
    const dbs = new Set([...this.tracked.values()].map((t) => t.dbPath));
    for (const [dbPath, watcher] of this.watchers) {
      if (dbs.has(dbPath)) continue;
      watcher.close();
      this.watchers.delete(dbPath);
    }
    for (const dbPath of dbs) {
      if (this.watchers.has(dbPath)) continue;
      const name = basename(dbPath);
      try {
        const watcher = watch(dirname(dbPath), { persistent: false }, (_event, file) => {
          if (!file || file.toString().startsWith(name)) this.onChange(dbPath);
        });
        watcher.on('error', () => {
          watcher.close();
          this.watchers.delete(dbPath);
        });
        this.watchers.set(dbPath, watcher);
      } catch {
        // unwatchable directory: no notifications for it, nothing else breaks
      }
    }
  }

  private onChange(dbPath: string): void {
    const pending = this.timers.get(dbPath);
    if (pending) clearTimeout(pending);
    this.timers.set(dbPath, setTimeout(() => {
      this.timers.delete(dbPath);
      this.check(dbPath);
    }, DEBOUNCE_MS));
  }

  private check(dbPath: string): void {
    for (const [sessionId, entry] of this.tracked) {
      if (entry.dbPath !== dbPath) continue;
      const rows = readHermesDb(dbPath, (db) =>
        db.query<Row, [string, number]>(
          'SELECT id, role, content, tool_calls, finish_reason FROM messages WHERE session_id = ? AND id > ? ORDER BY id',
        ).all(sessionId, entry.lastId), [] as Row[]);
      if (rows.length === 0) continue;
      const { lastId, end } = turnEndIn(rows);
      entry.lastId = lastId;
      if (!end) continue;
      try {
        this.onTurnEnd({ sessionId, cwd: entry.cwd, ...end });
      } catch (error) {
        console.warn('[hermes-watcher] turn end handler failed:', error);
      }
    }
  }
}
