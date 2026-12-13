import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import { GlassesDeviceService, parseStore, pruneHistory } from '../glasses-device';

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
    await s.forget(ws);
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

  it('says whether the app is connected, apart from whether glasses are linked', async () => {
    const s = service();
    const ws = {};
    await s.noteAppSeen(ws);
    expect((await s.getStatus())?.appConnected).toBe(true);
    await s.report(ws, { linked: false });
    expect(await s.getStatus()).toMatchObject({ appConnected: true });
    await s.forget(ws);
    expect((await s.getStatus())?.appConnected).toBe(false);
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

describe('GlassesDeviceService history', () => {
  it('records one sample per change, not per report', async () => {
    const s = service();
    const ws = {};
    await s.report(ws, { linked: true, batteryLevel: 80 });
    clock += 60_000;
    await s.report(ws, { linked: true, batteryLevel: 80 });
    clock += 60_000;
    await s.report(ws, { linked: true, batteryLevel: 79 });
    clock += 60_000;
    await s.report(ws, { linked: true, batteryLevel: 79, charging: true });
    const history = (await s.getStatus())?.history;
    expect(history?.map((h) => [h.level, h.charging ?? false])).toEqual([
      [80, false],
      [79, false],
      [79, true],
    ]);
  });

  it('breaks the line when the app goes and resumes it when it returns', async () => {
    const s = service();
    const ws = {};
    await s.report(ws, { linked: true, batteryLevel: 70 });
    clock += 60_000;
    await s.forget(ws);
    clock += 60_000;
    await s.report({}, { linked: true, batteryLevel: 70 });
    const history = (await s.getStatus())?.history;
    expect(history?.map((h) => h.level)).toEqual([70, null, 70]);
  });

  it('breaks the line when the glasses unlink, but not while another socket reports', async () => {
    const s = service();
    const a = {};
    const b = {};
    await s.report(a, { linked: true, batteryLevel: 60 });
    await s.report(b, { linked: true, batteryLevel: 60 });
    await s.forget(a);
    expect((await s.getStatus())?.history?.map((h) => h.level)).toEqual([60]);
    await s.report(b, { linked: false });
    expect((await s.getStatus())?.history?.map((h) => h.level)).toEqual([60, null]);
  });

  it('ends a run left open by a restart at its own last reading', async () => {
    await service().report({}, { linked: true, batteryLevel: 55 });
    const at = clock;
    clock += 5 * 60 * 60 * 1000;
    const history = (await service().getStatus())?.history;
    expect(history).toEqual([
      { at, level: 55 },
      { at, level: null },
    ]);
  });
});

describe('pruneHistory', () => {
  it('keeps a week, and never starts on a break', () => {
    const day = 24 * 60 * 60 * 1000;
    const now = 10 * day;
    const kept = pruneHistory(
      [
        { at: now - 8 * day, level: 90 },
        { at: now - 6 * day, level: null },
        { at: now - 5 * day, level: 80 },
      ],
      now,
    );
    expect(kept).toEqual([{ at: now - 5 * day, level: 80 }]);
  });

  it('caps the count, keeping the newest', () => {
    const now = 2_000_000;
    const many = Array.from({ length: 1500 }, (_, i) => ({ at: now - 1500 + i, level: i % 100 }));
    const kept = pruneHistory(many, now);
    expect(kept.length).toBe(1000);
    expect(kept.at(-1)).toEqual(many.at(-1));
  });
});

describe('parseStore', () => {
  it('drops malformed history entries', () => {
    const store = parseStore({
      lastSeenAt: 1,
      history: [{ at: 1, level: 5 }, { at: 2, level: null }, { at: 'x', level: 3 }, { at: 3, level: 'y' }],
    });
    expect(store?.history).toEqual([
      { at: 1, level: 5 },
      { at: 2, level: null },
    ]);
  });

  it('rejects a file without lastSeenAt', () => {
    expect(parseStore({ lastKnown: { level: 3, at: 1 } })).toBeNull();
  });
});
