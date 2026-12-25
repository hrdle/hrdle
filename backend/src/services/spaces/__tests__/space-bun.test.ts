import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip } from '../../local-stt/__tests__/fake-engine';
import { SPACE_BUN_DOWNLOADS, SPACE_BUN_VERSION, SpaceBun } from '../space-bun';
import { SpaceHost } from '../space-host';

const base = mkdtempSync(join(tmpdir(), 'space-bun-'));
const hosts: SpaceHost[] = [];
let zip: Buffer = Buffer.alloc(0);
let status = 200;
let requests = 0;
let hold: Promise<void> | null = null;
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: async () => {
    requests++;
    await hold;
    return new Response(new Uint8Array(zip), { status });
  },
});
afterAll(() => {
  for (const host of hosts) host.stopAll();
  server.stop(true);
  rmSync(base, { recursive: true, force: true });
});

/** Stands in for Bun's release: this test's own Bun behind a script. */
const program = (version: string) =>
  `#!/bin/sh\n[ "$1" = --version ] && echo ${version} && exit 0\nexec "${process.execPath}" "$@"\n`;

function setUp(opts: { script?: string; sha256?: string } = {}) {
  zip = makeZip({ 'bun-test/bun': opts.script ?? program('9.9.9') });
  const root = join(base, crypto.randomUUID());
  let now = 1_000;
  const bun = new SpaceBun(
    {
      url: `${server.url}bun.zip`,
      program: 'bun-test/bun',
      bytes: zip.length,
      sha256: opts.sha256 ?? createHash('sha256').update(zip).digest('hex'),
    },
    () => root,
    '9.9.9',
    () => now,
  );
  return { bun, root, later: (ms: number) => (now += ms) };
}

function makeSpace(bun: SpaceBun, root: string) {
  const host = new SpaceHost({ bun, bunWaitMs: 20, runtimeDir: join(root, 'runner'), socketDir: join(root, 'sock') });
  hosts.push(host);
  const dir = join(root, 'space');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'app.ts'), 'export default { fetch: () => new Response("hello") };');
  return (headers: Record<string, string> = {}) =>
    host.fetch('space', dir, new Request('https://hrdle.test/spaces/space/', { headers }), '/');
}

beforeEach(() => {
  status = 200;
  requests = 0;
  hold = null;
});

describe('SpaceBun', () => {
  test('pins the release .bun-version names', () => {
    const pinned = readFileSync(join(import.meta.dir, '../../../../../.bun-version'), 'utf8').trim();
    expect(SPACE_BUN_VERSION).toBe(pinned);
    for (const download of Object.values(SPACE_BUN_DOWNLOADS)) expect(download.url).toContain(`bun-v${pinned}/`);
  });

  test('is fetched once for everyone who asks, and replaces an earlier version', async () => {
    const { bun, root } = setUp();
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'bun-1.0.0'), 'old');
    writeFileSync(join(root, 'runner-1.js'), 'kept');
    const [a, b] = await Promise.all([bun.ensure(), bun.ensure()]);
    expect(a).toBe(b);
    await bun.ensure();
    expect(requests).toBe(1);
    expect(readdirSync(root).sort()).toEqual(['bun-9.9.9', 'runner-1.js']);
  });

  test('keeps nothing of a file that is not the one pinned', async () => {
    const { bun, root } = setUp({ sha256: '0'.repeat(64) });
    await expect(bun.ensure()).rejects.toThrow('is not the file this version expects');
    expect(readdirSync(root)).toEqual([]);
  });

  test('says when it does not run here', async () => {
    const { bun, root } = setUp({ script: '#!/bin/sh\necho "GLIBC not found" >&2\nexit 1\n' });
    await expect(bun.ensure()).rejects.toThrow('does not run on this machine: GLIBC not found');
    expect(readdirSync(root)).toEqual([]);
  });

  test('tells a failure to those who ask soon after, then tries again', async () => {
    const { bun, later } = setUp();
    status = 503;
    await expect(bun.ensure()).rejects.toThrow('answered 503');
    status = 200;
    await expect(bun.ensure()).rejects.toThrow('answered 503');
    expect(requests).toBe(1);
    later(5_000);
    expect(existsSync(await bun.ensure())).toBe(true);
  });
});

describe('a space whose Bun is not there yet', () => {
  test('shows a page the download, and starts once it is done', async () => {
    const { bun, root } = setUp();
    const open = makeSpace(bun, root);
    let release = () => {};
    hold = new Promise((resolve) => {
      release = resolve;
    });
    const page = await open({ accept: 'text/html', 'accept-language': 'ja' });
    expect(page.status).toBe(503);
    expect(await page.text()).toContain('http-equiv="refresh"');
    const api = open();
    release();
    expect(await (await api).text()).toBe('hello');
    expect(await (await open({ accept: 'text/html' })).text()).toBe('hello');
  }, 30_000);

  test('answers 502 with the reason when it cannot be fetched', async () => {
    const { bun, root } = setUp();
    status = 404;
    const res = await makeSpace(bun, root)({ accept: 'text/html' });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain('github.com');
    expect(text).toContain('answered 404');
  });
});
