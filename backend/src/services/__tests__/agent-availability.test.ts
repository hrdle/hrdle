import { describe, expect, test } from 'bun:test';
import { findAgents, loginShell, parseShellPath } from '../agent-availability';

describe('parseShellPath', () => {
  test('takes the marked line out of whatever the rc files printed', () => {
    const out = 'Welcome back\n\n__HRDLE_PATH__/home/u/.local/bin:/usr/bin\nbye\n';
    expect(parseShellPath(out)).toBe('/home/u/.local/bin:/usr/bin');
  });

  test('is null when the shell printed no PATH', () => {
    expect(parseShellPath('')).toBeNull();
    expect(parseShellPath('__HRDLE_PATH__\n')).toBeNull();
  });
});

describe('findAgents', () => {
  test('reports each agent by whether its command is a file on the PATH', () => {
    const onPath = new Set(['claude', 'codex']);
    const seen: string[] = [];
    const result = findAgents('/a:/b', (cmd, path) => {
      seen.push(path);
      return onPath.has(cmd) ? `/a/${cmd}` : null;
    });
    expect(result.agents.claude).toEqual({ installed: true });
    expect(result.agents.codex).toEqual({ installed: true });
    expect(result.agents.pi).toEqual({ installed: false });
    expect(result.agents.opencode).toEqual({ installed: false });
    expect(new Set(seen)).toEqual(new Set(['/a:/b']));
  });
});

describe('loginShell', () => {
  test('takes the account shell when there is one', () => {
    expect(loginShell('/usr/bin/fish', 'darwin')).toBe('/usr/bin/fish');
  });
  test('reads unknown as no answer', () => {
    expect(loginShell('unknown', 'darwin')).toBe('/bin/zsh');
    expect(loginShell(null, 'linux')).toBe('/bin/sh');
  });
});
