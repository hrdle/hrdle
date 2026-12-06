import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { RexVersionStatus } from '../../../../shared/types';
import { agentCommandPath } from '../agent-availability';
import { rexClient } from './rex-client';

/**
 * The Rex server's version next to the newest one on its channel, and the
 * installed binary's when it differs from the server's: a server keeps running
 * the version it started with, so an update shows up as that difference until
 * the server is restarted.
 */

const RELEASES_URL = 'https://blob.superlogical.com/api/releases/rex';
const TTL_MS = 6 * 60 * 60 * 1000;
const BACKOFF_MS = 30 * 60 * 1000;
const MAC_CLI = '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex';

/** Package versions write a prerelease as `1.2.0~preview.3`; the binary as `1.2.0-preview.3`. */
export function rexChannel(version: string): 'stable' | 'preview' | 'snapshot' {
  if (/preview/.test(version)) return 'preview';
  if (/alpha|snapshot/.test(version)) return 'snapshot';
  return 'stable';
}

function parts(version: string): { core: number[]; pre: string } {
  const m = /^v?(\d+(?:\.\d+)*)(?:[-~+](.*))?$/.exec(version.trim());
  if (!m) return { core: [], pre: version };
  return { core: m[1].split('.').map(Number), pre: m[2] ?? '' };
}

/** Whether `a` is newer than `b`. A prerelease sorts below its release and by its number among its own. */
export function isNewerRex(a: string, b: string): boolean {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  if (x.pre === y.pre) return false;
  if (!x.pre) return true;
  if (!y.pre) return false;
  const nx = Number(/(\d+)$/.exec(x.pre)?.[1] ?? Number.NaN);
  const ny = Number(/(\d+)$/.exec(y.pre)?.[1] ?? Number.NaN);
  return Number.isFinite(nx) && Number.isFinite(ny) ? nx > ny : x.pre > y.pre;
}

export type RexInstall = 'user' | 'package' | 'app' | 'other';

/** How this machine's rex was installed, which decides how it is updated. */
export function rexInstallKind(bin: string, home = homedir()): RexInstall {
  if (bin === MAC_CLI) return 'app';
  if (bin === path.join(home, '.local', 'bin', 'rex')) return 'user';
  if (bin === '/usr/bin/rex') return 'package';
  return 'other';
}

async function installedRex(): Promise<{ path: string; version?: string } | undefined> {
  const candidates = [
    await agentCommandPath('rex').catch(() => null),
    path.join(homedir(), '.local', 'bin', 'rex'),
    '/usr/local/bin/rex',
    MAC_CLI,
  ];
  const bin = candidates.find((c): c is string => !!c && existsSync(c));
  if (!bin) return undefined;
  try {
    const proc = Bun.spawn([bin, '--autostart=false', 'version'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' });
    const out = await new Response(proc.stdout).text();
    return { path: bin, version: /^rex\s+(\S+)/m.exec(out)?.[1] };
  } catch {
    return { path: bin };
  }
}

/** The user unit `rex server install` writes; the update restarts the server through it. */
function systemdUnit(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return Bun.spawnSync(['systemctl', '--user', 'cat', 'rex.service'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
  } catch {
    return false;
  }
}

class RexVersionService {
  private latest = new Map<string, { at: number; version?: string }>();
  private binary: { at: number; value?: { path: string; version?: string }; unit: boolean } | null = null;

  private async readLatest(channel: string): Promise<string | undefined> {
    const hit = this.latest.get(channel);
    if (hit && Date.now() - hit.at < (hit.version ? TTL_MS : BACKOFF_MS)) return hit.version;
    let version: string | undefined;
    try {
      const res = await fetch(`${RELEASES_URL}/${channel}`, { signal: AbortSignal.timeout(10_000) });
      if (res.ok) version = ((await res.json()) as { version?: unknown }).version as string | undefined;
      if (typeof version !== 'string') version = undefined;
    } catch {
      version = undefined;
    }
    this.latest.set(channel, { at: Date.now(), version });
    return version;
  }

  private async readBinary(): Promise<{ value?: { path: string; version?: string }; unit: boolean }> {
    if (this.binary && Date.now() - this.binary.at < 60_000) return this.binary;
    this.binary = { at: Date.now(), value: await installedRex(), unit: systemdUnit() };
    return this.binary;
  }

  /** Forget what was read, after an update changed it. */
  invalidate(): void {
    this.binary = null;
  }

  /** Never throws; a server that cannot be asked reports nothing. */
  async getStatus(): Promise<RexVersionStatus | undefined> {
    let serverVersion: string | undefined;
    try {
      serverVersion = (await rexClient.call<{ rex_version?: string }>('server.version')).rex_version;
    } catch {
      return undefined;
    }
    if (!serverVersion) return undefined;
    const [latestVersion, binary] = await Promise.all([this.readLatest(rexChannel(serverVersion)), this.readBinary()]);
    const installed = binary.value?.version;
    const newest = installed && isNewerRex(installed, serverVersion) ? installed : serverVersion;
    const install = binary.value ? rexInstallKind(binary.value.path) : 'other';
    const updateAvailable = latestVersion ? isNewerRex(latestVersion, newest) : undefined;
    const restartNeeded = newest !== serverVersion;
    return {
      serverVersion,
      binaryVersion: installed && installed !== serverVersion ? installed : undefined,
      latestVersion,
      updateAvailable,
      restartNeeded,
      install,
      // Rex's installer updates only an install it made for the account; a
      // package is the system's to update, and the Mac app updates itself.
      canApply: binary.unit && (install === 'user' || (restartNeeded && !updateAvailable)),
    };
  }
}

export const rexVersionService = new RexVersionService();
