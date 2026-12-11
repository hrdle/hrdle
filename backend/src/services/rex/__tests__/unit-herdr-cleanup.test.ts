import { describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SERVICE } from '../../../../../shared/identity';
import { removeHerdrFromUnit, stripHerdrFromUnit } from '../unit-herdr-cleanup';

const BEFORE_REX = `[Unit]
Description=Hrdle - Coding Agent Session Manager
After=network.target tailscaled.service herdr.service
# Without this, hrdle starts first, finds no herdr server and spawns one
# outside systemd, and herdr.service then fails with "already running"
# forever.
Wants=herdr.service

[Service]
Type=simple
ExecStart=/usr/bin/zsh -lc 'exec /home/u/bin/hrdle -p 5924'
KillMode=process
`;

describe('stripHerdrFromUnit', () => {
  test('takes herdr out of After and drops Wants with its comment', () => {
    const { content, changed } = stripHerdrFromUnit(BEFORE_REX);
    expect(changed).toBe(true);
    expect(content).toBe(`[Unit]
Description=Hrdle - Coding Agent Session Manager
After=network.target tailscaled.service

[Service]
Type=simple
ExecStart=/usr/bin/zsh -lc 'exec /home/u/bin/hrdle -p 5924'
KillMode=process
`);
  });

  test('leaves a unit without herdr as it is', () => {
    const unit = '[Unit]\nAfter=network.target tailscaled.service\n';
    expect(stripHerdrFromUnit(unit)).toEqual({ content: unit, changed: false });
  });

  test('does not touch a unit whose name only contains herdr', () => {
    const unit = '[Unit]\nAfter=network.target herdr-extra.service\n';
    expect(stripHerdrFromUnit(unit).changed).toBe(false);
  });
});

describe('removeHerdrFromUnit', () => {
  const setup = async () => {
    const home = await mkdtemp(join(tmpdir(), 'unit-herdr-'));
    const dir = join(home, '.config', 'systemd', 'user');
    await mkdir(dir, { recursive: true });
    const file = join(dir, SERVICE.unitFile);
    await writeFile(file, BEFORE_REX);
    return { home, file, dataDir: join(home, 'data') };
  };

  test('rewrites the unit, keeps a copy and reloads systemd', async () => {
    if (process.platform !== 'linux') return;
    const { home, file, dataDir } = await setup();
    let reloaded = 0;
    const done = await removeHerdrFromUnit({ home, dataDir, execPath: '/home/u/bin/hrdle', reload: () => reloaded++ });
    expect(done).toBe(file);
    expect(await readFile(file, 'utf8')).not.toContain('herdr');
    expect(await readFile(join(dataDir, 'unit-backup', SERVICE.unitFile), 'utf8')).toBe(BEFORE_REX);
    expect(reloaded).toBe(1);
  });

  test('does nothing when run from source', async () => {
    const { home, file, dataDir } = await setup();
    const done = await removeHerdrFromUnit({ home, dataDir, execPath: '/usr/bin/bun', reload: () => {} });
    expect(done).toBeNull();
    expect(await readFile(file, 'utf8')).toBe(BEFORE_REX);
  });
});
