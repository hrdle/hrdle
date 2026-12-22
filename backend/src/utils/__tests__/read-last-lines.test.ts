import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLastLines } from '../read-last-lines';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'read-last-lines-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (text: string) => {
  const path = join(dir, `${Math.random()}`);
  writeFileSync(path, text);
  return path;
};

test('the last lines, whole, however long they are', async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `${i} ${'あ'.repeat((i * 97) % 900)}`);
  expect(await readLastLines(file(lines.join('\n')), 50)).toEqual(lines.slice(-50));
  const long = ['first', 'x'.repeat(300_000), 'last'];
  expect(await readLastLines(file(long.join('\n')), 2)).toEqual(long.slice(1));
  expect(await readLastLines(file(long.join('\n')), 10)).toEqual(long);
});

test('stops looking before a file of screenshots is read whole', async () => {
  const shots = Array.from({ length: 5 }, (_, i) => `${i}${'x'.repeat(5_000_000)}`);
  const read = await readLastLines(file(shots.join('\n')), 300);
  expect(read.map((l) => l[0])).toEqual(['2', '3', '4']);
});

test('empty and missing files have none', async () => {
  expect(await readLastLines(file(''), 5)).toEqual([]);
  expect(await readLastLines(join(dir, 'none'), 5)).toEqual([]);
});

test('empty lines are left out, the one after the last newline too', async () => {
  expect(await readLastLines(file('a\n\nb\n'), 5)).toEqual(['a', 'b']);
  expect(await readLastLines(file('a\n\nb\n'), 1)).toEqual(['b']);
});
