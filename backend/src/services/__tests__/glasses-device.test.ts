import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import { GlassesDeviceService, parseStore } from '../glasses-device';

let dir: string;
let clock: number;
const savedDataDir = process.env[IDENTITY.dataDirEnv];

function service(): GlassesDeviceService {
  return new GlassesDeviceService(() => join(dir, 'glasses-device.json'), () => clock);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'glasses-device-'));
  // `save` calls ensureDataDir, which must not create the real one.
  process.env[IDENTITY.dataDirEnv] = dir;
  clock = Date.UTC(2026, 11, 12, 3, 0, 0);
});

afterEach(async () => {
  if (savedDataDir === undefined) delete process.env[IDENTITY.dataDirEnv];
  else process.env[IDENTITY.dataDirEnv] = savedDataDir;
  await rm(dir, { recursive: true, force: true });
});

describe('GlassesDeviceService', () => {
  it('reports nothing until the app has connected from a device', async () => {
    expect(await service().getStatus()).toBeNull();
  });

  it('reports unknown, not 0%, once the app is seen without a reading', async () => {
    const s = service();
    await s.noteAppSeen();
    const status = await s.getStatus();
    expect(status).not.toBeNull();
    expect(status?.level).toBeUndefined();
    expect(status?.lastKnown).toBeUndefined();
  });

  it('serves a linked reading while its socket is open', async () => {
    const s = service();
    const ws = {};
    await s.report(ws, { linked: true, batteryLevel: 63, charging: true });
    expect(await s.getStatus()).toMatchObject({ level: 63, charging: true });
  });

  it('drops the level when the socket closes, keeping it as last known', async () => {
    const s = service();
    const ws = {};
    await s.report(ws, { linked: true, batteryLevel: 63 });
    s.forget(ws);
    const status = await s.getStatus();
    expect(status?.level).toBeUndefined();
    expect(status?.lastKnown?.level).toBe(63);
  });

  it('treats unlinked glasses as unknown even with a level beside it', async () => {
    const s = service();
    const ws = {};
    await s.report(ws, { linked: true, batteryLevel: 80 });
    await s.report(ws, { linked: false, batteryLevel: 80 });
    expect((await s.getStatus())?.level).toBeUndefined();
  });

  it('prefers the newest reading across sockets', async () => {
    const s = service();
    await s.report({}, { linked: true, batteryLevel: 50 });
    clock += 1000;
    await s.report({}, { linked: true, batteryLevel: 49 });
    expect((await s.getStatus())?.level).toBe(49);
  });

  it('keeps the card and last reading across a restart', async () => {
    await service().report({}, { linked: true, batteryLevel: 71 });
    const persisted = parseStore(JSON.parse(await readFile(join(dir, 'glasses-device.json'), 'utf8')));
    expect(persisted?.lastKnown?.level).toBe(71);
    const status = await service().getStatus();
    expect(status?.level).toBeUndefined();
    expect(status?.lastKnown?.level).toBe(71);
  });
});

describe('parseStore', () => {
  it('rejects a file without lastSeenAt', () => {
    expect(parseStore({ lastKnown: { level: 3, at: 1 } })).toBeNull();
  });
});
