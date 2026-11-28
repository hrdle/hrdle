import { describe, expect, test } from 'bun:test';
import { SERVICE } from '../../../../shared/identity';
import { parseArgs } from '../../cli';
import { type RestartDeps, restartService } from '../restart';

function fakeDeps(options: {
  platform: NodeJS.Platform;
  pids?: string[];
  registered?: boolean;
  failing?: string;
}): { deps: RestartDeps; calls: string[][] } {
  const calls: string[][] = [];
  const pids = [...(options.pids ?? ['42', '42'])];
  const deps: RestartDeps = {
    platform: options.platform,
    home: '/home/u',
    uid: 501,
    exists: () => options.registered ?? true,
    run: (cmd) => {
      calls.push(cmd);
      if (options.failing && cmd.includes(options.failing)) {
        return { exitCode: 1, stdout: '', stderr: 'failed' };
      }
      let stdout = '';
      if (cmd[1] === 'list') stdout = `"PID" = ${pids.shift()};`;
      if (cmd.includes('show')) stdout = `${pids.shift()}\n`;
      return { exitCode: 0, stdout, stderr: '' };
    },
    sleep: async () => {},
  };
  return { deps, calls };
}

describe('restartService', () => {
  test('kickstarts the launchd job on macOS', async () => {
    const { deps, calls } = fakeDeps({ platform: 'darwin' });
    expect(await restartService(deps)).toBe(true);
    expect(calls[0]).toEqual(['launchctl', 'kickstart', '-k', `gui/501/${SERVICE.launchdServerLabel}`]);
  });

  test('restarts the systemd unit on Linux', async () => {
    const { deps, calls } = fakeDeps({ platform: 'linux' });
    expect(await restartService(deps)).toBe(true);
    expect(calls[0]).toEqual(['systemctl', '--user', 'restart', SERVICE.systemctl]);
  });

  test('loads the launchd job when kickstart does not know it', async () => {
    const { deps, calls } = fakeDeps({ platform: 'darwin', failing: 'kickstart' });
    expect(await restartService(deps)).toBe(true);
    expect(calls[1]?.[1]).toBe('bootstrap');
  });

  test('does nothing when the service is not registered', async () => {
    const { deps, calls } = fakeDeps({ platform: 'linux', registered: false });
    expect(await restartService(deps)).toBe(false);
    expect(calls).toEqual([]);
  });

  test('fails when the service keeps being started again', async () => {
    const { deps } = fakeDeps({ platform: 'darwin', pids: ['42', '43'] });
    expect(await restartService(deps)).toBe(false);
  });

  test('fails when systemd has no main process', async () => {
    const { deps } = fakeDeps({ platform: 'linux', pids: ['0', '0'] });
    expect(await restartService(deps)).toBe(false);
  });
});

describe('parseArgs', () => {
  test('reads restart as a command', () => {
    expect(parseArgs(['restart']).command).toBe('restart');
  });
});
