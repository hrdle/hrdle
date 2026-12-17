import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { IDENTITY, PASSWORD_ENV } from '../../../../shared/identity';

const previousDataDir = process.env[IDENTITY.dataDirEnv];
process.env[IDENTITY.dataDirEnv] = mkdtempSync(join(tmpdir(), 'media-ticket-'));

const { initJwtSecret } = await import('../../middleware/auth');
await initJwtSecret();
const { fileAuthMiddleware, issueMediaTicket, validMediaTicket } = await import('../media-ticket');
const { files } = await import('../../routes/files');
const { backend } = await import('../backend');

const SECRET = 'secret';
const NOW = 1_800_000_000_000;
const raw = (path: string, prefix = '/api/files/raw') => `${prefix}?path=${encodeURIComponent(path)}`;
const at = (url: string, ticket: string, method = 'GET') => ({
  method,
  url: `https://host:5924${url}&ticket=${encodeURIComponent(ticket)}`,
});
const issue = (url: string) => issueMediaTicket(url, SECRET, NOW) as string;

describe('a media ticket', () => {
  test('opens the file it names, for hours and not for ever', () => {
    const url = raw('/tmp/動画 1.mp4');
    const ticket = issue(url);
    expect(validMediaTicket(at(url, ticket), SECRET, NOW + 60_000)).toBe(true);
    expect(validMediaTicket(at(`${url}&v=toolu_1`, ticket), SECRET, NOW)).toBe(true);
    expect(validMediaTicket(at(url, ticket), SECRET, NOW + 7 * 3600_000)).toBe(false);
  });

  test('opens nothing else', () => {
    const url = raw('/tmp/a.mp4');
    const ticket = issue(url);
    expect(validMediaTicket(at(raw('/tmp/b.mp4'), ticket), SECRET, NOW)).toBe(false);
    expect(validMediaTicket(at(raw('/tmp/a.mp4', '/api/files/read'), ticket), SECRET, NOW)).toBe(false);
    expect(validMediaTicket(at(raw('/tmp/a.mp4', '/api/peers/p1/files/raw'), ticket), SECRET, NOW)).toBe(false);
    expect(validMediaTicket(at(`${url}&path=%2Ftmp%2Fb.mp4`, ticket), SECRET, NOW)).toBe(false);
    expect(validMediaTicket(at(url, ticket, 'POST'), SECRET, NOW)).toBe(false);
    expect(validMediaTicket(at(url, ticket), 'another secret', NOW)).toBe(false);
  });

  test('a later expiry cannot be written into it', () => {
    const url = raw('/tmp/a.mp4');
    const [expires, signature] = issue(url).split('.');
    expect(validMediaTicket(at(url, `${Number(expires) + 1e9}.${signature}`), SECRET, NOW)).toBe(false);
    for (const bad of ['', '.', 'x.y', `${expires}.`, `${expires}.${signature}.z`]) {
      expect(validMediaTicket(at(url, bad), SECRET, NOW)).toBe(false);
    }
  });

  test("a peer's file takes one of its own", () => {
    const url = raw('/tmp/a.mp4', '/api/peers/p1/files/raw');
    expect(validMediaTicket(at(url, issue(url)), SECRET, NOW)).toBe(true);
  });

  test('is issued for a raw file URL only', () => {
    for (const url of ['/api/files/read?path=/a', '/api/files/raw', '/api/sessions', '/api/peers/p/sessions/raw?path=/a']) {
      expect(issueMediaTicket(url, SECRET, NOW)).toBeNull();
    }
  });
});

describe('the file routes on a server with a password', () => {
  const previousPassword = process.env[PASSWORD_ENV];
  const app = new Hono();
  app.use('/api/files/*', fileAuthMiddleware);
  app.route('/api/files', files);
  let dir: string;
  let listSessions: ReturnType<typeof spyOn>;

  beforeAll(() => {
    process.env[PASSWORD_ENV] = 'pw';
    dir = mkdtempSync('/tmp/media-ticket-files-');
    writeFileSync(join(dir, 'a.mp4'), 'media bytes');
    listSessions = spyOn(backend, 'listSessions').mockResolvedValue([] as never);
  });

  afterAll(() => {
    if (previousPassword === undefined) delete process.env[PASSWORD_ENV];
    else process.env[PASSWORD_ENV] = previousPassword;
    if (previousDataDir === undefined) delete process.env[IDENTITY.dataDirEnv];
    else process.env[IDENTITY.dataDirEnv] = previousDataDir;
    listSessions.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a ticket reads its file, in ranges too, and no other route', async () => {
    const url = raw(join(dir, 'a.mp4'));
    const query = `&ticket=${encodeURIComponent(issueMediaTicket(url) as string)}`;
    expect((await app.request(url)).status).toBe(401);
    const part = await app.request(url + query, { headers: { Range: 'bytes=0-4' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('media');
    expect((await app.request(url.replace('/raw', '/download') + query)).status).toBe(401);
  });

  test('a ticket does not widen what may be read', async () => {
    const url = raw('/etc/hostname');
    const ticket = encodeURIComponent(issueMediaTicket(url) as string);
    expect((await app.request(`${url}&ticket=${ticket}`)).status).toBe(403);
  });

  test('asking for one takes the login', async () => {
    const res = await app.request('/api/files/ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: raw('/tmp/a.mp4') }),
    });
    expect(res.status).toBe(401);
  });
});
