import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { IDENTITY } from '../../../../shared/identity';

process.env[IDENTITY.dataDirEnv] = mkdtempSync(join(tmpdir(), 'location-route-'));

const { location } = await import('../location');
const { glasses } = await import('../glasses');
const { phoneLocation } = await import('../../services/phone-location');
const { resetGlassesSettingsCache, updateGlassesSettings } = await import('../../services/glasses-settings');

const app = new Hono();
app.route('/api/location', location);
app.route('/api/glasses', glasses);

const put = (body: unknown) =>
  app.request('/api/location', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const putSettings = (body: unknown) =>
  app.request('/api/glasses/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

afterEach(async () => {
  await updateGlassesSettings({ shareLocation: null });
  resetGlassesSettingsCache();
  phoneLocation.clear();
});

describe('/api/location', () => {
  test('is refused while sharing is off, and keeps nothing', async () => {
    const res = await put({ latitude: 35.68, longitude: 139.76 });
    expect(res.status).toBe(409);
    const read = await (await app.request('/api/location')).json();
    expect(read).toEqual({ sharing: false, location: null });
  });

  test('keeps the latest fix once sharing is on', async () => {
    expect((await putSettings({ shareLocation: true })).status).toBe(200);
    const capturedAt = Date.now() - 5_000;
    const res = await put({ latitude: 35.681236, longitude: 139.767125, accuracy: 12, capturedAt });
    expect(res.status).toBe(200);
    // The answer carries nothing back but whether it was taken.
    const body = await res.json();
    expect(body.latitude).toBeUndefined();

    const read = await (await app.request('/api/location')).json();
    expect(read.sharing).toBe(true);
    expect(read.location).toMatchObject({
      latitude: 35.681236,
      longitude: 139.767125,
      accuracy: 12,
      capturedAt,
      stale: false,
    });
    expect(read.location.ageSeconds).toBeGreaterThanOrEqual(4);
  });

  test('rejects what is not a position', async () => {
    await putSettings({ shareLocation: true });
    expect((await put({ latitude: 91, longitude: 0 })).status).toBe(400);
    expect((await put({ latitude: 0, longitude: -181 })).status).toBe(400);
    expect((await put({ latitude: '35', longitude: 139 })).status).toBe(400);
    expect((await put(null)).status).toBe(400);
  });

  test('switching sharing off forgets the last fix', async () => {
    await putSettings({ shareLocation: true });
    await put({ latitude: 35, longitude: 139 });
    const settings = await (await putSettings({ shareLocation: false })).json();
    expect(settings.shareLocation).toBe(false);
    expect(settings.lastLocation).toBeNull();
    const read = await (await app.request('/api/location')).json();
    expect(read).toEqual({ sharing: false, location: null });
  });

  test('the settings view says when a fix arrived, never where', async () => {
    await putSettings({ shareLocation: true });
    await put({ latitude: 35.5, longitude: 139.5, accuracy: 30 });
    const settings = await (await app.request('/api/glasses/settings')).json();
    expect(settings.shareLocation).toBe(true);
    expect(Object.keys(settings.lastLocation).sort()).toEqual(['accuracy', 'receivedAt']);
    expect(JSON.stringify(settings)).not.toContain('35.5');
  });
});
