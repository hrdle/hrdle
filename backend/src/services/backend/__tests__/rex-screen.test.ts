import { describe, expect, test } from 'bun:test';
import { parseScreen } from '../rex-transport';

const modes = (visible: boolean, screen = 'primary') => ({
  screen,
  modes: [{ number: 25, set: visible }, { number: 25, set: false, ansi: true }],
});

describe('parseScreen', () => {
  test('the trailing cursor placement is the cursor, not part of the last row', () => {
    const s = parseScreen('old\r\n➜ ~ echo hello\r\n\x1b[1;16H', 2, modes(true));
    expect(s.cursor).toEqual({ x: 15, y: 0, visible: true });
    expect(s.text).toBe('➜ ~ echo hello\n');
  });

  test('empty rows under the prompt are rows, so the screen lines up with the cursor', () => {
    // A cleared screen of three rows with history above it.
    const s = parseScreen('258\r\n259\r\n➜ ~ \r\n\r\n\x1b[1;6H', 3, modes(true));
    expect(s.text.split('\n')).toEqual(['➜ ~ ', '', '']);
    expect(s.cursor.y).toBe(0);
  });

  test('a program that hid the cursor keeps it hidden', () => {
    expect(parseScreen('a\x1b[2;5H', 2, modes(false)).cursor.visible).toBe(false);
  });

  test('an ANSI mode 25 is not the cursor mode', () => {
    const s = parseScreen('a\x1b[1;1H', 1, { modes: [{ number: 25, set: false, ansi: true }] });
    expect(s.cursor.visible).toBe(true);
  });

  test('unreadable modes still draw the cursor', () => {
    expect(parseScreen('a\x1b[1;2H', 1, null).cursor).toEqual({ x: 1, y: 0, visible: true });
  });

  test('the alternate screen is reported', () => {
    expect(parseScreen('a\x1b[1;1H', 1, modes(true, 'alternate')).altScreen).toBe(true);
  });

  test('bracketed paste follows mode 2004', () => {
    const on = parseScreen('a\x1b[1;1H', 1, { modes: [{ number: 2004, set: true }] });
    expect(on.bracketedPaste).toBe(true);
    expect(parseScreen('a\x1b[1;1H', 1, null).bracketedPaste).toBe(false);
  });

  test('no cursor placement leaves the content whole', () => {
    const s = parseScreen('a\r\nb', 5, null);
    expect(s.text).toBe('a\nb');
    expect(s.cursor).toEqual({ x: 0, y: 0, visible: true });
  });
  test('counts the history above the screen from the same read', () => {
    const s = parseScreen('h1\r\nh2\r\nrow1\r\nrow2\x1b[2;1H', 2, modes(true));
    expect(s.rows).toBe(2);
    expect(s.historyRows).toBe(2);
  });
});
