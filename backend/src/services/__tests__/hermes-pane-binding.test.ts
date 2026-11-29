import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyHermesBindings, type HerdrAgentPane } from '../herdr';
import {
  activeSessions,
  bindPanes,
  HermesPaneBinding,
  POLICY_KEY_PREFIX,
  probeDb,
  readCandidates,
  resumeIdFromArgv,
  type BindingCandidate,
} from '../hermes-pane-binding';

// The shapes below are the ones Hermes 0.23 (schema 33) writes: the policy row
// is JSON, and the client environment inside it is a JSON string.
function policyValue(env: Record<string, string>): string {
  return JSON.stringify({ entry: { session_id: 'x' }, policy: { client_env_json: JSON.stringify(env), cwd: '/w' } });
}

function makeDb(path: string): Database {
  const db = new Database(path);
  db.run('CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at REAL, ended_at REAL, source TEXT)');
  db.run('CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT)');
  return db;
}

function addSession(db: Database, id: string, started: number, ended: number | null, env?: Record<string, string>) {
  db.run('INSERT INTO sessions VALUES (?, ?, ?, ?)', [id, started, ended, 'local']);
  if (env) db.run('INSERT INTO state_meta VALUES (?, ?)', [POLICY_KEY_PREFIX + id, policyValue(env)]);
}

const pane = (paneId: string, argv?: string[]) => ({ paneId, workspaceId: paneId.split(':')[0], argv });

describe('Hermes pane binding', () => {
  let dir: string;
  let db: Database;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hermes-bind-'));
    db = makeDb(join(dir, 'state.db'));
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('reads the pane each session recorded, and skips sessions that recorded none', () => {
    addSession(db, 'local-a', 100, null, { PATH: '/bin', HERDR_PANE_ID: 'w1:p1', HERDR_WORKSPACE_ID: 'w1' });
    addSession(db, 'local-b', 200, null, { PATH: '/bin' });
    expect(probeDb(db)).toBe('available');
    expect(readCandidates(db)).toEqual([
      { sessionId: 'local-a', paneId: 'w1:p1', workspaceId: 'w1', startedAt: 100, ended: false },
    ]);
  });

  test('the probe tells a fresh store from a changed format', () => {
    expect(probeDb(db)).toBe('unknown-yet');
    db.run('INSERT INTO state_meta VALUES (?, ?)', ['gateway.local_policy.v2:local-a', '{}']);
    expect(probeDb(db)).toBe('unsupported');
    db.run('INSERT INTO state_meta VALUES (?, ?)', [`${POLICY_KEY_PREFIX}local-a`, JSON.stringify({ policy: { client_env_json: 5 } })]);
    expect(probeDb(db)).toBe('unsupported');
    db.run('DROP TABLE state_meta');
    expect(probeDb(db)).toBe('unsupported');
  });

  test('/new in a pane: the open, newer session wins over the one it ended', () => {
    const candidates: BindingCandidate[] = [
      { sessionId: 'old', paneId: 'w1:p1', workspaceId: 'w1', startedAt: 100, ended: true },
      { sessionId: 'new', paneId: 'w1:p1', workspaceId: 'w1', startedAt: 200, ended: false },
    ];
    expect(bindPanes([pane('w1:p1')], candidates, new Set(['old', 'new']))).toEqual(new Map([['w1:p1', 'new']]));
  });

  test('a resume in another pane takes the session there, and away from its first pane', () => {
    const candidates: BindingCandidate[] = [
      { sessionId: 'moved', paneId: 'w2:p1', workspaceId: 'w2', startedAt: 300, ended: false },
      { sessionId: 'stays', paneId: 'w2:p1', workspaceId: 'w2', startedAt: 100, ended: false },
    ];
    const bound = bindPanes(
      [pane('w2:p1'), pane('w3:p1', ['python3', '-c', '--resume', 'moved'])],
      candidates,
      new Set(['moved', 'stays']),
    );
    expect(bound).toEqual(new Map([['w3:p1', 'moved'], ['w2:p1', 'stays']]));
  });

  test('a resume of an id Hermes does not know is ignored', () => {
    expect(bindPanes([pane('w3:p1', ['hermes', '--resume', 'nope'])], [], new Set())).toEqual(new Map());
  });

  test('a pane id herdr reused for another workspace does not inherit the old session', () => {
    const candidates: BindingCandidate[] = [{ sessionId: 's', paneId: 'w7:p1', workspaceId: 'w5', startedAt: 1, ended: false }];
    expect(bindPanes([{ paneId: 'w7:p1', workspaceId: 'w7' }], candidates, new Set(['s']))).toEqual(new Map());
  });

  test('resume ids are read in each form', () => {
    expect(resumeIdFromArgv(['hermes', '--resume', 'local-a'])).toBe('local-a');
    expect(resumeIdFromArgv(['hermes', '--resume=local-a'])).toBe('local-a');
    expect(resumeIdFromArgv(['hermes', '-r', 'local-a'])).toBe('local-a');
    expect(resumeIdFromArgv(['hermes', '--resume', '--yolo'])).toBeUndefined();
    expect(resumeIdFromArgv(undefined)).toBeUndefined();
  });

  test('an unbound pane says why: not configured, or configured but older', () => {
    addSession(db, 'local-a', 100, null, { HERDR_PANE_ID: 'w1:p1', HERDR_WORKSPACE_ID: 'w1' });
    const path = join(dir, 'state.db');
    const unconfigured = new HermesPaneBinding(() => [path], () => false);
    expect(unconfigured.resolve([pane('w1:p1'), pane('w2:p1')])).toEqual(new Map([
      ['w1:p1', { sessionId: 'local-a', working: false }],
      ['w2:p1', { missing: 'hermes-not-configured' }],
    ]));
    const configured = new HermesPaneBinding(() => [path], () => true);
    expect(configured.resolve([pane('w2:p1')])?.get('w2:p1')).toEqual({ missing: 'hermes-predates-setup' });
  });

  test('an unreadable format hands the decision back to herdr', () => {
    db.run('INSERT INTO state_meta VALUES (?, ?)', ['gateway.local_policy.v2:local-a', '{}']);
    const binding = new HermesPaneBinding(() => [join(dir, 'state.db')], () => true);
    expect(binding.resolve([pane('w1:p1')])).toBeUndefined();
  });
});

describe('whether a Hermes turn is under way', () => {
  const NOW = 10_000;
  function db(): Database {
    const d = new Database(':memory:');
    d.run(`CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, finish_reason TEXT,
      timestamp REAL, display_kind TEXT, active INTEGER DEFAULT 1)`);
    return d;
  }
  const add = (d: Database, session: string, role: string, finish: string | null, at = NOW - 5, kind: string | null = null) =>
    d.run('INSERT INTO messages (session_id, role, finish_reason, timestamp, display_kind) VALUES (?, ?, ?, ?, ?)', [session, role, finish, at, kind]);

  test('open after a prompt, a tool call or its result; closed after any other finish', () => {
    const d = db();
    add(d, 'prompted', 'user', null);
    add(d, 'calling', 'user', null); add(d, 'calling', 'assistant', 'tool_calls');
    add(d, 'running', 'assistant', 'tool_calls'); add(d, 'running', 'tool', null);
    add(d, 'done', 'user', null); add(d, 'done', 'assistant', 'stop');
    add(d, 'cut', 'assistant', 'length');
    expect([...activeSessions(d, ['prompted', 'calling', 'running', 'done', 'cut'], NOW)].sort())
      .toEqual(['calling', 'prompted', 'running']);
  });

  test('a hidden nudge does not reopen a turn; an abandoned or stopped turn is not working', () => {
    const d = db();
    add(d, 'nudged', 'assistant', 'stop'); add(d, 'nudged', 'user', null, NOW - 5, 'hidden');
    add(d, 'abandoned', 'user', null, NOW - 2 * 60 * 60);
    // What `/stop` leaves: the cut tool result, then a hidden assistant row.
    add(d, 'stopped', 'assistant', 'tool_calls'); add(d, 'stopped', 'tool', null); add(d, 'stopped', 'assistant', null, NOW - 5, 'hidden');
    expect(activeSessions(d, ['nudged', 'abandoned', 'stopped'], NOW)).toEqual(new Set());
  });
});

describe('applying the binding to herdr agent panes', () => {
  const agentPanes = () => new Map<string, HerdrAgentPane>([
    ['w1:p1', { agent: 'hermes', sessionId: 'wrong-from-gateway' }],
    ['w2:p1', { agent: 'hermes', sessionId: 'wrong-from-gateway' }],
  ]);

  test('the binding replaces herdr\'s report, including with nothing', () => {
    const panes = agentPanes();
    applyHermesBindings(panes, [pane('w1:p1'), pane('w2:p1')], () => new Map([
      ['w1:p1', { sessionId: 'right' }],
      ['w2:p1', { missing: 'hermes-predates-setup' as const }],
    ]));
    expect(panes.get('w1:p1')).toEqual({ agent: 'hermes', sessionId: 'right', sessionMissing: undefined });
    expect(panes.get('w2:p1')).toEqual({ agent: 'hermes', sessionId: undefined, sessionMissing: 'hermes-predates-setup' });
  });

  test('a turn under way shows as working, whatever herdr says', () => {
    const panes = agentPanes();
    panes.set('w1:p1', { agent: 'hermes', status: 'idle' });
    applyHermesBindings(panes, [pane('w1:p1')], () => new Map([['w1:p1', { sessionId: 's', working: true }]]));
    expect(panes.get('w1:p1')?.status).toBe('working');
  });

  test('without a usable binding, herdr\'s report stands', () => {
    const panes = agentPanes();
    panes.set('w3:p1', { agent: 'hermes' });
    applyHermesBindings(panes, [pane('w1:p1'), pane('w3:p1')], () => undefined);
    expect(panes.get('w1:p1')?.sessionId).toBe('wrong-from-gateway');
    expect(panes.get('w3:p1')?.sessionMissing).toBe('hermes-unsupported');
  });
});
