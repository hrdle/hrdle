import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ANTIGRAVITY_PLUGIN,
  HOOK_FILE,
  HOOK_SCRIPT,
  mergeInitLua,
  mergePluginList,
  mergeSessionStartHook,
  REX_TRUST_LUA,
  removeRexIntegrations,
  rexIntegrationTargets,
  stripInitLua,
  stripPluginList,
  stripSessionStartHook,
} from '../rex-integrations';

describe('mergeSessionStartHook', () => {
  test('adds the hook beside the other hooks', () => {
    const before = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'hrdle notify' }] }] } });
    const out = JSON.parse(mergeSessionStartHook(before, `/d/${HOOK_FILE} codex`));
    expect(out.hooks.Stop).toHaveLength(1);
    expect(out.hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: `/d/${HOOK_FILE} codex`, timeout: 10 }] }]);
  });

  test('replaces an earlier copy of the hook and keeps the others', () => {
    const before = JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ type: 'command', command: 'other' }] },
          { hooks: [{ type: 'command', command: `/old/${HOOK_FILE} codex` }] },
        ],
      },
    });
    const out = JSON.parse(mergeSessionStartHook(before, `/new/${HOOK_FILE} codex`));
    expect(out.hooks.SessionStart.map((e: { hooks: Array<{ command: string }> }) => e.hooks[0].command)).toEqual([
      'other',
      `/new/${HOOK_FILE} codex`,
    ]);
  });

  test('is unchanged when run twice', () => {
    const once = mergeSessionStartHook(null, `/d/${HOOK_FILE} grok`);
    expect(mergeSessionStartHook(once, `/d/${HOOK_FILE} grok`)).toBe(once);
  });
});

describe('mergePluginList', () => {
  test('adds the entry once', () => {
    const once = mergePluginList('{"plugins": ["./herdr-opencode"]}', 'plugins', './x');
    expect(JSON.parse(once).plugins).toEqual(['./herdr-opencode', './x']);
    expect(mergePluginList(once, 'plugins', './x')).toBe(once);
  });
});

describe('mergeInitLua', () => {
  test('appends the block after what the person wrote', () => {
    const out = mergeInitLua('rex.set("a", 1)\n');
    expect(out.startsWith('rex.set("a", 1)\n\n-- hrdle: begin')).toBe(true);
    expect(out).toContain(REX_TRUST_LUA);
  });

  test('rewrites the block in place', () => {
    const old = 'top\n-- hrdle: begin (rewritten by hrdle)\nstale\n-- hrdle: end\nbottom\n';
    const out = mergeInitLua(old);
    expect(out).not.toContain('stale');
    expect(out.startsWith('top\n-- hrdle: begin')).toBe(true);
    expect(out.endsWith('-- hrdle: end\nbottom\n')).toBe(true);
    expect(mergeInitLua(out)).toBe(out);
  });
});

describe('rexIntegrationTargets', () => {
  test('the hook targets plan the script and the hook file, then nothing once written', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-int-'));
    const data = path.join(home, 'data');
    const grok = rexIntegrationTargets(home, data).find((t) => t.target === 'grok');
    const hooks = path.join(home, '.grok', 'hooks', 'hrdle-rex.json');
    const plan = await grok?.plan();
    expect(plan?.map((f) => f.file)).toEqual([path.join(data, HOOK_FILE), hooks]);
    for (const f of plan ?? []) {
      mkdirSync(path.dirname(f.file), { recursive: true });
      writeFileSync(f.file, f.content);
    }
    expect(await grok?.plan()).toBeUndefined();
    expect(readFileSync(hooks, 'utf8')).toContain(`${HOOK_FILE} grok`);
  });

  test('Antigravity gets a plugin of its own, then nothing once written', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-int-'));
    const data = path.join(home, 'data');
    const target = rexIntegrationTargets(home, data).find((t) => t.target === 'antigravity');
    const dir = path.join(home, '.gemini', 'config', 'plugins', ANTIGRAVITY_PLUGIN);
    const plan = await target?.plan();
    expect(plan?.map((f) => f.file)).toEqual([path.join(data, HOOK_FILE), path.join(dir, 'plugin.json'), path.join(dir, 'hooks.json')]);
    for (const f of plan ?? []) {
      mkdirSync(path.dirname(f.file), { recursive: true });
      writeFileSync(f.file, f.content);
    }
    expect(await target?.plan()).toBeUndefined();
    const hook = [{ type: 'command', command: `${path.join(data, HOOK_FILE)} antigravity` }];
    expect(JSON.parse(readFileSync(path.join(dir, 'hooks.json'), 'utf8'))).toEqual({
      [ANTIGRAVITY_PLUGIN]: { SessionStart: hook, PreInvocation: hook },
    });
  });

  test('a hooks file that is not JSON is reported, not overwritten', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-int-'));
    mkdirSync(path.join(home, '.grok', 'hooks'), { recursive: true });
    writeFileSync(path.join(home, '.grok', 'hooks', 'hrdle-rex.json'), '{ nope');
    const grok = rexIntegrationTargets(home, home).find((t) => t.target === 'grok');
    await expect(grok?.plan()).rejects.toThrow('not JSON');
  });
});

describe('the codex target', () => {
  const codexAt = (home: string, version: [number, number] | null) =>
    rexIntegrationTargets(home, home, async () => version).find((t) => t.target === 'codex');

  test('a Codex that reports itself needs nothing installed', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-int-'));
    expect(await codexAt(home, [0, 176])?.plan()).toBeUndefined();
    expect(await codexAt(home, [1, 0])?.plan()).toBeUndefined();
  });

  test('an older Codex is asked to update', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-int-'));
    await expect(codexAt(home, [0, 175])?.plan()).rejects.toThrow('update Codex to 0.176');
    await expect(codexAt(home, null)?.plan()).rejects.toThrow('could not read the Codex version');
  });

  test("the hook an earlier setup left in Codex's hooks.json is taken out, the person's stay", async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'rex-int-'));
    const file = path.join(home, '.codex', 'hooks.json');
    mkdirSync(path.dirname(file), { recursive: true });
    const mine = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } });
    writeFileSync(file, mergeSessionStartHook(mine, `/d/${HOOK_FILE} codex`));
    const plan = await codexAt(home, [0, 177])?.plan();
    expect(plan?.map((f) => f.file)).toEqual([file]);
    expect(JSON.parse(plan?.[0]?.content ?? '{}').hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: 'echo hi' }] }]);
    writeFileSync(file, plan?.[0]?.content ?? '');
    expect(await codexAt(home, [0, 177])?.plan()).toBeUndefined();
  });
});

describe('HOOK_SCRIPT', () => {
  // The script's end writes to the agent's terminal; cut there, it says what it would report.
  const script = HOOK_SCRIPT.replace(/# A hook has no terminal[\s\S]*$/, 'echo "$@"; echo "in $dir"\n');
  const run = (agent: string, payload: object, env: Record<string, string> = {}) => {
    const r = Bun.spawnSync(['sh', '-c', script, 'hook', agent], {
      stdin: new TextEncoder().encode(JSON.stringify(payload)),
      env: { PATH: process.env.PATH ?? '', HOME: '/home/u', OSC7577_TOKEN: 't', ...env },
    });
    return r.stdout.toString().trim();
  };

  test('reports a Grok conversation', () => {
    expect(run('grok', { sessionId: 'a', cwd: '/home/u/project' })).toBe(`grok --resume a\nin ${process.cwd()}`);
  });

  test('reports the conversation Antigravity is in, a subagent as its parent, and answers with JSON', () => {
    const id = '593fca65-3fa1-49b3-8d55-9043701f6ad9';
    const payload = { conversationId: '1e1d3a3c-7c17-44df-bb4f-b2360a687fcf', cwd: '/w/アプリ 1', lastUserInput: '"cwd":"/x"', rootConversationId: id };
    // Its hooks run in the plugin's directory, not in the conversation's.
    expect(run('antigravity', payload)).toBe(`{}\nagy --conversation ${id}\nin /w/アプリ 1`);
    expect(run('antigravity', payload, { OSC7577_TOKEN: '' })).toBe('{}');
  });

  test('reports nothing for Codex, which reports itself', () => {
    expect(run('codex', { session_id: 'a', cwd: '/home/u/project' })).toBe('');
  });
});

describe('taking it back', () => {
  test('stripSessionStartHook leaves the person their own entries', () => {
    const mine = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } });
    const merged = mergeSessionStartHook(mine, `/d/${HOOK_FILE} codex`);
    expect(JSON.parse(stripSessionStartHook(merged) ?? '')).toEqual(JSON.parse(mine));
    expect(stripSessionStartHook(mine)).toBeNull();
  });

  test('stripSessionStartHook drops the event once nothing is left in it', () => {
    const merged = mergeSessionStartHook('{"model":"x"}', `/d/${HOOK_FILE} codex`);
    expect(JSON.parse(stripSessionStartHook(merged) ?? '')).toEqual({ model: 'x', hooks: {} });
  });

  test('stripPluginList and stripInitLua undo their merges', () => {
    const cli = '{"plugins":["./mine"]}';
    expect(JSON.parse(stripPluginList(mergePluginList(cli, 'plugins', './x'), 'plugins', './x') ?? '')).toEqual(JSON.parse(cli));
    const lua = 'rex.set("a", 1)\n';
    expect(stripInitLua(mergeInitLua(lua))).toBe(lua);
    expect(stripInitLua(mergeInitLua(null))).toBe('');
    expect(stripInitLua(lua)).toBeNull();
  });

  test('removeRexIntegrations takes back every file and leaves others alone', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'home-'));
    const data = path.join(home, 'data');
    const saved = process.env.XDG_CONFIG_HOME;
    delete process.env.XDG_CONFIG_HOME;
    try {
      mkdirSync(path.join(home, '.codex'), { recursive: true });
      mkdirSync(path.join(home, '.grok', 'hooks'), { recursive: true });
      mkdirSync(path.join(home, '.config', 'rex'), { recursive: true });
      mkdirSync(path.join(home, '.config', 'opencode', 'hrdle-rex-resume'), { recursive: true });
      mkdirSync(data, { recursive: true });
      writeFileSync(path.join(home, '.codex', 'hooks.json'), mergeSessionStartHook(null, `${data}/${HOOK_FILE} codex`));
      writeFileSync(path.join(home, '.grok', 'hooks', 'hrdle-rex.json'), '{}');
      writeFileSync(path.join(home, '.grok', 'hooks', 'other.json'), '{}');
      const plugins = path.join(home, '.gemini', 'config', 'plugins');
      for (const name of [ANTIGRAVITY_PLUGIN, 'other']) mkdirSync(path.join(plugins, name), { recursive: true });
      writeFileSync(path.join(home, '.config', 'rex', 'init.lua'), mergeInitLua('-- mine\n'));
      writeFileSync(path.join(home, '.config', 'opencode', 'cli.json'), mergePluginList('{}', 'plugins', './hrdle-rex-resume'));
      writeFileSync(path.join(data, HOOK_FILE), HOOK_SCRIPT);
      const r = await removeRexIntegrations(home, data);
      expect(r.failed).toEqual([]);
      expect(existsSync(path.join(home, '.grok', 'hooks', 'hrdle-rex.json'))).toBe(false);
      expect(existsSync(path.join(home, '.grok', 'hooks', 'other.json'))).toBe(true);
      expect(existsSync(path.join(data, HOOK_FILE))).toBe(false);
      expect(existsSync(path.join(plugins, ANTIGRAVITY_PLUGIN))).toBe(false);
      expect(existsSync(path.join(plugins, 'other'))).toBe(true);
      expect(existsSync(path.join(home, '.config', 'opencode', 'hrdle-rex-resume'))).toBe(false);
      expect(readFileSync(path.join(home, '.config', 'rex', 'init.lua'), 'utf8')).toBe('-- mine\n');
      expect(JSON.parse(readFileSync(path.join(home, '.config', 'opencode', 'cli.json'), 'utf8'))).toEqual({ plugins: [] });
      expect(readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8')).not.toContain(HOOK_FILE);
      expect((await removeRexIntegrations(home, data)).removed).toEqual([]);
    } finally {
      if (saved !== undefined) process.env.XDG_CONFIG_HOME = saved;
    }
  });
});
