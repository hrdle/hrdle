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
    expect(agentOfApp('kimi-code')).toBe('kimi');
    expect(agentOfApp('vim')).toBeUndefined();
  });

  test('the session id is read from each agent\'s resume command', () => {
    expect(sessionIdInCommand(['claude', '--resume', 'abc'])).toBe('abc');
    expect(sessionIdInCommand(['codex', 'resume', 'r1'])).toBe('r1');
    expect(sessionIdInCommand(['kimi', '-r', 'session_k1'])).toBe('k1');
    expect(
      sessionIdInCommand(['pi', '--session', '/h/.pi/agent/sessions/x/2026_0a1b2c3d-0000-4000-8000-000000000000.jsonl']),
    ).toBe('0a1b2c3d-0000-4000-8000-000000000000');
    expect(sessionIdInCommand(['grok'])).toBeNull();
  });

  test('Claude\'s id comes from the file it keeps per process', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-ids-'));
    mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
    writeFileSync(path.join(home, '.claude', 'sessions', '42.json'), JSON.stringify({ sessionId: 'cc-1' }));
    expect(claudeSessionIdOfPid(42, home)).toBe('cc-1');
    expect(claudeSessionIdOfPid(43, home)).toBeNull();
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

  test('the session id source differs by agent', () => {
    expect(agentSessionIdOf('claude', { owner: { pid: 7 } }, [], () => 'from-pid')).toBe('from-pid');
    expect(agentSessionIdOf('opencode', { id: 'ses_x' }, [])).toBe('ses_x');
    expect(agentSessionIdOf('grok', undefined, [{ program: 'grok', command: ['grok', '--resume', 'g1'], chosen: true }])).toBe('g1');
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
