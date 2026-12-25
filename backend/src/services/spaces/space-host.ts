/**
 * Running spaces: one process per space, started on its first request and
 * reached over a Unix socket, so a space opens no port of its own and code an
 * agent wrote never runs inside hrdle.
 *
 * A space whose files changed since its process started is restarted on the
 * next request, which is what makes "change this screen" take effect without
 * anyone restarting anything.
 */

import type { Subprocess } from 'bun';
import { createHash } from 'node:crypto';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envVar, IDENTITY } from '../../../../shared/identity';
import { tIn } from '../../i18n';
import { getDataDir } from '../../utils/storage';
import { type SpaceBunProgress, type SpaceBunSource, spaceBun } from './space-bun';
import { SPACE_RUNNER_SOURCE, SPACE_RUNTIME } from './space-runner-source';

/** A space's folder name: what its URL carries, so it is kept to a safe set. */
export const SPACE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const READY_TIMEOUT_MS = 60_000;
/** How long a page waits for Bun before it is answered with how far the download is. */
const BUN_WAIT_MS = 1_000;

interface Running {
  proc: Subprocess<'pipe', 'pipe', 'pipe'>;
  socket: string;
  signature: string;
  ready: Promise<void>;
  stderrTail: string[];
}

/** Changes whenever a file the process loaded at start may have changed. */
export async function spaceSignature(dir: string): Promise<string> {
  const names = (await readdir(dir)).filter((n) => /\.(ts|js|sql|json)$/.test(n)).sort();
  const parts = await Promise.all(
    names.map(async (n) => `${n}:${(await stat(join(dir, n))).mtimeMs}`),
  );
  return parts.join('|');
}

/**
 * Only what a space needs to run and to fetch its own packages. hrdle's
 * environment carries its password and API keys, which a space has no business
 * holding.
 */
function spaceEnv(): Record<string, string> {
  // What makes hrdle's own binary act as Bun; Bun itself ignores it.
  const env: Record<string, string> = { BUN_BE_BUN: '1' };
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

function languageOf(request: Request): string {
  return request.headers.get('accept-language')?.toLowerCase().startsWith('ja') ? 'ja' : 'en';
}

/** Reloads itself, so the space takes its place once Bun is there. */
function preparingPage(request: Request, { receivedBytes, totalBytes }: SpaceBunProgress): Response {
  const language = languageOf(request);
  const mb = (bytes: number) => Math.round(bytes / 1_000_000);
  const title = tIn(language, 'spaces.preparing');
  const progress = tIn(language, 'spaces.preparingProgress', { received: mb(receivedBytes), total: mb(totalBytes) });
  return new Response(
    `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="1">
<title>${title}</title>
<div style="font:16px system-ui;margin:2em"><p>${title}</p><p>${progress}</p></div></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  );
}

export class SpaceHost {
  private running = new Map<string, Running>();
  private pending = new Map<string, Promise<Running>>();
  private runnerPath: string | null = null;

  constructor(
    private readonly opts: {
      runtimeDir?: string;
      socketDir?: string;
      bun?: SpaceBunSource;
      bunWaitMs?: number;
    } = {},
  ) {}

  private get socketDir(): string {
    return (
      this.opts.socketDir ??
      // Per server: two servers on one machine (a dev server beside the
      // service) would otherwise bind over each other's sockets.
      join(
        process.env.XDG_RUNTIME_DIR || tmpdir(),
        `${IDENTITY.tmpPrefix}-spaces-${process.env[envVar('PORT')] ?? process.pid}`,
      )
    );
  }

  private async runner(): Promise<string> {
    if (this.runnerPath) return this.runnerPath;
    const dir = this.opts.runtimeDir ?? join(getDataDir(), 'space-runtime');
    await mkdir(dir, { recursive: true });
    const path = join(dir, `runner-${SPACE_RUNTIME}.js`);
    await writeFile(path, SPACE_RUNNER_SOURCE);
    this.runnerPath = path;
    return path;
  }

  private get bun(): SpaceBunSource {
    return this.opts.bun ?? spaceBun;
  }

  /**
   * What to answer while Bun is not there yet, or `null` once it is. A page is
   * shown the download; a page's own API call has no use for one and waits.
   */
  private async awaitBun(request: Request): Promise<Response | null> {
    const ready = this.bun.ensure().then(
      () => null,
      (err: Error) =>
        new Response(`${tIn(languageOf(request), 'spaces.bunFailed')}\n\n${err.message}`, {
          status: 502,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        }),
    );
    const isPage = request.method === 'GET' && request.headers.get('accept')?.includes('text/html');
    if (!isPage) return ready;
    const answer = await Promise.race([ready, Bun.sleep(this.opts.bunWaitMs ?? BUN_WAIT_MS).then(() => 'waiting' as const)]);
    if (answer !== 'waiting') return answer;
    const progress = this.bun.progress();
    return progress ? preparingPage(request, progress) : ready;
  }

  private async start(name: string, dir: string, signature: string): Promise<Running> {
    await mkdir(this.socketDir, { recursive: true, mode: 0o700 });
    // A hash, not the name: a socket path is capped at 104 bytes on macOS,
    // whose temp directory alone is near half of that, and a name may be 64.
    const socket = join(this.socketDir, `${createHash('sha256').update(name).digest('hex').slice(0, 16)}.sock`);
    const proc = Bun.spawn([await this.bun.ensure(), 'run', await this.runner(), dir, socket], {
      cwd: dir,
      env: spaceEnv(),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stderrTail: string[] = [];
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of proc.stderr) {
        for (const line of decoder.decode(chunk).split('\n')) {
          if (!line) continue;
          stderrTail.push(line);
          if (stderrTail.length > 20) stderrTail.shift();
        }
      }
    })();
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('space did not start in time')), READY_TIMEOUT_MS);
      void (async () => {
        const decoder = new TextDecoder();
        let seen = '';
        let isReady = false;
        // Read to the end even once ready, so a chatty space cannot fill the pipe and stall.
        for await (const chunk of proc.stdout) {
          if (isReady) continue;
          seen += decoder.decode(chunk);
          if (seen.includes(`ready ${socket}`)) {
            isReady = true;
            clearTimeout(timer);
            resolve();
          }
        }
        if (isReady) return;
        clearTimeout(timer);
        // stderr is read concurrently; give it a moment to deliver the reason.
        await Bun.sleep(50);
        reject(new Error(`space exited before it was ready${stderrTail.length ? `: ${stderrTail.join('\n')}` : ''}`));
      })();
    });
    const entry: Running = { proc, socket, signature, ready, stderrTail };
    this.running.set(name, entry);
    void proc.exited.then(() => {
      if (this.running.get(name) === entry) this.running.delete(name);
    });
    return entry;
  }

  /** One start at a time per space: a page and its first API call arrive together. */
  private ensure(name: string, dir: string): Promise<Running> {
    const inflight = this.pending.get(name);
    if (inflight) return inflight;
    const next = this.ensureNow(name, dir).finally(() => this.pending.delete(name));
    this.pending.set(name, next);
    return next;
  }

  private async ensureNow(name: string, dir: string): Promise<Running> {
    const signature = await spaceSignature(dir);
    const current = this.running.get(name);
    if (current && current.signature === signature && current.proc.exitCode === null) return current;
    if (current) this.stop(name);
    return this.start(name, dir, signature);
  }

  /** Forward a request to the space, its `/spaces/<name>` prefix already removed from `path`. */
  async fetch(name: string, dir: string, request: Request, path: string): Promise<Response> {
    const notReady = await this.awaitBun(request);
    if (notReady) return notReady;
    const space = await this.ensure(name, dir);
    try {
      await space.ready;
    } catch (err) {
      this.stop(name);
      return new Response(`This space could not start.\n\n${(err as Error).message}`, {
        status: 502,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    const url = new URL(request.url);
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    try {
      return await fetch(`http://space${path}${url.search}`, {
        method: request.method,
        headers: request.headers,
        body: hasBody ? await request.arrayBuffer() : undefined,
        redirect: 'manual',
        unix: space.socket,
      });
    } catch (err) {
      // Ready once, gone since: the same answer as a space that never started.
      this.stop(name);
      const tail = space.stderrTail.length ? `\n\n${space.stderrTail.join('\n')}` : '';
      return new Response(`This space stopped.\n\n${(err as Error).message}${tail}`, {
        status: 502,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  }

  stop(name: string): void {
    const entry = this.running.get(name);
    if (!entry) return;
    this.running.delete(name);
    entry.proc.kill();
  }

  stopAll(): void {
    for (const name of [...this.running.keys()]) this.stop(name);
  }
}

export const spaceHost = new SpaceHost();
process.on('exit', () => spaceHost.stopAll());
