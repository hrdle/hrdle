import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeBackgroundReader } from '../claude-footer';
import { claudeScreenAsks, statusWithScreen } from '../session-list';

const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, '../pane-readers/__tests__/fixtures', name), 'utf8');

describe('statusWithScreen', () => {
  // herdr 0.9.5 reports `idle` through a tabbed AskUserQuestion, and the chat
  // only reads a question while the pane is `blocked`.
  it('turns an idle or done pane showing a question into a blocked one', () => {
    expect(statusWithScreen('idle', true)).toBe('blocked');
    expect(statusWithScreen('done', true)).toBe('blocked');
  });

  it('leaves a working pane alone: the screen read may predate the answer', () => {
    expect(statusWithScreen('working', true)).toBe('working');
  });

  it('changes nothing when no question is on screen', () => {
    expect(statusWithScreen('idle', false)).toBe('idle');
    expect(statusWithScreen('blocked', false)).toBe('blocked');
    expect(statusWithScreen(undefined, false)).toBeUndefined();
  });
});

describe('claudeScreenAsks', () => {
  it('sees a permission prompt', () => {
    expect(claudeScreenAsks(fixture('claude-permission-bash.txt'))).toBe(true);
  });

  // herdr's own rules miss the multi-select and the narrow single question:
  // their footers carry no `enter to select` + `navigate` pair.
  it.each([
    'claude-ask-single.txt',
    'claude-ask-single-narrow.txt',
    'claude-ask-tabs.txt',
    'claude-ask-review.txt',
    'claude-ask-multi.txt',
    'claude-ask-multi-narrow.txt',
    'claude-ask-multi-field.txt',
    'claude-permission-2-1-341.txt',
    'claude-permission-2-1-341-narrow.txt',
  ])('sees Claude Code 2.1.341 asking in %s', (name) => {
    expect(claudeScreenAsks(fixture(name))).toBe(true);
  });

  it('does not see one in ordinary output', () => {
    const RULE = '─'.repeat(80);
    expect(claudeScreenAsks(['● Done.', ' 1. first', ' 2. second', RULE, '❯ ', RULE, '  ⏵⏵ auto mode on'].join('\n'))).toBe(false);
  });
});

describe('ClaudeBackgroundReader.asking', () => {
  it('records what the same screen read says about a question', async () => {
    let screen = 'asking';
    const reader = new ClaudeBackgroundReader(async () => screen, (s) => s === 'asking');
    reader.get('w1:p1', 0, 'idle');
    await Bun.sleep(0);
    expect(reader.asking('w1:p1', 'idle')).toBe(true);
    screen = 'plain';
    await reader.refresh('w1:p1');
    expect(reader.asking('w1:p1', 'idle')).toBe(false);
  });

  it('does not trust a read taken in another status', async () => {
    const reader = new ClaudeBackgroundReader(async () => 'asking', (s) => s === 'asking');
    reader.get('w1:p1', 0, 'idle');
    await Bun.sleep(0);
    // Esc dismissed it: herdr says done, and the read is from before.
    expect(reader.asking('w1:p1', 'done')).toBe(false);
  });

  it('re-reads at once when the status moves, however recent the last read', async () => {
    let reads = 0;
    const reader = new ClaudeBackgroundReader(async () => {
      reads++;
      return 'asking';
    }, (s) => s === 'asking');
    const now = Date.now();
    reader.get('w1:p1', now, 'working');
    await Bun.sleep(0);
    reader.get('w1:p1', now + 100, 'working');
    await Bun.sleep(0);
    expect(reads).toBe(1);
    reader.get('w1:p1', now + 200, 'idle');
    await Bun.sleep(0);
    expect(reads).toBe(2);
    expect(reader.asking('w1:p1', 'idle')).toBe(true);
  });
});
