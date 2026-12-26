import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { IDENTITY, PASSWORD_ENV } from '../../../../shared/identity';
import { apiAuthMiddleware, ROUTES_WITHOUT_PASSWORD } from '../api-auth';
import { initJwtSecret } from '../auth';
import { issueMediaTicket } from '../../services/media-ticket';
import type { Probe } from './probe-api-routes';

/**
 * Written out rather than read from the list under test, where dropping the
 * login or adding a route that hands out a token would change both sides.
 */
const OPEN = [
  'GET /api/auth/required',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'GET /api/images/:filename',
  'GET /api/images/peer/:peerId/:filename',
  'POST /api/notify',
  'POST /api/glasses/relay',
  'POST /api/glasses/relay/:id/dismiss',
  'POST /api/push/renew',
  'GET /api/viewer-frame/:token/:name',
  'GET /api/viewer-frame/:token/:name/',
  'GET /api/viewer-frame/:token/:name/v/*',
  'POST /api/even-agent',
  'POST /api/even-agent/v1',
  'POST /api/even-agent/chat/completions',
  'POST /api/even-agent/v1/chat/completions',
  'GET /api/even-agent',
  'GET /api/even-agent/v1',
  'GET /api/even-agent/models',
  'GET /api/even-agent/v1/models',
];
/** Exempt from the password, and refusing a request with no token all the same. */
const CHECKED_BY_THE_ROUTE = [
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'POST /api/even-agent',
  'POST /api/even-agent/v1',
  'POST /api/even-agent/chat/completions',
  'POST /api/even-agent/v1/chat/completions',
];
/** The same, answered as not found. */
const NOT_FOUND_WITHOUT_A_SIGNED_PATH = ['GET /api/viewer-frame/:token/:name/', 'GET /api/viewer-frame/:token/:name/v/*'];

describe('the routes index.ts registers under /api, on a server with a password', () => {
  let dir: string;
  let probe: Probe;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'api-auth-'));
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, 'probe-api-routes.ts'), ...CHECKED_BY_THE_ROUTE, ...NOT_FOUND_WITHOUT_A_SIGNED_PATH],
      {
        env: {
          ...process.env,
          [IDENTITY.dataDirEnv]: dir,
          [PASSWORD_ENV]: 'a password',
          JWT_SECRET: 'secret',
          REX_SOCKET: join(dir, 'no-rex.sock'),
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    );
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if ((await child.exited) !== 0) throw new Error(`the probe failed: ${err}`);
    probe = JSON.parse(out) as Probe;
  }, 30_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('are all seen by the probe', () => {
    expect(probe.complete).toBe(true);
    expect(probe.routes.length).toBeGreaterThan(100);
  });

  test('all come after the password check', () => {
    // The logger and CORS, and two pages outside /api.
    expect(probe.uncovered).toEqual(['ALL /*', 'ALL /*', 'GET /health', 'GET /clear-cache']);
  });

  test('ask for the password, except the ones meant to be open', () => {
    const open = probe.routes.filter((r) => r.open).map((r) => `${r.method} ${r.path}`);
    expect(open.sort()).toEqual([...OPEN].sort());
    expect([...ROUTES_WITHOUT_PASSWORD].sort()).toEqual([...OPEN].sort());
  });

  test('an exempt route with a check of its own makes it', () => {
    for (const name of CHECKED_BY_THE_ROUTE) expect([name, probe.answers[name]]).toEqual([name, 401]);
    for (const name of NOT_FOUND_WITHOUT_A_SIGNED_PATH) expect([name, probe.answers[name]]).toEqual([name, 404]);
  });

  test('a path nothing is registered at asks for the password too', () => {
    expect(probe.unknown.withoutToken).toBe(401);
  });
});

describe('the password check', () => {
  const previous = { [PASSWORD_ENV]: process.env[PASSWORD_ENV], [IDENTITY.dataDirEnv]: process.env[IDENTITY.dataDirEnv] };
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'api-auth-'));
    process.env[PASSWORD_ENV] = 'a password';
    process.env[IDENTITY.dataDirEnv] = dir;
    await initJwtSecret();
  });
  afterAll(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const EXEMPT = '/api/images/:filename';
  const ask = async (add: (app: Hono) => void, path = '/api/images/stats') => {
    const app = new Hono();
    app.use('/api/*', apiAuthMiddleware);
    add(app);
    const res = await app.request(path);
    return res.status === 200 ? res.text() : res.status;
  };

  test('refuses a protected route whose path an exempt one matches too', async () => {
    const image = (app: Hono) => app.get(EXEMPT, (c) => c.text('image'));
    expect(await ask((app) => image(app.get('/api/images/stats', (c) => c.text('stats'))))).toBe(401);
    expect(await ask((app) => image(app.all('/api/images/stats', (c) => c.text('stats'))))).toBe(401);
    expect(await ask((app) => image(app.use('/api/images/*', async (c) => c.text('stats'))))).toBe(401);
    expect(await ask((app) => image(app.get('/api/images/stats', (c) => c.text('stats'))), '/api/images/a.png')).toBe('image');
  });

  test('lets the exempt one answer when it comes first', async () => {
    expect(
      await ask((app) => {
        app.get(EXEMPT, (c) => c.text('image'));
        app.get('/api/images/stats', (c) => c.text('stats'));
      }),
    ).toBe('image');
  });

  test('takes a media ticket for the raw file it names, and for nothing else', async () => {
    const files = (app: Hono) => app.get('/api/files/raw', (c) => c.text('raw')).get('/api/files/read', (c) => c.text('read'));
    const query = '?path=%2Ftmp%2Fa.mp4';
    const ticket = `&ticket=${issueMediaTicket(`/api/files/raw${query}`)}`;
    expect(await ask(files, `/api/files/raw${query}${ticket}`)).toBe('raw');
    expect(await ask(files, `/api/files/raw${query}`)).toBe(401);
    expect(await ask(files, `/api/files/read${query}${ticket}`)).toBe(401);
  });
});
