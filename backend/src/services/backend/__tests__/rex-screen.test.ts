import { describe, expect, test } from 'bun:test';
import { parseScreen } from '../rex-transport';

const modes = (visible: boolean, screen = 'primary') => ({
  screen,
  modes: [{ number: 25, set: visible }, { number: 25, set: false, ansi: true }],
});

describe('parseScreen', () => {
  test('the trailing cursor placement is the cursor, not part of the last row', () => {
    const s = parseScreen('old\r\n➜ ~ echo hello\r\n\r\n\x1b[1;16H', 2, modes(true));
    expect(s.cursor).toEqual({ x: 15, y: 0, visible: true });
    expect(s.text).toBe('➜ ~ echo hello\n');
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

  test('no cursor placement leaves the content whole', () => {
    const s = parseScreen('a\r\nb\r\n', 5, null);
    expect(s.text).toBe('a\nb');
    expect(s.cursor).toEqual({ x: 0, y: 0, visible: true });
  });
});
