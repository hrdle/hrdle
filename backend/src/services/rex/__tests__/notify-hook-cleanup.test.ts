import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeNotifyHooks, stripNotifyHooksJson, stripNotifyHooksToml } from '../notify-hook-cleanup';

const ours = new Set(['/home/u/bin/hrdle notify', 'hrdle notify']);

describe('stripNotifyHooksJson', () => {
  test('removes our hook and keeps the others beside it', () => {
    const before = JSON.stringify({
      model: 'x',
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/x/smart.py' }, { type: 'command', command: '/home/u/bin/hrdle notify' }] }],
        PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: 'hrdle notify' }] }],
      },
    });
    const { content, removed } = stripNotifyHooksJson(before, ours);
    expect(removed).toBe(2);
    const out = JSON.parse(content);
    expect(out.model).toBe('x');
    expect(out.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: '/x/smart.py' }] }]);
    expect(out.hooks.PostToolUse).toBeUndefined();
  });

  test('leaves a file with none of ours untouched', () => {
    const before = '{ "hooks": { "Stop": [{ "hooks": [{ "command": "other notify" }] }] } }';
    expect(stripNotifyHooksJson(before, ours)).toEqual({ content: before, removed: 0 });
  });
});

describe('stripNotifyHooksToml', () => {
  test('removes our tables and keeps the rest as written', () => {
    const before = [
      'default_model = "k3"',
      '',
      '[[hooks]]',
      'event = "Stop"',
      'command = "/home/u/bin/hrdle notify"',
      '',
      '[[hooks]]',
      'event = "PermissionRequest"',
      'command = "hrdle notify"',
      '',
      '# >>> herdr kimi integration',
      '[[hooks]]',
      'event = "Stop"',
      'command = "bash herdr.sh"',
      '',
    ].join('\n');
    const { content, removed } = stripNotifyHooksToml(before, ours);
    expect(removed).toBe(2);
    expect(content).toBe(
      ['default_model = "k3"', '', '# >>> herdr kimi integration', '[[hooks]]', 'event = "Stop"', 'command = "bash herdr.sh"', ''].join('\n'),
    );
  });
});

describe('removeNotifyHooks', () => {
  test('rewrites only from the installed binary, and backs the file up first', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'notify-hooks-'));
    const data = path.join(home, 'data');
    mkdirSync(path.join(home, '.codex'));
    const file = path.join(home, '.codex', 'hooks.json');
    const before = JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: '/home/u/bin/hrdle notify' }] }] } });
    writeFileSync(file, before);

    expect(await removeNotifyHooks({ home, dataDir: data, execPath: '/usr/bin/bun' })).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe(before);

    const done = await removeNotifyHooks({ home, dataDir: data, execPath: '/home/u/bin/hrdle' });
    expect(done.map((d) => d.removed)).toEqual([1]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ hooks: {} });
    expect(readFileSync(done[0].backup, 'utf8')).toBe(before);
  });
});
