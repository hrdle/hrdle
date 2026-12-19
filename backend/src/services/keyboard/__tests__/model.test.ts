import { afterAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGgufString } from '../gguf';
import { KanaKanjiModel, ModelUnavailable } from '../model';
import { makeGguf } from './fake-gguf';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const FILE = makeGguf({ 'tokenizer.ggml.pre': 'gpt2-small-japanese-char' }, new Uint8Array(64).fill(7));
const PIN = {
  url: 'https://example.test/model.gguf',
  bytes: FILE.length,
  sha256: createHash('sha256').update(FILE).digest('hex'),
  revision: 'abcdef0123456789',
};

function setup(body: Uint8Array, status = 200) {
  const root = mkdtempSync(join(tmpdir(), 'kbd-model-'));
  dirs.push(root);
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response(new Blob([body as Uint8Array<ArrayBuffer>]), { status });
  }) as unknown as typeof fetch;
  let clock = 0;
  const model = new KanaKanjiModel(PIN, () => root, fetchImpl, () => clock);
  return { model, calls: () => calls, tick: (ms: number) => (clock += ms) };
}

describe('KanaKanjiModel', () => {
  it('fetches once, checks the digest and stores the renamed pre-tokenizer', async () => {
    const { model, calls } = setup(FILE);
    const [a, b] = await Promise.all([model.ensure(), model.ensure()]);
    expect(a).toBe(b);
    expect(calls()).toBe(1);
    expect(readGgufString(new Uint8Array(readFileSync(a)), 'tokenizer.ggml.pre')).toBe('default');
    await model.ensure();
    expect(calls()).toBe(1);
  });

  it('removes a model an earlier pin stored', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kbd-model-'));
    dirs.push(root);
    writeFileSync(join(root, 'zenz-000000000000.gguf'), 'old');
    writeFileSync(join(root, 'notes.txt'), 'kept');
    const fetchImpl = (async () => new Response(new Blob([FILE as Uint8Array<ArrayBuffer>]))) as unknown as typeof fetch;
    await new KanaKanjiModel(PIN, () => root, fetchImpl).ensure();
    expect(existsSync(join(root, 'zenz-000000000000.gguf'))).toBe(false);
    expect(existsSync(join(root, 'notes.txt'))).toBe(true);
  });

  it('refuses a file that is not the pinned one, and waits before trying again', async () => {
    const wrong = FILE.slice();
    wrong[wrong.length - 1] ^= 1;
    const { model, calls, tick } = setup(wrong);
    await expect(model.ensure()).rejects.toBeInstanceOf(ModelUnavailable);
    expect(await model.ready()).toBe(false);
    await expect(model.ensure()).rejects.toBeInstanceOf(ModelUnavailable);
    expect(calls()).toBe(1);
    tick(61_000);
    await expect(model.ensure()).rejects.toBeInstanceOf(ModelUnavailable);
    expect(calls()).toBe(2);
  });

  it('reports a publisher that does not answer', async () => {
    const { model } = setup(new Uint8Array(), 404);
    await expect(model.ensure()).rejects.toThrow('answered 404');
  });
});
