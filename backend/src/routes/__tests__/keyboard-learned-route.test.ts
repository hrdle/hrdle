import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Hono } from 'hono';
import { IDENTITY } from '../../../../shared/identity';

const dataDir = mkdtempSync(join(tmpdir(), 'keyboard-learned-'));
process.env[IDENTITY.dataDirEnv] = dataDir;

const { keyboard } = await import('../keyboard');
const app = new Hono();
app.route('/api/keyboard', keyboard);

const post = (body: unknown) =>
  app.request('/api/keyboard/learned/changes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const words = async () =>
  ((await (await app.request('/api/keyboard/learned')).json()) as { words: { word: string }[] }).words.map((w) => w.word);
const change = { id: 'abcdef0123', kind: 'use', reading: 'おねがい', word: 'お願い', chosen: true };

describe('the learned words', () => {
  beforeEach(async () => {
    process.env[IDENTITY.dataDirEnv] = dataDir;
    await app.request('/api/keyboard/learned', { method: 'DELETE' });
  });

  test('a pick is kept, and taken back by its id', async () => {
    expect((await post(change)).status).toBe(201);
    expect(await words()).toEqual(['お願い']);
    expect(readdirSync(dataDir)).toContain('keyboard-learned.json');
    const undo = () => app.request(`/api/keyboard/learned/changes/${change.id}`, { method: 'DELETE' });
    expect((await undo()).status).toBe(200);
    expect(await words()).toEqual([]);
    expect((await undo()).status).toBe(404);
  });

  test('forgetting all of them empties the list', async () => {
    await post(change);
    expect((await app.request('/api/keyboard/learned', { method: 'DELETE' })).status).toBe(200);
    expect(await words()).toEqual([]);
  });

  test('refuses what is not a reading and a word', async () => {
    const said: unknown[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((m) => spyOn(console, m).mockImplementation((...a) => void said.push(...a)));
    for (const bad of [{ reading: 'secret' }, { reading: 'お'.repeat(17) }, { word: 'a\nb' }, { word: '' }, { id: '../x' }]) {
      expect((await post({ ...change, ...bad })).status).toBe(400);
    }
    await post(change);
    for (const s of spies) s.mockRestore();
    expect(said.join(' ')).not.toMatch(/お願い|おねがい/);
  });
});

test('the word list goes out gzipped, to be kept by the browser', async () => {
  const res = await app.request('/api/keyboard/dictionary');
  expect(res.headers.get('Content-Encoding')).toBe('gzip');
  expect(res.headers.get('Cache-Control')).toContain('immutable');
  expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 2)]).toEqual([0x1f, 0x8b]);
});
