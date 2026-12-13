import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCodexPanel } from '../codex-panel';

// Screens captured from Codex 0.177.4 in a 100x40 terminal.
const fixture = (name: string) => readFileSync(join(import.meta.dir, 'fixtures', 'codex-panel', `${name}.txt`), 'utf8');

describe('Codex panels', () => {
  test('a picker is read from its title to its key line, padding collapsed', () => {
    const panel = parseCodexPanel(fixture('model'));
    expect(panel?.lines[0]).toBe('  Select Model and Effort');
    expect(panel?.lines[1]).toBe('');
    expect(panel?.lines[2]).toStartWith('  1. GPT-6.3-Astra');
    expect(panel?.lines.some((l) => l.startsWith('› 3. GPT-6.2-Astra (current)'))).toBe(true);
    expect(panel?.lines.at(-1)).toBe('  enter select · esc back');
    expect(panel?.lines.join('\n')).not.toContain('• ok');
  });

  test('wrapped rows stay with their choice', () => {
    const panel = parseCodexPanel(fixture('permissions'));
    expect(panel?.lines[0]).toBe('  Update Model Permissions');
    expect(panel?.lines).toContain('                               access the internet without approval');
  });

  test('an overlay closed with esc close is read the same way', () => {
    const panel = parseCodexPanel(fixture('status'));
    expect(panel?.lines[0]).toStartWith('>_ Session status');
    expect(panel?.lines.at(-1)).toEndWith('esc close');
  });

  test('a subtitle and a text field are part of the panel', () => {
    expect(parseCodexPanel(fixture('rename'))?.lines).toEqual([
      '  Rename thread',
      '  Generating a title suggestion…',
      '',
      '› hrdle probe',
      '',
      '  enter submit · esc back',
    ]);
    expect(parseCodexPanel(fixture('usage'))?.lines.slice(0, 2)).toEqual(['  Usage', '  Account usage and resets.']);
  });

  test('the idle input box and the diff side pane are not panels', () => {
    expect(parseCodexPanel(fixture('idle'))).toBeNull();
    expect(parseCodexPanel(fixture('diff'))).toBeNull();
  });

  test('a turn in progress offers esc to interrupt, which is no panel', () => {
    const screen = ['• Working (5s • esc to interrupt)', '', '─'.repeat(40), '› ', '─'.repeat(40), '  esc to interrupt'].join('\n');
    expect(parseCodexPanel(screen)).toBeNull();
  });
});
