import { describe, expect, test } from 'bun:test';
import { panelOffersStop, parseClaudePanel } from '../claude-panel';

const fixture = (name: string) => Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).text();
const EDGE = '▔'.repeat(60);
const RULE = '─'.repeat(60);

describe('parseClaudePanel', () => {
  test('reads the /model panel from its top edge to the bottom, without the shared indent', async () => {
    const panel = parseClaudePanel(await fixture('claude-panel-model.txt'));
    expect(panel?.lines[0]).toBe('Select model');
    expect(panel?.lines).toContain('❯ 2.  Opus 5.5 ✔             For complex work and everyday tasks');
    expect(panel?.lines.at(-1)).toBe('s to use this session only · Enter to save · Esc to cancel');
  });

  test('reads nothing once the panel is closed', async () => {
    expect(parseClaudePanel(await fixture('claude-panel-closed.txt'))).toBeNull();
  });

  test('cuts off the input box drawn under a panel', () => {
    const screen = ['● done', EDGE, '  Settings  Status', '', '  ❯ Model  opus ›', '', RULE, '❯ ', RULE, '  ⏵⏵ auto mode on'].join('\n');
    expect(parseClaudePanel(screen)?.lines).toEqual(['Settings  Status', '', '❯ Model  opus ›']);
  });

  test('reads a panel taller than the screen, which has no footer', () => {
    const screen = ['x', EDGE, '  Current session', '  ████▌   17% used', '  Skills   % of usage', '                 ↓'].join('\n');
    expect(parseClaudePanel(screen)?.lines).toEqual([
      'Current session',
      '████▌   17% used',
      'Skills   % of usage',
      '               ↓',
    ]);
  });

  test('reads nothing from an empty edge', () => {
    expect(parseClaudePanel(['x', EDGE, '', ''].join('\n'))).toBeNull();
  });
});

describe('the background tasks panel', () => {
  test('reads the list drawn in place of the input box', async () => {
    const panel = parseClaudePanel(await fixture('claude-panel-tasks.txt'));
    expect(panel?.lines[0]).toBe('Background');
    expect(panel?.lines[1]).toBe('1 shell');
    expect(panel?.lines.some((l) => l.startsWith('❯ ● for i in $(seq 1 900)'))).toBe(true);
    expect(panel?.lines.at(-1)).toBe('↑/↓ to navigate · x to stop · Enter to view · Esc to close');
    expect(panelOffersStop(panel!)).toBe(true);
  });

  test("reads one task's detail with its output", async () => {
    const panel = parseClaudePanel(await fixture('claude-panel-task-detail.txt'));
    expect(panel?.lines[0]).toBe('Print a tick every second for 15 minutes');
    expect(panel?.lines.some((l) => l.startsWith('Status:   running'))).toBe(true);
    expect(panel?.lines.some((l) => l.includes('│ tick'))).toBe(true);
    expect(panelOffersStop(panel!)).toBe(true);
  });

  test('offers no stop while a row that cannot be stopped is selected', () => {
    const screen = ['● started', RULE, '  Background', '  1 shell', '', '  ❯   Earlier in this session (0)', '', '  ↑/↓ to navigate · Esc to close'].join('\n');
    expect(parseClaudePanel(screen)?.lines[0]).toBe('Background');
    expect(panelOffersStop(parseClaudePanel(screen)!)).toBe(false);
  });

  test('finds the stop key on a key line wrapped by a narrow pane', () => {
    const screen = [
      '● started',
      RULE,
      '  Wait 10 minutes in the background',
      '  shell',
      '',
      '  Status:   running',
      '',
      '  ← to go back · x to stop · Enter/Space to',
      '  close · Esc to close',
    ].join('\n');
    const panel = parseClaudePanel(screen);
    expect(panel?.lines.at(-1)).toBe('close · Esc to close');
    expect(panelOffersStop(panel!)).toBe(true);
  });

  test('is not read from the input box footer that counts the shells', () => {
    const screen = ['● started', RULE, '❯ ', RULE, '  ⏵⏵ accept edits on · 2 shells · ↓ to manage'].join('\n');
    expect(parseClaudePanel(screen)).toBeNull();
  });
});
