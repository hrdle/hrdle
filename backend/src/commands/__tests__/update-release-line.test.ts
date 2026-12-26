import { describe, expect, test } from 'bun:test';
import { crossesIntoRex, rexGapLines } from '../update';

describe('crossesIntoRex', () => {
  test('only the move from before 0.4.0 to 0.4.0 or later', () => {
    expect(crossesIntoRex('v0.4.0', '0.3.289')).toBe(true);
    expect(crossesIntoRex('v0.5.1', '0.3.289')).toBe(true);
    expect(crossesIntoRex('v0.3.290', '0.3.289')).toBe(false);
    expect(crossesIntoRex('v0.4.1', '0.4.0')).toBe(false);
  });
});

describe('rexGapLines', () => {
  test('names the command that fixes what is missing', () => {
    expect(rexGapLines({ installed: false, serverReady: false, command: 'install-rex' }, 'v0.4.0').at(-1)).toBe('  install-rex');
    expect(rexGapLines({ installed: true, serverReady: false, command: 'rex server install' }, 'v0.4.0')[0]).toContain('not set up to start');
    expect(rexGapLines({ installed: false, url: 'https://example.test/rex' }, 'v0.4.0').at(-1)).toContain('https://example.test/rex');
    expect(rexGapLines({ installed: true, serverReady: false }, 'v0.4.0').at(-1)).toContain('Open the Rex app');
  });
});
