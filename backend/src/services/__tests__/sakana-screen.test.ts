import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cycleToMode } from '../claude-mode';
import { sakanaSlashCommands } from '../sakana-commands';
import { parseSakanaMode, parseSakanaPanel, parseSakanaProgress } from '../sakana-screen';

// Screens as Sakana Code 0.2.1 draws them, 80 columns wide.
const RULE = '─'.repeat(80);
const box = (mode: string, dir = 'app', draft = 'Ask Sakana Code  ·  enter send  ·  ctrl+c quit') =>
  [RULE, `› ${draft}`, RULE, ` fugu-max · high · ${dir} · ${mode}  shift+tab change mode`];
const screen = (...lines: string[]) => lines.join('\n');
const MODEL = [
  '● The command printed hi.', '', `─ Model ${'─'.repeat(72)}`, '', '  ><> fugu-max', '      sakana-namazu', '', '  ↑↓ browse · enter next · esc cancel',
];

describe('Sakana Code progress line', () => {
  test('what it is doing and for how long, without the key hints', () => {
    const line = '  Running command…  (2s · esc interrupt · ctrl+o tool calls)';
    expect(parseSakanaProgress(screen('▌ run please', '', '            ><>', line, ...box('read-only')))).toEqual({
      glyph: '><>', label: 'Running command…', detail: '2s',
    });
    expect(parseSakanaProgress(screen('  Compacting the context…  (1m 02s · esc cancel)', ...box('read-only')))?.detail).toBe('1m 02s');
  });

  test('nothing when idle, and not from words in the conversation', () => {
    expect(parseSakanaProgress(screen('● All done here.', '', '   ><>', '', ...box('read-only')))).toBeNull();
    expect(parseSakanaProgress(screen('  Working…  (2s · esc interrupt)', '● It says that while it runs.', ...box('read-only')))).toBeNull();
  });
});

describe('Sakana Code permission mode', () => {
  test('the footer names it, whatever the directory is called', () => {
    expect(parseSakanaMode(screen(...box('workspace-write')))).toBe('workspaceWrite');
    expect(parseSakanaMode(screen(...box('full-access', 'read-only')))).toBe('fullAccess');
    expect(parseSakanaMode(screen(RULE, '› hi', RULE, ' fugu-max · high · app · read-only'))).toBe('readOnly');
  });

  test('a panel in place of the input box names none', () => {
    expect(parseSakanaMode(screen(...MODEL))).toBeNull();
  });

  test('Shift+Tab is pressed until the footer agrees', async () => {
    const cycle = ['workspace-write', 'read-only'];
    let at = 0;
    const io = {
      read: async () => screen(...box(cycle[at % 2]!)),
      pressShiftTab: async () => { at++; },
      sleep: async () => {},
    };
    expect(await cycleToMode('readOnly', io, parseSakanaMode)).toEqual({ ok: true, mode: 'readOnly' });
    expect(at).toBe(1);
  });
});

describe('Sakana Code panels', () => {
  test('its title, its rows and its keys', () => {
    expect(parseSakanaPanel(screen(...MODEL))?.lines).toEqual([
      'Model', '', '><> fugu-max', '    sakana-namazu', '', '↑↓ browse · enter next · esc cancel',
    ]);
  });

  test('the input box is not one', () => {
    expect(parseSakanaPanel(screen(...MODEL, ...box('read-only')))).toBeNull();
  });
});

describe('Sakana Code palette', () => {
  test('its own commands, then the skills it reads, the project first', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sakana-skills-'));
    const cwd = join(home, 'app');
    const skill = (dir: string, name: string, description: string) => {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n`);
    };
    skill(join(home, '.agents', 'skills'), 'shared', 'user');
    skill(join(home, '.claude', 'skills'), 'claude-only', 'not read by Sakana');
    skill(join(cwd, '.agents', 'skills'), 'shared', 'project');
    skill(join(cwd, '.sakana', 'skills'), 'own', 'project');
    const commands = await sakanaSlashCommands(cwd, home);
    expect(commands.filter((c) => c.kind === 'skill').map((c) => [c.name, c.description])).toEqual([['own', 'project'], ['shared', 'project']]);
    expect(commands.some((c) => c.name === 'model')).toBe(true);
    expect(commands.some((c) => c.name === 'exit')).toBe(false);
  });
});
