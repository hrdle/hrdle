/**
 * Putting the engine and its model on this machine, and taking them off.
 *
 * Only ever on request: it is 360MB and a program from another project. Both
 * are checked against the digests pinned in `catalog.ts` before anything is
 * run or kept, and the install appears all at once, so one cut short leaves
 * nothing that looks installed.
 */

import { createHash } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm, statfs, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LocalSttStatus } from '../../../../shared/types';
import { getDataDir } from '../../utils/storage';
import { type Download, type LocalSttCatalog, localSttCatalog } from './catalog';
import { readZipEntry } from './zip';

const MANIFEST = 'installed.json';
const ENGINE_FILE = 'speech';
const MODEL_FILE = 'model.gguf';
/** A download that has sent nothing for this long has stalled. */
const STALL_MS = 60_000;

type InstallError = NonNullable<LocalSttStatus['error']>;

class InstallFailure extends Error {
  constructor(
    readonly reason: InstallError,
    message: string,
  ) {
    super(message);
  }
}

export interface Installed {
  engine: string;
  model: string;
  /** The model's name, as a transcription reports it. */
  name: string;
  label: string;
  languages: string[];
}

export class LocalSttInstall {
  private work: { abort: AbortController; done: Promise<void>; received: number } | null = null;
  private error: InstallError | null = null;
  private known: Installed | null | undefined;

  constructor(
    private readonly catalog: LocalSttCatalog | null = localSttCatalog(),
    private readonly root = () => join(getDataDir(), 'local-stt'),
  ) {}

  /** What is installed, read from its own manifest so a newer catalog does not orphan it. */
  async installed(): Promise<Installed | null> {
    if (this.known !== undefined) return this.known;
    const dir = this.root();
    try {
      const manifest = JSON.parse(await readFile(join(dir, MANIFEST), 'utf8')) as Omit<Installed, 'engine' | 'model'>;
      this.known = { ...manifest, engine: join(dir, ENGINE_FILE), model: join(dir, MODEL_FILE) };
    } catch {
      this.known = null;
    }
    return this.known;
  }

  async status(): Promise<LocalSttStatus> {
    if (!this.catalog) return { supported: false, installed: false };
    const { engine, model, installedBytes, memoryBytes } = this.catalog;
    const downloadBytes = engine.bytes + model.bytes;
    return {
      supported: true,
      installed: !!(await this.installed()),
      label: model.label,
      languages: model.languages,
      downloadBytes,
      installedBytes,
      memoryBytes,
      ...(this.work ? { installing: { receivedBytes: this.work.received, totalBytes: downloadBytes } } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Begin, unless it is under way or done. Progress and failure are read from `status`. */
  async start(): Promise<void> {
    if (!this.catalog || this.work || (await this.installed())) return;
    this.error = null;
    const abort = new AbortController();
    const work = { abort, done: Promise.resolve(), received: 0 };
    this.work = work;
    work.done = this.install(this.catalog, abort.signal, (bytes) => {
      work.received += bytes;
    })
      .catch((err) => {
        if (abort.signal.aborted) return;
        this.error = err instanceof InstallFailure ? err.reason : 'failed';
        console.error(`[local-stt] install failed: ${err instanceof Error ? err.message : err}`);
      })
      .finally(() => {
        this.known = undefined;
        this.work = null;
      });
  }

  /** Wait for the install under way, if any. */
  async settled(): Promise<void> {
    await this.work?.done;
  }

  async remove(): Promise<void> {
    this.work?.abort.abort();
    await this.settled();
    this.error = null;
    this.known = undefined;
    await rm(this.root(), { recursive: true, force: true });
    // Left behind when hrdle was stopped in the middle of an install.
    await rm(`${this.root()}.partial`, { recursive: true, force: true });
  }

  private async install(
    catalog: LocalSttCatalog,
    signal: AbortSignal,
    onBytes: (bytes: number) => void,
  ): Promise<void> {
    const dir = this.root();
    const staging = `${dir}.partial`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      const disk = await statfs(staging);
      if (disk.bavail * disk.bsize < catalog.installedBytes + catalog.engine.bytes) {
        throw new InstallFailure('no-space', 'not enough free disk space');
      }
      const zip = join(staging, 'engine.zip');
      await download(catalog.engine, zip, signal, onBytes);
      const engine = join(staging, ENGINE_FILE);
      await writeFile(engine, readZipEntry(await readFile(zip), catalog.engine.program));
      await chmod(engine, 0o755);
      await unlink(zip);
      // Asked before the large download: a processor or a libc too old for it
      // shows here.
      const probe = Bun.spawnSync([engine, '--version'], { stdout: 'ignore', stderr: 'ignore', env: {} });
      if (probe.exitCode !== 0) {
        throw new InstallFailure('cannot-run', `the engine does not run here (${probe.exitCode ?? probe.signalCode})`);
      }
      await download(catalog.model, join(staging, MODEL_FILE), signal, onBytes);
      const { name, label, languages } = catalog.model;
      await writeFile(
        join(staging, MANIFEST),
        `${JSON.stringify({ name, label, languages, engineVersion: catalog.engine.version }, null, 2)}\n`,
      );
      signal.throwIfAborted();
      await rm(dir, { recursive: true, force: true });
      await rename(staging, dir);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
}

async function download(
  { url, bytes, sha256 }: Download,
  path: string,
  signal: AbortSignal,
  onBytes: (bytes: number) => void,
): Promise<void> {
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), STALL_MS);
  const file = await open(path, 'w');
  try {
    const res = await fetch(url, { signal: AbortSignal.any([signal, stalled.signal]) });
    if (!res.ok || !res.body) throw new InstallFailure('download', `${url} answered ${res.status}`);
    const hash = createHash('sha256');
    let received = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(), STALL_MS);
      received += chunk.length;
      if (received > bytes) break;
      hash.update(chunk);
      await file.writeFile(chunk);
      onBytes(chunk.length);
    }
    if (received !== bytes || hash.digest('hex') !== sha256) {
      throw new InstallFailure('corrupt', `${url} is not the file this version expects`);
    }
  } catch (err) {
    if (err instanceof InstallFailure || signal.aborted) throw err;
    throw new InstallFailure('download', `${url}: ${err instanceof Error ? err.message : err}`);
  } finally {
    clearTimeout(timer);
    await file.close();
  }
}
