import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { IDENTITY } from '../../../../shared/identity';

process.env[IDENTITY.dataDirEnv] = mkdtempSync(join(tmpdir(), 'location-route-'));

const { location, locationRequestDeps } = await import('../location');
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

const read = async (query = '') => (await app.request(`/api/location${query}`)).json();

/** How many times the phone was asked; `reply` is what it sends back, if anything. */
let asked = 0;
let reply: (() => void) | null = null;
const origAsk = locationRequestDeps.ask;
const origWait = locationRequestDeps.waitMs;

beforeEach(() => {
  asked = 0;
  reply = null;
  locationRequestDeps.waitMs = 50;
  locationRequestDeps.ask = () => {
    asked++;
    if (reply) setTimeout(reply, 5);
    return 1;
  };
});

afterEach(async () => {
  locationRequestDeps.ask = origAsk;
  locationRequestDeps.waitMs = origWait;
  await updateGlassesSettings({ shareLocation: null });
  resetGlassesSettingsCache();
  phoneLocation.clear();
});

describe('/api/location', () => {
  test('is refused while sharing is off, keeps nothing, and asks nobody', async () => {
    const res = await put({ latitude: 35.68, longitude: 139.76 });
    expect(res.status).toBe(409);
    expect(await read()).toEqual({ sharing: false, request: 'not-asked', location: null });
    expect(asked).toBe(0);
  });

  test('asks the phone and answers with the fix it sends back', async () => {
    await putSettings({ shareLocation: true });
    const capturedAt = Date.now() - 2_000;
    reply = () => void put({ latitude: 35.681236, longitude: 139.767125, accuracy: 12, capturedAt });
    const answer = await read();
    expect(asked).toBe(1);
    expect(answer.request).toBe('answered');
    expect(answer.location).toMatchObject({
      latitude: 35.681236,
      longitude: 139.767125,
      accuracy: 12,
      capturedAt,
      stale: false,
    });
  });

  test('the reply carries nothing back but whether it was taken', async () => {
    await putSettings({ shareLocation: true });
    const body = await (await put({ latitude: 35.5, longitude: 139.5 })).json();
    expect(body.ok).toBe(true);
    expect(body.latitude).toBeUndefined();
  });

  test('with no app to ask, answers at once with the last fix', async () => {
    await putSettings({ shareLocation: true });
    await put({ latitude: 1, longitude: 2 });
    locationRequestDeps.ask = () => 0;
    locationRequestDeps.waitMs = 60_000;
    const answer = await read();
    expect(answer.request).toBe('no-app');
    expect(answer.location).toMatchObject({ latitude: 1, longitude: 2 });
  });

  test('a phone that does not answer runs the wait out', async () => {
    await putSettings({ shareLocation: true });
    const answer = await read();
    expect(answer).toEqual({ sharing: true, request: 'timeout', location: null });
  });

  test('two reads at once ask the phone once', async () => {
    await putSettings({ shareLocation: true });
    reply = () => void put({ latitude: 3, longitude: 4 });
    const [a, b] = await Promise.all([read(), read()]);
    expect(asked).toBe(1);
    expect(a.request).toBe('answered');
    expect(b.request).toBe('answered');
  });

  test('?cached reads without asking', async () => {
    await putSettings({ shareLocation: true });
    const answer = await read('?cached');
    expect(answer.request).toBe('not-asked');
    expect(asked).toBe(0);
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
    expect(await read()).toEqual({ sharing: false, request: 'not-asked', location: null });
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
