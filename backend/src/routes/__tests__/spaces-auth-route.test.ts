import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY, PASSWORD_ENV } from '../../../../shared/identity';
import { MAIN_ENV } from '../../services/main-settings';

// The main is off, so a request that gets past the login is answered "no such
// space" (404) rather than by a real space process: 401 against 404 is the
// whole of what these tests read. Off by the environment and not by a stored
// setting: that is cached for the process, and a read another file left in
// flight can put its own answer back, which opens the real ~/main.
process.env[IDENTITY.dataDirEnv] = mkdtempSync(join(tmpdir(), 'spaces-auth-'));
const previousMain = process.env[MAIN_ENV];
process.env[MAIN_ENV] = '0';
const previousPassword = process.env[PASSWORD_ENV];
process.env[PASSWORD_ENV] = 'pw';

const { initJwtSecret } = await import('../../middleware/auth');
await initJwtSecret();
const { spaces, spacesOnAppPort } = await import('../spaces');
const { issueTicket, setSpaceOrigin, SPACE_COOKIE } = await import('../../services/spaces/space-auth');

afterAll(() => {
  if (previousMain === undefined) delete process.env[MAIN_ENV];
  else process.env[MAIN_ENV] = previousMain;
  if (previousPassword === undefined) delete process.env[PASSWORD_ENV];
  else process.env[PASSWORD_ENV] = previousPassword;
});

const REMOTE = '100.64.0.254';
const at = (path: string, init?: RequestInit) => new Request(`https://host:5926${path}`, init);

describe('the spaces port on a server with a password', () => {
  test('a request from elsewhere without the cookie is refused', async () => {
    const res = await spaces.fetch(at('/spaces/water/api/items'), { ip: REMOTE });
    expect(res.status).toBe(401);
  });

  test('a ticket becomes a cookie once, and the cookie lets the request through', async () => {
    const ticket = encodeURIComponent(issueTicket());
    const first = await spaces.fetch(at(`/_auth?t=${ticket}&next=/spaces/water/`), { ip: REMOTE });
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe('/spaces/water/');
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
    expect(cookie.startsWith(`${SPACE_COOKIE}=`)).toBe(true);

    const again = await spaces.fetch(at(`/_auth?t=${ticket}&next=/spaces/water/`), { ip: REMOTE });
    expect(again.status).toBe(401);

    const through = await spaces.fetch(at('/spaces/water/api/items', { headers: { cookie } }), { ip: REMOTE });
    expect(through.status).toBe(404);
  });

  test('logging out expires the cookie and clears what the spaces stored, with no login', async () => {
    const res = await spaces.fetch(at('/_logout', { method: 'POST' }), { ip: REMOTE });
    expect(res.status).toBe(204);
    expect(res.headers.get('set-cookie')).toStartWith(`${SPACE_COOKIE}=; Path=/; Max-Age=0;`);
    expect(res.headers.get('clear-site-data')).toContain('"storage"');
  });

  test('a ticket will not send the browser off the spaces', async () => {
    const res = await spaces.fetch(at(`/_auth?t=${encodeURIComponent(issueTicket())}&next=https://evil.example/`), {
      ip: REMOTE,
    });
    expect(res.status).toBe(400);
  });

  test('this machine itself needs no cookie: the main checks its spaces with curl', async () => {
    const res = await spaces.fetch(at('/spaces/water/'), { ip: '127.0.0.1' });
    expect(res.status).toBe(404);
  });
});

describe('/spaces on the app port', () => {
  test('is sent to the spaces port, query and all', async () => {
    setSpaceOrigin('https://host:5926');
    const res = await spacesOnAppPort(new Request('https://host:5924/spaces/water/?x=1'), REMOTE);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://host:5926/spaces/water/?x=1');
  });
});
