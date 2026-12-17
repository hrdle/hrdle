import { describe, expect, test } from 'bun:test';
import { resolveSessionTarget } from '../session-target';

/**
 * Session resolution for the CLI commands an agent runs from inside its own
 * pane - `hrdle glasses` and `hrdle stt-prompt`: the block it
 * runs in (its id, then /proc ancestor ↔ pane foreground pid) → cwd unique
 * match → --session required.
 */

interface Pane {
  blockId: string;
  isActive?: boolean;
  pid?: number;
}

function session(id: string, currentPath: string, blocks: Pane[]) {
  return { id, currentPath, blocks };
}

describe('resolveSessionTarget', () => {
  test('unique exact cwd match resolves, preferring the active pane', () => {
    const sessions = [
      session('a', '/home/u/proj', [
        { blockId: '%0', isActive: false, pid: 100 },
        { blockId: '%1', isActive: true, pid: 101 },
      ]),
      session('b', '/home/u/other', [{ blockId: '%0', isActive: true, pid: 200 }]),
    ];
    const r = resolveSessionTarget(sessions, '/home/u/proj', new Set());
    expect(r).toEqual({ target: { sessionId: 'a', blockId: '%1' } });
  });

  test('prefix cwd match resolves (Bash tool in a subdirectory)', () => {
    const sessions = [
      session('a', '/home/u/proj', [{ blockId: '%0', isActive: true, pid: 100 }]),
      session('b', '/home/u/other', [{ blockId: '%0', isActive: true, pid: 200 }]),
    ];
    const r = resolveSessionTarget(sessions, '/home/u/proj/packages/x', new Set());
    expect(r).toEqual({ target: { sessionId: 'a', blockId: '%0' } });
  });

  test('nested projects: the deepest cwd prefix wins', () => {
    const sessions = [
      session('outer', '/home/u/proj', [{ blockId: '%0', isActive: true, pid: 100 }]),
      session('inner', '/home/u/proj/sub', [{ blockId: '%0', isActive: true, pid: 200 }]),
    ];
    const r = resolveSessionTarget(sessions, '/home/u/proj/sub/dir', new Set());
    expect(r).toEqual({ target: { sessionId: 'inner', blockId: '%0' } });
  });

  test('worktree: ambiguous cwd falls back to the ancestor pid match', () => {
    // Two sessions share one cwd (worktree); only one's agent is our ancestor.
    const sessions = [
      session('a', '/home/u/proj', [{ blockId: '%0', isActive: true, pid: 100 }]),
      session('b', '/home/u/proj', [{ blockId: '%3', isActive: false, pid: 200 }]),
    ];
    const ancestors = new Set([1, 50, 200, 201]); // our ppid chain includes pane b's agent
    const r = resolveSessionTarget(sessions, '/home/u/proj', ancestors);
    expect(r).toEqual({ target: { sessionId: 'b', blockId: '%3' } });
  });

  test('fully ambiguous (no cwd, no ancestor match) is an error', () => {
    const sessions = [
      session('a', '/home/u/proj', [{ blockId: '%0', pid: 100 }]),
      session('b', '/home/u/proj', [{ blockId: '%0', pid: 200 }]),
    ];
    const r = resolveSessionTarget(sessions, '/elsewhere', new Set([999]));
    expect('error' in r && r.error).toContain('--session');
  });

  test('ancestor match with several candidates is an error', () => {
    const sessions = [
      session('a', '/x/a', [{ blockId: '%0', pid: 100 }]),
      session('b', '/x/b', [{ blockId: '%0', pid: 200 }]),
    ];
    const r = resolveSessionTarget(sessions, '/elsewhere', new Set([100, 200]));
    expect('error' in r).toBe(true);
  });

  test('a block moved to another session is followed, not its directory', () => {
    const sessions = [
      session('left', '/home/u/proj', [{ blockId: 'block:other', pid: 100 }]),
      session('now', '/home/u/elsewhere', [{ blockId: 'block:me', pid: 200 }]),
    ];
    expect(resolveSessionTarget(sessions, '/home/u/proj', new Set(), 'block:me')).toEqual({
      target: { sessionId: 'now', blockId: 'block:me' },
    });
    expect(resolveSessionTarget(sessions, '/home/u/proj', new Set([200]))).toEqual({
      target: { sessionId: 'now', blockId: 'block:me' },
    });
  });

  test('a block id this server does not list falls back to the directory', () => {
    const sessions = [session('a', '/home/u/proj', [{ blockId: 'block:other', pid: 100 }])];
    expect(resolveSessionTarget(sessions, '/home/u/proj', new Set(), 'block:gone')).toEqual({
      target: { sessionId: 'a', blockId: 'block:other' },
    });
  });
});
