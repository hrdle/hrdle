import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installedIntegrations, planHerdrCleanup } from '../cleanup-herdr';

const STATUS = [
  'pi: current (v9) (/h/.pi/agent/extensions/herdr-agent-state.ts)',
  'omp: not installed (/h/.omp/x.ts)',
  'claude: outdated (v10 < v11) (/h/.claude/hooks/herdr-agent-state.sh)',
].join('\n');

describe('installedIntegrations', () => {
  test('takes current and outdated ones, not the missing ones', () => {
    expect(installedIntegrations(STATUS)).toEqual(['pi', 'claude']);
  });
});

describe('planHerdrCleanup', () => {
  test('lists every step without running any', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cleanup-herdr-'));
    mkdirSync(path.join(home, '.config', 'systemd', 'user'), { recursive: true });
    writeFileSync(path.join(home, '.config', 'systemd', 'user', 'herdr.service'), '');
    const calls: string[][] = [];
    const steps = await planHerdrCleanup({
      home,
      platform: 'linux',
      herdr: '/bin/herdr',
      hermesProfiles: ['default'],
      exec: (argv) => {
        calls.push(argv);
        if (argv[0] === 'systemctl') return { ok: true, out: argv[2] === 'is-active' ? 'active' : 'enabled' };
        return { ok: true, out: STATUS };
      },
    });
    expect(calls.filter((c) => c[0] !== 'systemctl')).toEqual([['/bin/herdr', 'integration', 'status']]);
    expect(steps.map((s) => s.label.split(' (')[0])).toEqual([
      'herdr integration uninstall pi',
      'herdr integration uninstall claude',
      'stop the herdr server and keep it from starting at boot',
      "take HERDR_* out of Hermes's terminal.client_env_passthrough",
    ]);
    await steps[2].run();
    expect(calls.at(-1)).toEqual(['systemctl', '--user', 'disable', '--now', 'herdr.service']);
  });

  // The unit is kept on purpose, so a server already stopped and disabled
  // must not stay listed forever.
  test('leaves out a herdr service that is stopped and disabled', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cleanup-herdr-'));
    mkdirSync(path.join(home, '.config', 'systemd', 'user'), { recursive: true });
    writeFileSync(path.join(home, '.config', 'systemd', 'user', 'herdr.service'), '');
    const steps = await planHerdrCleanup({
      home,
      platform: 'linux',
      herdr: null,
      hermesProfiles: [],
      exec: (argv) => ({ ok: false, out: argv[2] === 'is-active' ? 'inactive' : 'disabled' }),
    });
    expect(steps).toEqual([]);
  });

  test('lists a macOS herdr service until it is unloaded and disabled', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cleanup-herdr-'));
    mkdirSync(path.join(home, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(path.join(home, 'Library', 'LaunchAgents', 'com.herdr.server.plist'), '');
    const plan = (loaded: boolean, disabled: string) =>
      planHerdrCleanup({
        home,
        platform: 'darwin',
        herdr: null,
        hermesProfiles: [],
        exec: (argv) =>
          argv[1] === 'print'
            ? { ok: loaded, out: '' }
            : { ok: true, out: `disabled services = {\n\t\t"com.herdr.server" => ${disabled}\n\t}` },
      });
    expect((await plan(true, 'enabled')).length).toBe(1);
    expect((await plan(false, 'enabled')).length).toBe(1);
    expect(await plan(false, 'disabled')).toEqual([]);
  });

  test('is empty on a machine herdr never set up', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cleanup-herdr-'));
    expect(await planHerdrCleanup({ home, platform: 'linux', herdr: null, hermesProfiles: [] })).toEqual([]);
  });
});
