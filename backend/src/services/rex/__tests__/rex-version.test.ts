import { describe, expect, test } from 'bun:test';
import { isNewerRex, rexChannel } from '../rex-version';

describe('rexChannel', () => {
  test('reads the channel from the version', () => {
    expect(rexChannel('1.0.1')).toBe('stable');
    expect(rexChannel('1.2.0~preview.3')).toBe('preview');
    expect(rexChannel('1.2.0-alpha.214')).toBe('snapshot');
  });
});

describe('isNewerRex', () => {
  test('compares releases by their numbers', () => {
    expect(isNewerRex('1.0.2', '1.0.1')).toBe(true);
    expect(isNewerRex('1.0.1', '1.0.1')).toBe(false);
    expect(isNewerRex('1.0.10', '1.0.9')).toBe(true);
  });
  test('puts a prerelease below its release and orders prereleases by number', () => {
    expect(isNewerRex('1.2.0', '1.2.0~preview.3')).toBe(true);
    expect(isNewerRex('1.2.0~preview.3', '1.2.0')).toBe(false);
    expect(isNewerRex('1.2.0-preview.10', '1.2.0~preview.9')).toBe(true);
  });
});
