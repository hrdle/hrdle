import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { backend } from '../../services/backend';
import { files } from '../files';

/**
 * The change and git routes take the directory as `?dir=`, and only a live
 * session's directory (or one below it): anything else would let a client
 * point git at any repository on the host.
 */

let repo: string;
let listSessions: ReturnType<typeof spyOn>;
const git = (...args: string[]) => {
  const p = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
};

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'files-dir-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'init');
  writeFileSync(join(repo, 'a.txt'), 'two\n');
  writeFileSync(join(repo, 'new.txt'), 'x\n');
  listSessions = spyOn(backend, 'listSessions').mockResolvedValue([
    { id: 's1', name: 's1', instanceId: 's1', createdAt: '', currentPath: repo },
  ] as never);
});

afterAll(() => {
  listSessions.mockRestore();
  rmSync(repo, { recursive: true, force: true });
});

const q = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params)}`;

describe('the file routes that name a directory', () => {
  test('git-changes lists what changed in a session directory', async () => {
    const res = await files.request(q('/git-changes', { dir: repo }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { branch: string; changes: Array<{ path: string; status: string }> };
    expect(body.branch).toBe('main');
    expect(body.changes).toContainEqual(expect.objectContaining({ path: 'a.txt', status: 'M' }));
    expect(body.changes).toContainEqual(expect.objectContaining({ path: 'new.txt', status: '??' }));
  });

  test('git-diff shows one file\'s diff', async () => {
    const res = await files.request(q('/git-diff', { dir: repo, path: 'a.txt' }));
    expect(res.status).toBe(200);
    const { diff } = (await res.json()) as { diff: string };
    expect(diff).toContain('-one');
    expect(diff).toContain('+two');
  });

  test('a directory no session is in is refused', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'files-other-'));
    try {
      expect((await files.request(q('/git-changes', { dir: elsewhere }))).status).toBe(403);
      expect((await files.request(q('/git-diff', { dir: elsewhere, path: 'a.txt' }))).status).not.toBe(200);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  test('without dir the answer is 400, not a guess', async () => {
    expect((await files.request('/git-changes')).status).toBe(400);
    expect((await files.request(q('/git-diff', { path: 'a.txt' }))).status).toBe(400);
    expect((await files.request('/changes')).status).toBe(400);
  });

  test('the old dir-in-path form is gone', async () => {
    expect((await files.request(`/git-changes/${encodeURIComponent(repo)}`)).status).toBe(404);
  });
});
