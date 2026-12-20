import { describe, expect, test } from 'bun:test';
import { sameCover } from '../control-session';

describe('sameCover', () => {
  test('a cover of no rows is no cover', () => {
    expect(sameCover(undefined, { col: 80, rows: 0 })).toBe(true);
    expect(sameCover(undefined, undefined)).toBe(true);
  });

  test('a cover that moves, grows, appears or goes is a change', () => {
    expect(sameCover({ col: 80, rows: 17 }, { col: 80, rows: 17 })).toBe(true);
    expect(sameCover({ col: 80, rows: 17 }, { col: 81, rows: 17 })).toBe(false);
    expect(sameCover({ col: 80, rows: 17 }, { col: 80, rows: 18 })).toBe(false);
    expect(sameCover({ col: 80, rows: 17 }, undefined)).toBe(false);
    expect(sameCover(undefined, { col: 80, rows: 17 })).toBe(false);
  });
});
