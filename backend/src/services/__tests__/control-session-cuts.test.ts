import { describe, expect, test } from 'bun:test';
import { sameCuts } from '../control-session';

describe('sameCuts', () => {
  test('a zero cut is no cut', () => {
    expect(sameCuts(undefined, {})).toBe(true);
    expect(sameCuts({ '%1': 0 }, undefined)).toBe(true);
  });

  test('a cut that changes, appears or goes is a change', () => {
    expect(sameCuts({ '%1': 4 }, { '%1': 4 })).toBe(true);
    expect(sameCuts({ '%1': 4 }, { '%1': 5 })).toBe(false);
    expect(sameCuts({ '%1': 4 }, { '%2': 4 })).toBe(false);
    expect(sameCuts({ '%1': 4 }, undefined)).toBe(false);
    expect(sameCuts(undefined, { '%1': 4, '%2': 0 })).toBe(false);
  });
});
