import { describe, expect, test } from 'bun:test';
import { isAutoUpdatable } from '../update';

describe('isAutoUpdatable', () => {
  test('a newer release on the same line is taken by the timer', () => {
    expect(isAutoUpdatable('v0.3.287', '0.3.286')).toBe(true);
    expect(isAutoUpdatable('1.2.0', '1.0.9')).toBe(true);
  });

  test('a release that starts a new line waits for a manual update', () => {
    expect(isAutoUpdatable('v0.4.0', '0.3.286')).toBe(false);
    expect(isAutoUpdatable('1.0.0', '0.9.9')).toBe(false);
    expect(isAutoUpdatable('2.0.0', '1.9.0')).toBe(false);
  });

  test('nothing newer is nothing to take', () => {
    expect(isAutoUpdatable('0.3.286', '0.3.286')).toBe(false);
    expect(isAutoUpdatable('0.3.285', '0.3.286')).toBe(false);
  });
});
