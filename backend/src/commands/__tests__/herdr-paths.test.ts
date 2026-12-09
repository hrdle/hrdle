import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { herdrStopCommand } from '../herdr-paths';

const homes: string[] = [];
const home = () => {
  const h = mkdtempSync(join(tmpdir(), 'home-'));
  homes.push(h);
  return h;
};
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

describe('herdrStopCommand', () => {
  test('stops and disables a systemd herdr, which would restart a bare stop', () => {
    const h = home();
    mkdirSync(join(h, '.config', 'systemd', 'user'), { recursive: true });
    writeFileSync(join(h, '.config', 'systemd', 'user', 'herdr.service'), '');
    expect(herdrStopCommand(h, 'linux')).toBe('systemctl --user disable --now herdr.service');
  });

  test('boots out and disables a launchd herdr', () => {
    const h = home();
    mkdirSync(join(h, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(join(h, 'Library', 'LaunchAgents', 'com.herdr.server.plist'), '');
    const cmd = herdrStopCommand(h, 'darwin');
    expect(cmd).toContain('launchctl bootout');
    expect(cmd).toContain('launchctl disable');
  });

  test('a herdr nobody supervises is stopped by herdr itself', () => {
    expect(herdrStopCommand(home(), 'linux')).toBe('herdr server stop');
  });
});
