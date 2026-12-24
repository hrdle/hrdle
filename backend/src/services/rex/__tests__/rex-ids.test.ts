import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { agentSessionIdOf, agentStatusOf, currentStatus } from '../../backend/rex';
import { keyBytes } from '../rex-keys';
import { unwrapEvent } from '../rex-client';
import { agentOfApp, claudeSessionIdOfPid, paneRefOf, sessionIdInCommand, splitPaneRef, uuidV7Time } from '../rex-ids';

describe('rex ids', () => {
  test('a pane ref carries its session and block', () => {
    const ref = paneRefOf('session:a', 'block:b');
    expect(splitPaneRef(ref)).toEqual({ sessionId: 'session:a', blockId: 'block:b' });
    expect(splitPaneRef('nope')).toBeNull();
  });

  test('a UUIDv7 dates itself', () => {
    expect(uuidV7Time('session:01a248f1-9ff3-7df0-839f-227155234431')?.toISOString()).toBe('2026-12-06T01:22:04.403Z');
  });

  test('agents are named by the app they report', () => {
    expect(agentOfApp('claude-code')).toBe('claude');
    expect(agentOfApp('sakana-code')).toBe('sakana');
    expect(agentOfApp('antigravity')).toBe('antigravity');
    expect(agentOfApp('kimi-code')).toBeUndefined();
    expect(agentOfApp('vim')).toBeUndefined();
  });

  test('the session id is read from each agent\'s resume command', () => {
    expect(sessionIdInCommand(['claude', '--resume', 'abc'])).toBe('abc');
    expect(sessionIdInCommand(['codex', 'resume', 'r1'])).toBe('r1');
    expect(sessionIdInCommand(['claude', '-r', 'r2'])).toBe('r2');
    expect(
      sessionIdInCommand(['pi', '--session', '/h/.pi/agent/sessions/x/2026_0a1b2c3d-0000-4000-8000-000000000000.jsonl']),
    ).toBe('0a1b2c3d-0000-4000-8000-000000000000');
    expect(
      sessionIdInCommand(['/h/.sakana/cli/current/sakana', 'resume', '1797336344239-2cfe1e71', '-C', '/w', '--permission-mode', 'workspace-write']),
    ).toBe('1797336344239-2cfe1e71');
    expect(sessionIdInCommand(['grok'])).toBeNull();
    expect(sessionIdInCommand(['codex', '--no-daemon', '-s', 'workspace-write', 'resume', 'r3'])).toBe('r3');
    expect(sessionIdInCommand(['opencode', '-s', 'ses_1'])).toBe('ses_1');
    expect(sessionIdInCommand(['agy', '--conversation', 'c-1'])).toBe('c-1');
  });

  test('Claude\'s id comes from the file it keeps per process', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-ids-'));
    mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
    writeFileSync(path.join(home, '.claude', 'sessions', '42.json'), JSON.stringify({ sessionId: 'cc-1' }));
    expect(claudeSessionIdOfPid(42, home)).toBe('cc-1');
    expect(claudeSessionIdOfPid(43, home)).toBeNull();
  });

  test('a conversation moved to the background is the one its job names', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-ids-'));
    const write = (file: string, record: object) => {
      mkdirSync(path.dirname(path.join(home, '.claude', file)), { recursive: true });
      writeFileSync(path.join(home, '.claude', file), JSON.stringify(record));
    };
    write('sessions/42.json', { sessionId: 'old', parkedJobId: 'af38c2c8' });
    expect(claudeSessionIdOfPid(42, home)).toBe('old');
    write('jobs/af38c2c8/state.json', { sessionId: 'new' });
    expect(claudeSessionIdOfPid(42, home)).toBe('new');
    write('sessions/42.json', { sessionId: 'old', parkedJobId: '../jobs/af38c2c8' });
    expect(claudeSessionIdOfPid(42, home)).toBe('old');
  });
});

describe('rex backend helpers', () => {
  test('the newest status record is the current one', () => {
    expect(
      currentStatus([
        { state: 'working', updated_at: '2026-12-06T01:00:00Z' },
        { state: 'done', updated_at: '2026-12-06T02:00:00Z' },
      ])?.state,
    ).toBe('done');
  });

  test('an unknown state is unknown, not a wrong one', () => {
    expect(agentStatusOf({ state: 'blocked' })).toBe('blocked');
    expect(agentStatusOf({ state: 'thinking' })).toBe('unknown');
    expect(agentStatusOf(undefined)).toBeUndefined();
  });

  test('a failed turn is over for the agents that end one with an error', () => {
    expect(agentStatusOf({ app: 'sakana-code', state: 'error' })).toBe('done');
    expect(agentStatusOf({ app: 'antigravity', state: 'error' })).toBe('done');
    expect(agentStatusOf({ app: 'codex', state: 'error' })).toBe('done');
    expect(agentStatusOf({ app: 'claude-code', state: 'error' })).toBe('unknown');
  });

  test('the session id source differs by agent', () => {
    expect(agentSessionIdOf('claude', { owner: { pid: 7 } }, [], () => 'from-pid')).toBe('from-pid');
    expect(agentSessionIdOf('opencode', { id: 'ses_x' }, [])).toBe('ses_x');
    expect(agentSessionIdOf('grok', undefined, [{ program: 'grok', command: ['grok', '--resume', 'g1'], chosen: true }])).toBe('g1');
    expect(
      agentSessionIdOf('sakana', undefined, [
        { program: 'sakana', command: ['/h/.sakana/cli/current/sakana', 'resume', '17-ab', '-C', '/w'], chosen: true },
      ]),
    ).toBe('17-ab');
    // A resume record left by another program in the pane is not this agent's.
    expect(agentSessionIdOf('grok', undefined, [{ program: 'claude', command: ['claude', '--resume', 'c1'] }])).toBeUndefined();
  });
});

describe('rex keys and events', () => {
  test('key names become the bytes a terminal sends', () => {
    expect(keyBytes('esc')).toBe('\x1b');
    expect(keyBytes('shift+tab')).toBe('\x1b[Z');
    expect(keyBytes('ctrl+c')).toBe('\x03');
    expect(keyBytes('3')).toBe('3');
    expect(keyBytes('nonsense')).toBeNull();
  });

  test('a block event is unwrapped from its envelopes', () => {
    const ev = unwrapEvent({
      payload: {
        type: 'session_event',
        payload: {
          session_id: 'session:s',
          event: {
            type: 'block_event',
            payload: { block_id: 'block:b', name: 'program_status_changed', payload: { id: '' } },
          },
        },
      },
    });
    expect(ev).toEqual({ type: 'block_event', sessionId: 'session:s', blockId: 'block:b', name: 'program_status_changed', payload: { id: '' } });
  });
});

describe('rex turn notifications', () => {
  // Imported here so the module's own imports load only for this block.
  const load = () => import('../rex-turn-notify');

  test('done is a Stop carrying the agent\'s summary, blocked is a question', async () => {
    const { hookBodyFor } = await load();
    const pane = { agent: 'claude' as const, agentSessionId: 'cc-1', path: '/w' };
    expect(hookBodyFor({ blockId: 'b', state: 'done', msg: 'replied OK' }, pane)).toEqual({
      hook_event_name: 'Stop',
      session_id: 'cc-1',
      cwd: '/w',
      agent: 'claude',
      turn_summary: 'replied OK',
    });
    expect(hookBodyFor({ blockId: 'b', state: 'blocked' }, pane)).toMatchObject({
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion',
    });
    expect(hookBodyFor({ blockId: 'b', state: 'working' }, pane)).toBeNull();
    // A pane with no agent in it announces nothing.
    expect(hookBodyFor({ blockId: 'b', state: 'done' }, { path: '/w' })).toBeNull();
  });

  test('a status event is read out of its block event', async () => {
    const { statusChangeOf } = await load();
    expect(
      statusChangeOf({
        type: 'block_event',
        sessionId: 'session:s',
        blockId: 'block:b',
        name: 'program_status_changed',
        payload: { record: { state: 'done', msg: 'm' } },
      }),
    ).toEqual({ blockId: 'block:b', sessionId: 'session:s', state: 'done', msg: 'm' });
    expect(statusChangeOf({ type: 'block_event', blockId: 'block:b', name: 'bell', payload: {} })).toBeNull();
  });
});
