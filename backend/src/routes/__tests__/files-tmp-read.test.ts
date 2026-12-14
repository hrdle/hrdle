import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { backend } from '../../services/backend';
import { files } from '../files';

let dir: string;
let file: string;
let listSessions: ReturnType<typeof spyOn>;

beforeAll(() => {
  dir = mkdtempSync('/tmp/files-tmp-read-');
  file = join(dir, 'shot.png');
  writeFileSync(file, 'png bytes');
  listSessions = spyOn(backend, 'listSessions').mockResolvedValue([] as never);
});

afterAll(() => {
  listSessions.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

const q = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params)}`;
const post = (path: string, body: unknown) =>
  files.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('files under /tmp outside any session', () => {
  test('raw serves the bytes', async () => {
    const res = await files.request(q('/raw', { path: file }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('png bytes');
  });

  test('list and read answer', async () => {
    const list = await files.request(q('/list', { path: dir }));
    expect(list.status).toBe(200);
    const { files: entries } = (await list.json()) as { files: Array<{ name: string }> };
    expect(entries.map((e) => e.name)).toContain('shot.png');

    expect((await files.request(q('/read', { path: file }))).status).toBe(200);
    expect((await files.request(q('/download', { path: file }))).status).toBe(200);
  });

  test('writes, renames and deletes are refused', async () => {
    expect((await post('/write', { path: file, content: 'x', expectedHash: null })).status).toBe(403);
    expect((await post('/rename', { from: file, to: join(dir, 'b.png') })).status).toBe(403);
    expect((await post('/delete', { path: file })).status).toBe(403);
    expect(readFileSync(file, 'utf8')).toBe('png bytes');
  });

  test('a path that only climbs out of /tmp is not read', async () => {
    const res = await files.request(q('/raw', { path: `${dir}/../../etc/hostname` }));
    expect(res.status).toBe(403);
  });
});
