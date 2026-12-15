import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { geminiState, geminiStateOfTitle, parseGeminiMode, parseGeminiPanel, parseGeminiProgress } from '../gemini-screen';

const fixture = (name: string) => Bun.file(join(import.meta.dir, '../pane-readers/__tests__/fixtures', `gemini-${name}.txt`)).text();
const screen = (above: string, mode: string) =>
  [above, '─'.repeat(44), mode, '▄'.repeat(44), ' >   Type your message or @path/to/file', '▀'.repeat(44), ' workspace (/directory)   /model', ' ~/proj   Auto'].join('\n');

describe('the window title', () => {
  test('says the state, padded to its width', () => {
    const of = (title: string) => geminiStateOfTitle(title.padEnd(80));
    expect(of('◇  Ready (app)')).toBe('idle');
    expect(of('✦  Working… (app)')).toBe('working');
    expect(of('✦  Reading the file')).toBe('working');
    expect(of('⏲  Working… (app)')).toBe('working');
    expect(of('✋  Action Required (app)')).toBe('blocked');
    expect(of('✳ Claude Code')).toBeUndefined();
    expect(geminiStateOfTitle('◇  Ready (app)')).toBeUndefined();
  });

  test('turned off, leaves the screen to say it', async () => {
    const working = screen(' ⠇ Thinking... (esc to cancel, 3s)', ' Shift+Tab to accept edits');
    expect(geminiState(undefined, working)).toBe('working');
    expect(geminiState(undefined, await fixture('idle'))).toBe('idle');
    expect(geminiState(undefined, await fixture('shell'))).toBe('blocked');
    expect(geminiState(undefined, await fixture('model'))).toBe('idle');
    expect(geminiState(undefined, '$ gemini')).toBe('unknown');
  });

  test('asks for nothing over a command that has gone quiet', async () => {
    const required = '✋  Action Required (app)'.padEnd(80);
    expect(geminiState(required, screen(' ⠇ Working... (esc to cancel, 40s)', ' Shift+Tab to accept edits'))).toBe('working');
    expect(geminiState(required, await fixture('shell'))).toBe('blocked');
  });
});

test('the progress line', () => {
  expect(parseGeminiProgress(screen(' ⠇ Thinking... (esc to cancel, 1m 3s)      ? for shortcuts', ' YOLO Ctrl+Y'))).toEqual({
    glyph: '⠇',
    label: 'Thinking...',
    detail: '1m 3s',
  });
  expect(parseGeminiProgress(screen(' ⠋ Executing Hook: hrdle-rex (esc to cancel, 0s)', ' YOLO Ctrl+Y'))?.label).toBe('Working...');
  expect(parseGeminiProgress(screen('                  ? for shortcuts', ' YOLO Ctrl+Y'))).toBeNull();
});

test('the mode', () => {
  expect(parseGeminiMode(screen('', ' Shift+Tab to accept edits'))).toBe('manual');
  expect(parseGeminiMode(screen('', ' auto-accept edits Shift+Tab to plan'))).toBe('acceptEdits');
  expect(parseGeminiMode(screen('', ' plan Shift+Tab to manual'))).toBe('plan');
  expect(parseGeminiMode(screen('', ' YOLO Ctrl+Y'))).toBe('bypass');
  expect(parseGeminiMode('plan Shift+Tab to manual')).toBeNull();
});

describe('a panel', () => {
  test('is the picker drawn in place of the input box', async () => {
    const panel = parseGeminiPanel(await fixture('model'));
    expect(panel?.lines[0]).toBe('Select Model');
    expect(panel?.lines.at(-1)).toContain('Esc to close');
  });

  test('is not a question, nor what is above the input box', async () => {
    for (const name of ['shell', 'ask', 'trust-narrow', 'idle']) expect(parseGeminiPanel(await fixture(name))).toBeNull();
  });
});
