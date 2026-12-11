import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { crossesIntoRex, isAutoUpdatable, pickReleases, rexGapLines } from '../update';
import { rexNextSteps, rexNextStepsLines } from '../rex-next-steps';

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

describe('pickReleases', () => {
  const tags = (...names: string[]) => names.map((tag_name) => ({ tag_name }));

  test('a patch to the old line after a new one still reaches the old line', () => {
    const releases = tags('v0.3.289', 'v0.4.1', 'v0.4.0', 'v0.3.288', 'v0.3.287');
    const { newest, inLine } = pickReleases(releases, '0.3.287');
    expect(newest?.tag_name).toBe('v0.4.1');
    expect(inLine?.tag_name).toBe('v0.3.289');
  });

  test('picked by version, not by the order GitHub lists them', () => {
    const { newest, inLine } = pickReleases(tags('v0.3.10', 'v0.3.9', 'v0.3.100'), '0.3.9');
    expect(newest?.tag_name).toBe('v0.3.100');
    expect(inLine?.tag_name).toBe('v0.3.100');
  });

  test('a line with nothing published has no in-line release', () => {
    const { newest, inLine } = pickReleases(tags('v0.4.0'), '0.3.287');
    expect(newest?.tag_name).toBe('v0.4.0');
    expect(inLine).toBeNull();
  });

  test('no releases is nothing either way', () => {
    expect(pickReleases([], '0.3.287')).toEqual({ newest: null, inLine: null });
  });
});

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

describe('rexNextStepsLines', () => {
  test('names the stop command for each platform, then migrate and cleanup', () => {
    const linux = rexNextStepsLines('linux', 1000, '/home/u');
    expect(linux[1]).toBe('  1. systemctl --user disable --now herdr.service');
    expect(linux[2]).toMatch(/migrate-rex --apply$/);
    expect(linux[3]).toMatch(/cleanup-herdr --apply$/);
    expect(rexNextStepsLines('darwin', 501, '/Users/u')[1]).toBe(
      '  1. launchctl bootout gui/501 /Users/u/Library/LaunchAgents/com.herdr.server.plist; launchctl disable gui/501/com.herdr.server',
    );
  });

  test('says nothing where herdr saved no workspaces', () => {
    expect(rexNextSteps(mkdtempSync(join(tmpdir(), 'no-herdr-')))).toEqual([]);
  });
});
