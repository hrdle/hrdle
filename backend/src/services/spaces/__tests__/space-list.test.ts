import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deleteSpaceFolder, listSpaces, SPACE_SCREENSHOT } from '../space-list';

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

describe('deleteSpaceFolder', () => {
  test('removes the folder with its data and leaves the other spaces', async () => {
    await space('water', { 'app.ts': '', 'data.db': 'rows' });
    await space('notes', { 'app.ts': '' });
    expect(await deleteSpaceFolder(folder, 'water')).toBe(true);
    expect(await readdir(join(folder, 'spaces'))).toEqual(['notes']);
  });

  test('a missing space or a name outside the pattern removes nothing', async () => {
    await space('notes', { 'app.ts': '' });
    expect(await deleteSpaceFolder(folder, 'gone')).toBe(false);
    expect(await deleteSpaceFolder(folder, '..')).toBe(false);
    expect(await readdir(join(folder, 'spaces'))).toEqual(['notes']);
  });

  test('a symlinked space loses the link, never what it points at', async () => {
    const elsewhere = join(folder, 'elsewhere');
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, 'app.ts'), '');
    await mkdir(join(folder, 'spaces'));
    await symlink(elsewhere, join(folder, 'spaces', 'linked'));
    expect(await deleteSpaceFolder(folder, 'linked')).toBe(true);
    expect(await readdir(join(folder, 'spaces'))).toEqual([]);
    expect(await readdir(elsewhere)).toEqual(['app.ts']);
  });
});
