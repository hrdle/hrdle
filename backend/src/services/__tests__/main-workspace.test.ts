import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managedFiles, prepareMainFolder, SAMPLES_FILE } from '../main-folder';
import { resolveMainFolder } from '../main-settings';
import { MainStarts } from '../main-starts';
import {
  ensureMainWorkspaceWith as ensureWith,
  findMainWorkspace,
  type MainCandidate,
  type MainWorkspaceDeps,
} from '../main-workspace';

const FOLDER = '/home/u/main';

async function ensureMainWorkspaceWith(folder: string, hint: string | undefined, deps: MainWorkspaceDeps, opts: { startIfIdle: boolean }) {
  const registry = new MainStarts();
  return ensureWith(folder, hint, deps, opts, await registry.take(() => 0), registry);
}

function fakeDeps(workspaces: MainCandidate[], opts: { conversation?: boolean; herdr?: boolean } = {}) {
  const calls: string[] = [];
  const deps: MainWorkspaceDeps = {
    listWorkspaces: async () => workspaces,
    createWorkspace: async (label, cwd) => {
      calls.push(`create ${label} ${cwd}`);
      return { workspaceId: 'wNew', rootPaneRef: 'wNew:p1' };
    },
    startClaude: async (blockId, args) => {
      calls.push(`start ${blockId} ${args.join(' ')}`.trim());
    },
    moveToTop: async (id) => {
      calls.push(`top ${id}`);
    },
    latestConversation: async () => (opts.conversation ? 'c1' : undefined),
    closeWorkspace: async (id) => {
      calls.push(`close ${id}`);
    },
    herdrStillRuns: async () => opts.herdr ?? false,
    invalidate: () => {},
  };
  return { deps, calls };
}

describe('findMainWorkspace', () => {
  test('takes the remembered workspace while it is still in the folder', () => {
    const list = [
      { id: 'w1', blocks: [{ path: FOLDER, agent: 'claude' }] },
      { id: 'w2', blocks: [{ path: FOLDER }] },
    ];
    expect(findMainWorkspace(list, FOLDER, 'w2')?.id).toBe('w2');
  });

  test('ignores a remembered id that now names a workspace elsewhere', () => {
    const list = [
      { id: 'w1', blocks: [{ path: '/home/u/other', agent: 'claude' }] },
      { id: 'w2', blocks: [{ path: FOLDER }] },
    ];
    expect(findMainWorkspace(list, FOLDER, 'w1')?.id).toBe('w2');
  });

  test('prefers a workspace running Claude Code in the folder', () => {
    const list = [
      { id: 'w1', blocks: [{ path: FOLDER }] },
      { id: 'w2', blocks: [{ path: `${FOLDER}/`, agent: 'claude' }] },
    ];
    expect(findMainWorkspace(list, FOLDER)?.id).toBe('w2');
  });

  test('a subdirectory is not the folder', () => {
    expect(findMainWorkspace([{ id: 'w1', blocks: [{ path: `${FOLDER}/spaces` }] }], FOLDER)).toBeUndefined();
  });

  test('a folder reached through a symlink matches the resolved path herdr reports', async () => {
    const root = await mkdtemp(join(tmpdir(), 'main-link-'));
    const real = join(root, 'real');
    const link = join(root, 'link');
    await mkdir(real);
    await symlink(real, link);
    expect(findMainWorkspace([{ id: 'w1', blocks: [{ path: real, agent: 'claude' }] }], link)?.id).toBe('w1');
  });
});

describe('ensureMainWorkspaceWith', () => {
  test('creates the workspace, puts it first and starts a new conversation', async () => {
    const { deps, calls } = fakeDeps([{ id: 'w1', blocks: [{ path: '/x' }] }]);
    const result = await ensureMainWorkspaceWith(FOLDER, undefined, deps, { startIfIdle: true });
    expect(result).toEqual({ workspaceId: 'wNew', created: true });
    expect(calls).toEqual([`create main ${FOLDER}`, 'top wNew', 'start wNew:p1']);
  });

  test('creates nothing while herdr still runs, since herdr may hold the main', async () => {
    const { deps, calls } = fakeDeps([], { conversation: true, herdr: true });
    expect(await ensureMainWorkspaceWith(FOLDER, undefined, deps, { startIfIdle: true })).toBeNull();
    expect(calls).toEqual([]);
  });

  test('continues the folder conversation when there is one', async () => {
    const { deps, calls } = fakeDeps([], { conversation: true });
    await ensureMainWorkspaceWith(FOLDER, undefined, deps, { startIfIdle: false });
    expect(calls.at(-1)).toBe('start wNew:p1 --continue');
  });

  test('moves a found workspace to the top and leaves a running agent alone', async () => {
    const { deps, calls } = fakeDeps([
      { id: 'w1', blocks: [{ path: '/x' }] },
      { id: 'w2', blocks: [{ path: FOLDER, agent: 'claude', paneRef: 'w2:p1' }] },
    ]);
    const result = await ensureMainWorkspaceWith(FOLDER, undefined, deps, { startIfIdle: true });
    expect(result).toEqual({ workspaceId: 'w2', created: false });
    expect(calls).toEqual(['top w2']);
  });

  test('starts Claude Code in an idle found workspace only when asked to', async () => {
    const list = [{ id: 'w2', blocks: [{ path: FOLDER, paneRef: 'w2:p1' }] }];
    const quiet = fakeDeps(list);
    await ensureMainWorkspaceWith(FOLDER, undefined, quiet.deps, { startIfIdle: false });
    expect(quiet.calls).toEqual([]);
    const started = fakeDeps(list);
    await ensureMainWorkspaceWith(FOLDER, undefined, started.deps, { startIfIdle: true });
    expect(started.calls).toEqual(['start w2:p1']);
  });
});

describe('resolveMainFolder', () => {
  const home = '/home/u';
  test('accepts a folder inside home', () => {
    expect(resolveMainFolder('/home/u/main/', home)).toBe('/home/u/main');
  });
  test('refuses home itself, outside home, relative paths and .claude', () => {
    expect(resolveMainFolder('/home/u', home)).toBeNull();
    expect(resolveMainFolder('/home/u/..', home)).toBeNull();
    expect(resolveMainFolder('/etc', home)).toBeNull();
    expect(resolveMainFolder('main', home)).toBeNull();
    expect(resolveMainFolder('/home/u/.claude/x', home)).toBeNull();
  });
});

describe('prepareMainFolder', () => {
  test('writes CLAUDE.md once and keeps the managed files current', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'main-folder-')), 'main');
    const first = await prepareMainFolder(dir);
    const MANAGED_FILES = managedFiles();
    expect(first.filter((p) => !p.startsWith('spaces/'))).toEqual(['CLAUDE.md', ...MANAGED_FILES.map((f) => f.path)]);

    await writeFile(join(dir, 'CLAUDE.md'), 'mine');
    await writeFile(join(dir, MANAGED_FILES[0].path), 'edited by hand');
    const second = await prepareMainFolder(dir);
    expect(second).toEqual([MANAGED_FILES[0].path]);
    expect(await readFile(join(dir, 'CLAUDE.md'), 'utf-8')).toBe('mine');
    expect(await readFile(join(dir, MANAGED_FILES[0].path), 'utf-8')).toBe(MANAGED_FILES[0].content);
    expect(await prepareMainFolder(dir)).toEqual([]);
  });

  test('puts a sample space in once, and never back after it is deleted', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'main-folder-')), 'main');
    const first = await prepareMainFolder(dir);
    expect(first).toContain('spaces/habits/index.html');
    expect(JSON.parse(await readFile(join(dir, 'spaces/habits/space.json'), 'utf-8')).template.version).toMatch(/^\d/);
    expect(JSON.parse(await readFile(join(dir, SAMPLES_FILE), 'utf-8')).placed).toEqual(['habits']);

    await writeFile(join(dir, 'spaces/habits/index.html'), 'changed by the main');
    expect(await prepareMainFolder(dir)).toEqual([]);
    expect(await readFile(join(dir, 'spaces/habits/index.html'), 'utf-8')).toBe('changed by the main');

    await rm(join(dir, 'spaces/habits'), { recursive: true });
    expect(await prepareMainFolder(dir)).toEqual([]);
  });

  test('leaves a space of the same name alone', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'main-folder-')), 'main');
    await mkdir(join(dir, 'spaces/habits'), { recursive: true });
    await writeFile(join(dir, 'spaces/habits/index.html'), 'theirs');
    expect(await prepareMainFolder(dir)).not.toContain('spaces/habits/index.html');
    expect(await readFile(join(dir, 'spaces/habits/index.html'), 'utf-8')).toBe('theirs');
  });

  test('keeps an existing CLAUDE.md from the start', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'main-folder-'));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'CLAUDE.md'), 'already here');
    expect(await prepareMainFolder(dir)).not.toContain('CLAUDE.md');
    expect(await readFile(join(dir, 'CLAUDE.md'), 'utf-8')).toBe('already here');
  });
});
