import { describe, expect, test } from 'bun:test';
import { buildLaunchdPlist, installedPort, SYSTEMD_SERVICE } from '../setup';

describe('installedPort', () => {
  test('reads the port back from a systemd unit setup wrote', () => {
    const unit = SYSTEMD_SERVICE.replace(/__SHELL__/g, '/bin/zsh').replace(/__EXEC_PATH__/g, '/h/bin/hrdle').replace(/__PORT__/g, '6000');
    expect(installedPort(unit)).toBe(6000);
  });

  test('reads the port back from a launchd plist setup wrote', () => {
    expect(installedPort(buildLaunchdPlist('/h/bin/hrdle', 6001))).toBe(6001);
  });

  test('nothing readable is no port', () => {
    expect(installedPort('[Service]\nExecStart=/bin/true\n')).toBeUndefined();
  });
});
