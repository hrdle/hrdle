import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { parseBsdDf, parseDarwinSwapUsage, parseGnuDf } from '../../src/services/system-metrics';

describe('parseDarwinSwapUsage', () => {
  test('reads total and used in MB', () => {
    expect(parseDarwinSwapUsage('total = 5120.00M  used = 3457.44M  free = 1662.56M  (encrypted)\n')).toEqual({
      usedMB: 3457,
      totalMB: 5120,
    });
  });

  test('converts G and K units', () => {
    expect(parseDarwinSwapUsage('total = 2.00G  used = 512.00K  free = 1.99G  (encrypted)')).toEqual({
      usedMB: 1,
      totalMB: 2048,
    });
  });

  test('no swap configured reads as zero', () => {
    expect(parseDarwinSwapUsage('total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)')).toEqual({
      usedMB: 0,
      totalMB: 0,
    });
  });

  test('unrecognised output is null', () => {
    expect(parseDarwinSwapUsage('')).toBeNull();
  });
});

describe('parseBsdDf', () => {
  test('reads 1024-blocks into bytes', () => {
    const out = [
      'Filesystem     1024-blocks       Used Available Capacity iused      ifree %iused  Mounted on',
      '/dev/disk3s5    1948455240 1124505152 782730036    59% 7270675 7827300360    0%   /System/Volumes/Data',
    ].join('\n');
    expect(parseBsdDf(out)).toEqual({
      total: 1948455240 * 1024,
      used: 1124505152 * 1024,
      available: 782730036 * 1024,
      mountpoint: '/System/Volumes/Data',
    });
  });

  test('header only is null', () => {
    expect(parseBsdDf('Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on')).toBeNull();
  });
});

describe('parseGnuDf', () => {
  test('reads bytes as given', () => {
    const out = ['     1B-blocks         Used        Avail Mounted on', ' 521289809920 328700000000 192589809920 /'].join('\n');
    expect(parseGnuDf(out)).toEqual({ total: 521289809920, used: 328700000000, available: 192589809920, mountpoint: '/' });
  });
});

describe('swap on macOS under the service PATH', () => {
  // launchd starts the server with this PATH, which leaves out /usr/sbin where
  // sysctl lives. A command is looked up on the PATH the process started with,
  // so the reading has to happen in a process started that way.
  test.skipIf(process.platform !== 'darwin')('is read without /usr/sbin on PATH', () => {
    const expected = parseDarwinSwapUsage(
      Bun.spawnSync(['/usr/sbin/sysctl', '-n', 'vm.swapusage'], { stdout: 'pipe' }).stdout.toString(),
    );
    const module = path.resolve(import.meta.dir, '../../src/services/system-metrics.ts');
    const script = `const { SystemMetricsService } = await import(${JSON.stringify(module)}); console.log(new SystemMetricsService().getMetrics().current.swapTotalMB);`;
    const result = Bun.spawnSync([process.execPath, '-e', script], {
      env: { PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin', HOME: process.env.HOME ?? '' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(Number(result.stdout.toString().trim())).toBe(expected?.totalMB ?? -1);
  });
});
