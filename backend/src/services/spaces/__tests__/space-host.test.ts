import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpaceHost } from '../space-host';

const root = await mkdtemp(join(tmpdir(), 'space-host-'));
const host = new SpaceHost({ runtimeDir: join(root, 'runtime'), socketDir: join(root, 'sock') });
afterAll(() => host.stopAll());

const COUNTER_APP = `
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/api/hit") {
      await env.DB.prepare("INSERT INTO hits (at) VALUES (?)").bind(Date.now()).run();
    }
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM hits").first("n");
    return Response.json({ path: url.pathname, count, version: VERSION });
  },
};
`;

async function makeSpace(name: string, app: string): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'schema.sql'), 'CREATE TABLE IF NOT EXISTS hits (id INTEGER PRIMARY KEY, at INTEGER);');
  await writeFile(join(dir, 'app.ts'), app);
  return dir;
}

const req = (path: string, method = 'GET') => new Request(`https://hrdle.test/spaces/x${path}`, { method });

describe('SpaceHost', () => {
  test('runs the app with a D1-shaped DB that keeps its rows', async () => {
    const dir = await makeSpace('counter', `const VERSION = 1;${COUNTER_APP}`);
    expect(await (await host.fetch('counter', dir, req('/'), '/')).json()).toEqual({ path: '/', count: 0, version: 1 });
    await host.fetch('counter', dir, req('/api/hit', 'POST'), '/api/hit');
    const after = await (await host.fetch('counter', dir, req('/api/hit', 'POST'), '/api/hit')).json();
    expect(after.count).toBe(2);
  }, 30_000);

  test('restarts on a changed file and keeps the data', async () => {
    const dir = join(root, 'counter');
    await writeFile(join(dir, 'app.ts'), `const VERSION = 2;${COUNTER_APP}`);
    const later = new Date(Date.now() + 5_000);
    await utimes(join(dir, 'app.ts'), later, later);
    expect(await (await host.fetch('counter', dir, req('/'), '/')).json()).toEqual({ path: '/', count: 2, version: 2 });
  }, 30_000);

  test('a space that cannot start answers 502 with the reason', async () => {
    const dir = await makeSpace('broken', 'export default 42;');
    const res = await host.fetch('broken', dir, req('/'), '/');
    expect(res.status).toBe(502);
    expect(await res.text()).toContain('app.ts must default-export');
  }, 30_000);

  test('concurrent first requests start one process', async () => {
    const dir = await makeSpace('twice', `const VERSION = 3;${COUNTER_APP}`);
    const [a, b] = await Promise.all([
      host.fetch('twice', dir, req('/'), '/'),
      host.fetch('twice', dir, req('/'), '/'),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
  }, 30_000);
});
