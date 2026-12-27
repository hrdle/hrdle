import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { IDENTITY } from '../../../../shared/identity';

const dir = mkdtempSync(join(tmpdir(), 'lan-route-'));

const { lan } = await import('../lan');
const { lanRelay } = await import('../../services/lan');
const { lanTokenValid } = await import('../../services/lan-token');

const app = new Hono();
app.route('/api/lan', lan);
const call = (method: string, path: string, body?: unknown) => {
  process.env[IDENTITY.dataDirEnv] = dir;
  return app.request(`/api/lan${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
};

describe('/api/lan', () => {
  test('pairing gives a token that is stored only as a hash, and ends with the next', async () => {
    const { token } = (await (await call('POST', '/pair')).json()) as { token: string };
    const file = join(dir, 'lan-relay.json');
    expect(readFileSync(file, 'utf-8')).not.toContain(token);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await lanTokenValid(`Bearer ${token}`)).toBe(true);
    expect(await lanTokenValid(token)).toBe(false);
    const second = (await (await call('POST', '/pair')).json()) as { token: string };
    expect(await lanTokenValid(`Bearer ${token}`)).toBe(false);
    expect(await lanTokenValid(`Bearer ${second.token}`)).toBe(true);
    await call('DELETE', '/pair');
    expect(await lanTokenValid(`Bearer ${second.token}`)).toBe(false);
    expect(await lanTokenValid(null)).toBe(false);
  });

  test('refuses a public address before asking anyone', async () => {
    const res = await call('POST', '/http', { method: 'GET', url: 'http://example.com/' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid' });
    expect((await call('POST', '/forwards', { host: '100.91.210.90', port: 5924 })).status).toBe(400);
  });

  test('reads the activity, and the accelerometer only within its limits', async () => {
    for (const bad of ['500', '31000', 'x']) expect((await call('GET', `/activity?accelMs=${bad}`)).status).toBe(400);
    expect((await call('GET', '/activity')).status).toBe(503);
    const connection = {
      send: (data: string | Uint8Array) => {
        const m = JSON.parse(String(data));
        if (m.type !== 'request') return;
        const reply =
          m.params.accelMs === 2000
            ? { value: { changes: [], guess: { activity: 'hovering', confidence: 60 } } }
            : { error: { code: 'activity-off', message: 'off' } };
        queueMicrotask(() => lanRelay.receive(connection, JSON.stringify({ type: 'result', id: m.id, ...reply })));
      },
      close: () => {},
    };
    lanRelay.attach(connection);
    lanRelay.receive(connection, JSON.stringify({ type: 'hello', protocol: 1, appVersion: 't', forwards: [] }));
    try {
      const read = await call('GET', '/activity?accelMs=2000');
      expect(await read.json()).toEqual({ changes: [], guess: { activity: 'unknown', confidence: 60 } });
      const off = await call('GET', '/activity');
      expect(off.status).toBe(403);
      expect(await off.json()).toMatchObject({ code: 'activity-off' });
    } finally {
      lanRelay.detach(connection);
    }
  });

  test('says the phone is not connected', async () => {
    const res = await call('POST', '/http', { method: 'GET', url: 'http://192.168.1.10/' });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'not-connected' });
  });
});
