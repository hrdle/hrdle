/**
 * Putting the engine and its model on this machine, and taking them off.
 *
 * Only ever on request: it is 390MB and a program from another project. Both
 * are checked against the digests pinned in `catalog.ts` before anything is
 * run or kept, and the install appears all at once, so one cut short leaves
 * nothing that looks installed.
 *
 * Once someone has asked for it, a release that pins another engine or model
 * replaces theirs (`upgrade`): what they asked for was speech on this machine,
 * not the version they happened to get. The old one keeps transcribing until
 * the new one is in place.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, rm, statfs, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { LocalSttStatus } from '../../../../shared/types';
import { getDataDir } from '../../utils/storage';
import { type Download, type LocalSttCatalog, localSttCatalog } from './catalog';
import { readZipEntry } from './zip';

const MANIFEST = 'installed.json';
/**
 * Beside the install rather than in it: that the engine was here outlives its
 * files being deleted by hand, and only `remove` takes it away. Speech meant
 * to stay on this machine fails rather than leaves when the engine has gone
 * (`sttTargets`), and the label is what the failure is reported under.
 */
const KEPT = 'local-stt.kept.json';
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
  engineVersion?: string;
}

export class LocalSttInstall {
  private work: { abort: AbortController; done: Promise<void>; received: number; upgrade: boolean } | null = null;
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
    // Stopped between the two renames of a swap, the old install is put back;
    // stopped after them, it is what is left to delete.
    if (!this.work && existsSync(`${dir}.old`)) {
      if (existsSync(dir)) await rm(`${dir}.old`, { recursive: true, force: true });
      else if (existsSync(join(`${dir}.old`, MANIFEST))) await rename(`${dir}.old`, dir).catch(() => {});
    }
    try {
      const manifest = JSON.parse(await readFile(join(dir, MANIFEST), 'utf8')) as Omit<Installed, 'engine' | 'model'>;
      this.known = { ...manifest, engine: join(dir, ENGINE_FILE), model: join(dir, MODEL_FILE) };
    } catch {
      this.known = null;
    }
    if (this.known && !existsSync(this.keptPath())) {
      const { name, label } = this.known;
      await writeFile(this.keptPath(), JSON.stringify({ name, label })).catch(() => {});
    }
    return this.known;
  }

  /** The engine that was installed here and has not been removed, whether or not its files are still there. */
  async kept(): Promise<{ name: string; label: string } | null> {
    try {
      const { name, label } = JSON.parse(await readFile(this.keptPath(), 'utf8'));
      return typeof name === 'string' && typeof label === 'string' ? { name, label } : null;
    } catch {
      return null;
    }
  }

  private keptPath(): string {
    return join(dirname(this.root()), KEPT);
  }

  async status(): Promise<LocalSttStatus> {
    if (!this.catalog) return { supported: false, installed: false };
    const { engine, model, installedBytes, memoryBytes } = this.catalog;
    const downloadBytes = engine.bytes + model.bytes;
    const installed = await this.installed();
    return {
      supported: true,
      installed: !!installed,
      label: model.label,
      version: installed
        ? { model: installed.name, engine: installed.engineVersion }
        : { model: model.name, engine: engine.version },
      languages: model.languages,
      downloadBytes,
      installedBytes,
      memoryBytes,
      // An upgrade is not shown: the screen's cancel button removes, and the
      // version it would cancel into is the one still working.
      ...(this.work && !this.work.upgrade
        ? { installing: { receivedBytes: this.work.received, totalBytes: downloadBytes } }
        : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Begin, unless it is under way or done. Progress and failure are read from `status`. */
  async start(): Promise<void> {
    if (!this.catalog || this.work || (await this.installed())) return;
    this.begin(this.catalog, false);
  }

  /**
   * Replace an install the catalog no longer pins. Its failure is logged and
   * not reported: the old install still works, and the next start tries again.
   */
  async upgrade(): Promise<void> {
    const installed = await this.installed();
    if (!this.catalog || this.work || !installed) return;
    const { engine, model } = this.catalog;
    if (installed.name === model.name && installed.engineVersion === engine.version) return;
    console.log(
      `[local-stt] replacing ${installed.name} (engine ${installed.engineVersion ?? 'unknown'}) with ${model.name} (engine ${engine.version})`,
    );
    this.begin(this.catalog, true);
  }

  private begin(catalog: LocalSttCatalog, upgrade: boolean): void {
    this.error = null;
    const abort = new AbortController();
    const work = { abort, done: Promise.resolve(), received: 0, upgrade };
    this.work = work;
    work.done = this.install(catalog, abort.signal, (bytes) => {
      work.received += bytes;
    })
      .catch((err) => {
        if (abort.signal.aborted) return;
        if (!upgrade) this.error = err instanceof InstallFailure ? err.reason : 'failed';
        console.error(`[local-stt] ${upgrade ? 'upgrade' : 'install'} failed: ${err instanceof Error ? err.message : err}`);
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
    // First, or a status read in between would put it back as the install.
    await rm(`${this.root()}.old`, { recursive: true, force: true });
    await rm(this.root(), { recursive: true, force: true });
    // Left behind when hrdle was stopped in the middle of an install.
    await rm(`${this.root()}.partial`, { recursive: true, force: true });
    await rm(this.keptPath(), { force: true });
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
      // Moved aside rather than deleted first, so no moment leaves nothing to put back.
      const old = `${dir}.old`;
      await rm(old, { recursive: true, force: true });
      await rename(dir, old).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      });
      await rename(staging, dir);
      await rm(old, { recursive: true, force: true });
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
