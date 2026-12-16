import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asksForRating, parseAntigravityMode, parseAntigravityPanel, parseAntigravityProgress } from '../antigravity-screen';

// Antigravity CLI 1.5.31.
const RULE = '─'.repeat(60);
const screen = (typed: string, footer: string, above: string[] = []) =>
  ['  Hello.', '', ...above, RULE, `> ${typed}`.trimEnd(), RULE, footer].join('\n');

describe('Antigravity CLI mode', () => {
  test('is the first field on the right of the footer', () => {
    expect(parseAntigravityMode(screen('', 'esc to cancel          accept-edits · Gemini 3.1 Pro · low'))).toBe('acceptEdits');
    expect(parseAntigravityMode(screen('', '? for shortcuts                plan · Gemini 3.1 Pro · low'))).toBe('plan');
    expect(parseAntigravityMode(screen('hi', '? for shortcuts                auto · Gemini 3.1 Pro · low'))).toBe('auto');
  });

  test('is the default one when the footer names none', () => {
    expect(parseAntigravityMode(screen('', '? for shortcuts                       Gemini 3.1 Pro · low'))).toBe('manual');
  });

  test('is read off the empty input box when a narrow footer leaves it out', () => {
    expect(parseAntigravityMode(screen('Accept-edits mode: file edits auto-a...', '? for shortcuts'))).toBe('acceptEdits');
    expect(parseAntigravityMode(screen('Plan mode: research & plan only (shi...', '? for shortcuts'))).toBe('plan');
  });

  test('is unknown where neither says it, and while a dialog is up', () => {
    expect(parseAntigravityMode(screen('something typed', '? for shortcuts'))).toBeNull();
    expect(parseAntigravityMode(`Command\n${RULE}\n\nRun this command?\n> 1. Yes, run command\n  2. No, cancel`)).toBeNull();
  });
});

describe('Antigravity CLI progress', () => {
  test('is the line above the input box, over a tip', () => {
    const working = ['⡿  Running command... 3s', '└ Tip: View and review artifacts with /artifact.'];
    expect(parseAntigravityProgress(screen('', 'esc to cancel', working))).toEqual({ glyph: '⡿', label: 'Running command...', detail: '3s' });
    expect(parseAntigravityProgress(screen('', 'esc to cancel', ['⣯  Generating...']))).toEqual({ glyph: '⣯', label: 'Generating...' });
    expect(parseAntigravityProgress(screen('', '? for shortcuts'))).toBeNull();
  });
});

describe('Antigravity CLI panels', () => {
  test('run from the input box to the keys they take', () => {
    const model = readFileSync(join(import.meta.dir, '../pane-readers/__tests__/fixtures/antigravity-model.txt'), 'utf8');
    const lines = parseAntigravityPanel(model)?.lines ?? [];
    expect(lines[0]).toBe('Switch Model');
    expect(lines.at(-1)).toStartWith('Keyboard: ');
  });

  test('keep the keys that ran on, and not the footer', () => {
    const agents = ['', 'Available Agents', '> ● default  Default agent', '', 'Keyboard: ↑/↓ Navigate  enter Select  esc Go', 'Back', '', 'esc to cancel'];
    expect(parseAntigravityPanel(screen('/agents', agents.join('\n')))?.lines.slice(-2)).toEqual(['Keyboard: ↑/↓ Navigate  enter Select  esc Go', 'Back']);
    const context = ['└ Context Usage', '  ↑/↓ Scroll · pgup/pgdown Page · esc Close', `${' '.repeat(40)}Gemini 3.1 Pro · low`];
    expect(parseAntigravityPanel(screen('', context.join('\n')))?.lines).toEqual(context.slice(0, 2));
  });

  // Off a phone, 48 columns wide.
  const footer = `${' '.repeat(17)}auto · Gemini 4 Hydrogen · high`;

  test('that scroll are read where a narrow pane breaks the keys before esc', () => {
    const usage = [
      '└ Models & Quota',
      '',
      'GEMINI MODELS',
      '  Weekly Limit Remaining',
      '',
      '  ↑/↓ Scroll · pgup/pgdown Page',
      '  ctrl+end Bottom · ctrl+home Top · esc Close',
    ];
    expect(parseAntigravityPanel(screen('', [...usage, footer].join('\n')))?.lines).toEqual(usage);
    expect(parseAntigravityPanel(screen('', [...usage.slice(0, -1), footer].join('\n')))).toBeNull();
  });

  test('to choose in are read whether the pane breaks esc off the keys or cuts it', () => {
    const model = ['Switch Model', '', '> Gemini 4 Hydrogen', '', 'Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select', '  esc Go Back'];
    expect(parseAntigravityPanel(screen('', [...model, '', footer].join('\n')))?.lines).toEqual(model);
    const config = ['Settings', '', '> Agent Mode                   auto', '', 'Keyboard: ↑/↓ Navigate  ←/→ Change  enter Select'];
    expect(parseAntigravityPanel(screen('', [...config, '', footer].join('\n')))?.lines).toEqual(config);
  });

  test('the footer alone is no panel', () => {
    expect(parseAntigravityPanel(screen('', '? for shortcuts                       Gemini 3.1 Pro · low'))).toBeNull();
  });
});

test('the rating prompt is told from talk about it', () => {
  const asked = ["How's the CLI experience so far? Help us improve:", '  [1] Good  [2] Fine  [3] Bad  [0] Skip'];
  expect(asksForRating(['  Hello.', '', ...asked].join('\n'))).toBe(true);
  expect(asksForRating(screen('', '? for shortcuts'))).toBe(false);
});
