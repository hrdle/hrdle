import { describe, expect, test } from 'bun:test';
import { RexUpdater } from '../rex-update';
import { rexInstallKind } from '../rex-version';

async function settle(u: RexUpdater) {
  while (u.status().applying) await new Promise((r) => setTimeout(r, 5));
  return u.status();
}

describe('RexUpdater', () => {
  test('runs the installer, then restarts the server', async () => {
    const calls: string[][] = [];
    const u = new RexUpdater(async (argv) => {
      calls.push(argv);
      return { ok: true, out: '' };
    });
    expect(u.start(true)).toBe(true);
    expect(u.start(true)).toBe(false);
    expect(await settle(u)).toEqual({ applying: false, error: null });
    expect(calls[0][0]).toBe('sh');
    expect(calls[0][2]).toContain('install.sh');
    expect(calls[1]).toEqual(['systemctl', '--user', 'restart', 'rex.service']);
  });

  test('only restarts a rex that is already installed', async () => {
    const calls: string[][] = [];
    const u = new RexUpdater(async (argv) => {
      calls.push(argv);
      return { ok: true, out: '' };
    });
    u.start(false);
    await settle(u);
    expect(calls).toEqual([['systemctl', '--user', 'restart', 'rex.service']]);
  });

  test('stops at a failed installer and says why, leaving the server alone', async () => {
    const calls: string[][] = [];
    const u = new RexUpdater(async (argv) => {
      calls.push(argv);
      return { ok: false, out: 'line\nerror: no network' };
    });
    u.start(true);
    const s = await settle(u);
    expect(s.error).toContain('error: no network');
    expect(calls).toHaveLength(1);
  });
});

describe('rexInstallKind', () => {
  test('tells the installs apart by where rex is', () => {
    expect(rexInstallKind('/home/u/.local/bin/rex', '/home/u')).toBe('user');
    expect(rexInstallKind('/usr/bin/rex', '/home/u')).toBe('package');
    expect(rexInstallKind('/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex', '/home/u')).toBe('app');
    expect(rexInstallKind('/opt/rex/rex', '/home/u')).toBe('other');
  });
});
