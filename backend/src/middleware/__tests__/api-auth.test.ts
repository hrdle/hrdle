import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY, PASSWORD_ENV } from '../../../../shared/identity';
import { ROUTES_WITHOUT_PASSWORD } from '../api-auth';
import type { Probe } from './probe-api-routes';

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

  test('ask for the password, except the ones in the list', () => {
    const open = probe.routes.filter((r) => r.open).map((r) => `${r.method} ${r.path}`);
    expect(open.sort()).toEqual([...ROUTES_WITHOUT_PASSWORD].sort());
  });

  test('an exempt route with a check of its own makes it', () => {
    for (const name of CHECKED_BY_THE_ROUTE) expect([name, probe.answers[name]]).toEqual([name, 401]);
    for (const name of NOT_FOUND_WITHOUT_A_SIGNED_PATH) expect([name, probe.answers[name]]).toEqual([name, 404]);
  });

  test('a path nothing is registered at asks for the password too', () => {
    expect(probe.unknown.withoutToken).toBe(401);
  });
});
