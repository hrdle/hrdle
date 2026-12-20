import { describe, expect, test } from 'bun:test';
import { sameCover } from '../control-session';

describe('sameCover', () => {
  test('a cover of no rows is no cover', () => {
    expect(sameCover(undefined, { edge: 'bottom', rows: 0, col0: 80, col1: 160 })).toBe(true);
    expect(sameCover(undefined, undefined)).toBe(true);
  });

  test('a cover that moves, grows, changes edge, appears or goes is a change', () => {
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'top', rows: 17, col0: 80, col1: 160 })).toBe(false);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'bottom', rows: 17, col0: 80, col1: 160 })).toBe(true);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'bottom', rows: 17, col0: 81, col1: 160 })).toBe(false);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, { edge: 'bottom', rows: 18, col0: 80, col1: 160 })).toBe(false);
    expect(sameCover({ edge: 'bottom', rows: 17, col0: 80, col1: 160 }, undefined)).toBe(false);
    expect(sameCover(undefined, { edge: 'bottom', rows: 17, col0: 80, col1: 160 })).toBe(false);
  });
});
