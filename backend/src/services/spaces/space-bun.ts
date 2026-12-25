/**
 * The Bun that spaces run on.
 *
 * Under `bun run`, and in a binary that carries Bun's command line, it is
 * hrdle's own program. A binary compiled ahead of time carries none, so there a
 * Bun of its own is fetched from its publisher the first time a space is
 * opened, checked against the digest pinned here, and kept in the data
 * directory.
 */

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { type Download, downloadPinned } from '../../utils/pinned-download';
import { getDataDir } from '../../utils/storage';
import { extractZipEntry } from '../../utils/zip';

/** Set by `scripts/build.sh`. */
declare const BUILT_AOT: boolean | undefined;

/** The release `.bun-version` names; a test holds the two together. */
export const SPACE_BUN_VERSION = '1.5.0';

type BunDownload = Download & { /** The program's name inside the zip. */ program: string };

function release(name: string, bytes: number, sha256: string): BunDownload {
  return {
    url: `https://github.com/oven-sh/bun/releases/download/bun-v${SPACE_BUN_VERSION}/${name}.zip`,
    program: `${name}/bun`,
    bytes,
    sha256,
  };
}

/** Per `platform-arch`, from that release's SHASUMS256.txt. */
export const SPACE_BUN_DOWNLOADS: Record<string, BunDownload> = {
  'linux-x64': release('bun-linux-x64', 79_855_488, 'a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e'),
  'linux-arm64': release('bun-linux-aarch64', 76_281_633, '24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159'),
  'darwin-x64': release('bun-darwin-x64', 72_715_881, '02fc11bf84ae4fc0ff8b63e744f4e25599a277109e144f65b0e2f491bc9e29d5'),
  'darwin-arm64': release('bun-darwin-aarch64', 67_869_248, 'f194c2c97c18cf3b1e55b5be86bcc6f31d8fb614e196da266986df44027e6e67'),
};

/** A failure is told to whoever asks this soon after it, and the next to ask starts over. */
const FAILURE_KEPT_MS = 5_000;

export interface SpaceBunProgress {
  receivedBytes: number;
  totalBytes: number;
}

export interface SpaceBunSource {
  /** The program to run spaces with, fetching it first if this machine has none. */
  ensure(): Promise<string>;
  progress(): SpaceBunProgress | null;
}

export class SpaceBun implements SpaceBunSource {
  private pending: Promise<string> | null = null;
  private received = 0;
  private failure: { error: Error; at: number } | null = null;

  constructor(
    private readonly download: BunDownload | undefined = SPACE_BUN_DOWNLOADS[`${process.platform}-${process.arch}`],
    private readonly root = () => join(getDataDir(), 'space-runtime'),
    private readonly version = SPACE_BUN_VERSION,
    private readonly now = () => Date.now(),
  ) {}

  path(): string {
    return join(this.root(), `bun-${this.version}`);
  }

  progress(): SpaceBunProgress | null {
    if (!this.pending || !this.download) return null;
    return { receivedBytes: this.received, totalBytes: this.download.bytes };
  }

  async ensure(): Promise<string> {
    if (this.pending) return this.pending;
    if (existsSync(this.path())) return this.path();
    if (this.failure && this.now() - this.failure.at < FAILURE_KEPT_MS) throw this.failure.error;
    this.failure = null;
    this.received = 0;
    this.pending = this.install()
      .catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        console.error(`spaces: could not install Bun ${this.version}: ${error.message}`);
        this.failure = { error, at: this.now() };
        throw error;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  private async install(): Promise<string> {
    if (!this.download) throw new Error(`no Bun is published for ${process.platform}-${process.arch}`);
    const path = this.path();
    await mkdir(this.root(), { recursive: true });
    const partial = `${path}.partial.${process.pid}.${randomBytes(4).toString('hex')}`;
    const zip = `${partial}.zip`;
    try {
      await downloadPinned(this.download, zip, {
        onBytes: (bytes) => {
          this.received += bytes;
        },
      });
      await extractZipEntry(zip, this.download.program, partial);
      await chmod(partial, 0o755);
      // A libc or a processor too old for it shows here, and not as a space that will not start.
      const probe = Bun.spawnSync([partial, '--version'], { stdout: 'pipe', stderr: 'pipe', env: {} });
      if (probe.stdout.toString().trim() !== this.version) {
        const why = probe.stderr.toString().trim() || `exit ${probe.exitCode ?? probe.signalCode}`;
        throw new Error(`Bun ${this.version} does not run on this machine: ${why}`);
      }
      await rename(partial, path);
    } finally {
      await rm(zip, { force: true });
      await rm(partial, { force: true });
    }
    console.log(`spaces: Bun ${this.version} stored at ${path}`);
    await this.removeOthers(`bun-${this.version}`);
    return path;
  }

  /** An earlier version, or what a download cut short by a restart left. */
  private async removeOthers(keep: string): Promise<void> {
    const names = await readdir(this.root()).catch(() => [] as string[]);
    for (const name of names) {
      if (name !== keep && name.startsWith('bun-')) await unlink(join(this.root(), name)).catch(() => {});
    }
  }
}

const ownProgram: SpaceBunSource = {
  ensure: async () => process.execPath,
  progress: () => null,
};

export const spaceBun: SpaceBunSource =
  typeof BUILT_AOT !== 'undefined' && BUILT_AOT ? new SpaceBun() : ownProgram;
