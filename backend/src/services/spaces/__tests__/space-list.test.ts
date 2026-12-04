import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listSpaces, SPACE_SCREENSHOT } from '../space-list';

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'space-list-'));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function space(name: string, files: Record<string, string>): Promise<void> {
  const dir = join(folder, 'spaces', name);
  await mkdir(dir, { recursive: true });
  for (const [file, body] of Object.entries(files)) await writeFile(join(dir, file), body);
}

describe('listSpaces', () => {
  test('a space with a screenshot says when it was saved; one without says nothing', async () => {
    await space('water', { 'app.ts': '', 'space.json': '{"title":"Water"}', [SPACE_SCREENSHOT]: 'png' });
    await space('notes', { 'app.ts': '' });
    const spaces = await listSpaces(folder);
    const water = spaces.find((s) => s.name === 'water');
    const notes = spaces.find((s) => s.name === 'notes');
    expect(water?.title).toBe('Water');
    expect(typeof water?.screenshotAt).toBe('string');
    expect(notes?.screenshotAt).toBeUndefined();
  });

  test('a folder without app.ts is not a space yet', async () => {
    await space('draft', { 'space.json': '{}' });
    expect(await listSpaces(folder)).toEqual([]);
  });
});
