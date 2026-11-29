import type { Database } from 'bun:sqlite';
import type { AgentSessionMissing } from '../../../shared/types';
import { numberOrUndefined } from '../utils/number';
import { hermesDbPaths, POLICY_KEY_PREFIX, readHermesDb } from './hermes';

export { POLICY_KEY_PREFIX };
import { hermesPaneEnvConfigured } from './hermes-passthrough';

/**
 * Which Hermes session a herdr pane is showing.
 *
 * herdr cannot say: every Hermes turn runs in one gateway process per profile,
 * and herdr's Hermes integration reports the pane from that process's own
 * environment, which is the pane the gateway happened to be started from. So
 * the pane is recorded on the Hermes side instead. A shell-launched client
 * sends the variables named in `terminal.client_env_passthrough` with
 * `session.create`, and the gateway freezes them per session in `state.db`:
 * `state_meta`, key `gateway.local_policy.v1:<session id>`, field
 * `policy.client_env_json` (a JSON string inside the JSON row).
 *
 * The value is frozen at creation, so a session resumed in another pane still
 * names the first one. A resume hrdle or a person starts with
 * `hermes --resume <id>` is visible in the pane's own argv, which wins.
 *
 * The key and its shape are Hermes internals. They are probed rather than
 * trusted, and anything unexpected turns the binding off: the session list
 * then keeps herdr's own report, as before.
 */

const POLICY_KEY_PATTERN = /^gateway\.local_policy\.v(\d+):/;
const CACHE_MS = 5_000;

/** `available`: v1 rows decode. `unknown-yet`: no session has run. */
export type BindingCapability = 'available' | 'unknown-yet' | 'unsupported';

export interface BindingCandidate {
  sessionId: string;
  paneId: string;
  workspaceId?: string;
  /** Epoch seconds. */
  startedAt?: number;
  ended: boolean;
}

export interface HermesPaneRef {
  /** herdr's native pane id (`w3:p1`), the form the client environment holds. */
  paneId: string;
  workspaceId: string;
  /** The pane's foreground process argv, for an explicit `--resume`. */
  argv?: string[];
}

export interface PaneBinding {
  sessionId?: string;
  missing?: AgentSessionMissing;
}

type Row = Record<string, unknown>;

/** The id after `--resume` / `-r`, in either `--resume id` or `--resume=id` form. */
export function resumeIdFromArgv(argv: string[] | undefined): string | undefined {
  if (!argv) return undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--resume' || arg === '-r') && argv[i + 1] && !argv[i + 1].startsWith('-')) return argv[i + 1];
    if (arg.startsWith('--resume=')) return arg.slice('--resume='.length) || undefined;
  }
  return undefined;
}

function decodeClientEnv(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Whether this database's policy rows are the shape this module reads. */
export function probeDb(db: Database): BindingCapability {
  const table = db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'state_meta'").get();
  if (!table?.n) return 'unsupported';
  const keys = db.query<{ key: string }, []>("SELECT key FROM state_meta WHERE key LIKE 'gateway.local_policy.v%' LIMIT 50").all();
  if (keys.length === 0) return 'unknown-yet';
  if (!keys.some((k) => POLICY_KEY_PATTERN.exec(k.key)?.[1] === '1')) return 'unsupported';
  const sample = db.query<{ env: unknown }, [string]>(
    "SELECT json_extract(value, '$.policy.client_env_json') AS env FROM state_meta WHERE key LIKE ? || '%' LIMIT 1",
  ).get(POLICY_KEY_PREFIX);
  return decodeClientEnv(sample?.env) ? 'available' : 'unsupported';
}

export function readCandidates(db: Database): BindingCandidate[] {
  const rows = db.query<Row, [string, string]>(`
    SELECT m.key AS key,
           json_extract(m.value, '$.policy.client_env_json') AS env,
           s.started_at AS started_at,
           s.ended_at AS ended_at
    FROM state_meta m
    LEFT JOIN sessions s ON s.id = substr(m.key, length(?) + 1)
    WHERE m.key LIKE ? || '%' AND instr(m.value, 'HERDR_PANE_ID') > 0
  `).all(POLICY_KEY_PREFIX, POLICY_KEY_PREFIX);
  const result: BindingCandidate[] = [];
  for (const row of rows) {
    const env = decodeClientEnv(row.env);
    const paneId = env?.HERDR_PANE_ID;
    if (typeof row.key !== 'string' || typeof paneId !== 'string' || !paneId) continue;
    result.push({
      sessionId: row.key.slice(POLICY_KEY_PREFIX.length),
      paneId,
      workspaceId: typeof env?.HERDR_WORKSPACE_ID === 'string' ? env.HERDR_WORKSPACE_ID : undefined,
      startedAt: numberOrUndefined(row.started_at),
      ended: row.ended_at !== null && row.ended_at !== undefined,
    });
  }
  return result;
}

/**
 * One session per pane. An explicit `--resume` in a pane's argv names its
 * session outright and takes that session away from every other pane. Of the
 * rest, a pane takes the sessions whose stored pane is this one: still open
 * first, then the one created last, since `/new` starts a newer session in
 * the same pane and ends the old one. A stored workspace that differs is a
 * pane id herdr has since reused, and does not count.
 */
export function bindPanes(
  panes: HermesPaneRef[],
  candidates: BindingCandidate[],
  knownSessions: Set<string>,
): Map<string, string> {
  const result = new Map<string, string>();
  const claimed = new Set<string>();
  for (const pane of panes) {
    const resumed = resumeIdFromArgv(pane.argv);
    if (resumed && knownSessions.has(resumed)) {
      result.set(pane.paneId, resumed);
      claimed.add(resumed);
    }
  }
  for (const pane of panes) {
    if (result.has(pane.paneId)) continue;
    const best = candidates
      .filter((c) => c.paneId === pane.paneId && !claimed.has(c.sessionId))
      .filter((c) => !c.workspaceId || c.workspaceId === pane.workspaceId)
      .sort((a, b) => Number(a.ended) - Number(b.ended) || (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
    if (best) {
      result.set(pane.paneId, best.sessionId);
      claimed.add(best.sessionId);
    }
  }
  return result;
}

interface Snapshot {
  capability: BindingCapability;
  candidates: BindingCandidate[];
  knownSessions: Set<string>;
}

export class HermesPaneBinding {
  private cache: { at: number; value: Snapshot } | null = null;
  private loggedCapability: BindingCapability | null = null;

  constructor(
    private readonly dbPaths: () => string[] = () => hermesDbPaths(),
    private readonly configured: () => boolean = () => hermesPaneEnvConfigured(),
  ) {}

  private snapshot(): Snapshot {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.value;
    const capabilities: BindingCapability[] = [];
    const candidates: BindingCandidate[] = [];
    const knownSessions = new Set<string>();
    for (const dbPath of this.dbPaths()) {
      readHermesDb(dbPath, (db) => {
        const capability = probeDb(db);
        capabilities.push(capability);
        if (capability === 'available') candidates.push(...readCandidates(db));
        for (const row of db.query<{ id: string }, []>('SELECT id FROM sessions').all()) knownSessions.add(row.id);
      }, undefined);
    }
    const capability: BindingCapability = capabilities.includes('available')
      ? 'available'
      : capabilities.includes('unsupported')
        ? 'unsupported'
        : 'unknown-yet';
    if (capability !== this.loggedCapability) {
      if (capability === 'unsupported') {
        console.warn('[hermes] state.db has no readable gateway.local_policy.v1 rows; pane binding is off');
      }
      this.loggedCapability = capability;
    }
    const value = { capability, candidates, knownSessions };
    this.cache = { at: Date.now(), value };
    return value;
  }

  capability(): BindingCapability {
    return this.snapshot().capability;
  }

  /**
   * The session of each Hermes pane, or why there is none. `undefined` means
   * the binding is not usable here and herdr's own report should stand.
   */
  resolve(panes: HermesPaneRef[]): Map<string, PaneBinding> | undefined {
    const { capability, candidates, knownSessions } = this.snapshot();
    if (capability === 'unsupported') return undefined;
    const bound = bindPanes(panes, candidates, knownSessions);
    const configured = this.configured();
    return new Map(panes.map((p): [string, PaneBinding] => {
      const sessionId = bound.get(p.paneId);
      if (sessionId) return [p.paneId, { sessionId }];
      return [p.paneId, { missing: configured ? 'hermes-predates-setup' : 'hermes-not-configured' }];
    }));
  }
}

export const hermesPaneBinding = new HermesPaneBinding();
