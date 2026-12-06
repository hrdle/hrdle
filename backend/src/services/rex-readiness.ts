import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { RexReadiness } from '../../../shared/types';
import { isRexReady, REX_REQUIRED_FROM } from '../../../shared/rex';
import { agentCommandPath } from './agent-availability';

export { isRexReady, REX_REQUIRED_FROM };

/**
 * Rex's own installer with `--user`: the binary goes to `~/.local/bin`, no
 * sudo, and the script then runs `rex server install` itself where systemd is
 * running, so one command leaves a server that starts at boot.
 */
export const REX_INSTALL_COMMAND = 'curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sh -s -- --user';
export const REX_SERVER_INSTALL_COMMAND = 'rex server install';
/** macOS has no install script: the app carries the server and the CLI. */
export const REX_DOWNLOAD_URL = 'https://www.superlogical.com/rex/download';

const CACHE_MS = 30_000;

/** Where the Rex build dials its server, so the check here asks the same question. */
export function rexSocketPath(env: NodeJS.ProcessEnv = process.env, uid = process.getuid?.() ?? 0): string {
  if (env.REX_SOCKET) return env.REX_SOCKET;
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  return path.join(runtime, 'rex', 'server.sock');
}

export interface RexProbe {
  platform: NodeJS.Platform;
  rexOnPath: boolean;
  appInstalled: boolean;
  socketExists: boolean;
}

export function judgeRex(probe: RexProbe): RexReadiness {
  if (probe.platform === 'darwin') {
    // Where the app keeps its server's socket is not documented, so only the
    // install itself is checked here.
    const installed = probe.rexOnPath || probe.appInstalled;
    return installed ? { installed } : { installed, url: REX_DOWNLOAD_URL };
  }
  if (!probe.rexOnPath) return { installed: false, serverReady: false, command: REX_INSTALL_COMMAND };
  // Without `rex server install` a server exists only while something keeps
  // it alive, and it stops seconds after its last client leaves.
  if (!probe.socketExists) return { installed: true, serverReady: false, command: REX_SERVER_INSTALL_COMMAND };
  return { installed: true, serverReady: true };
}

export async function probeRex(): Promise<RexProbe> {
  const apps = [path.join('/Applications', 'Rex.app'), path.join(homedir(), 'Applications', 'Rex.app')];
  return {
    platform: process.platform,
    rexOnPath: (await agentCommandPath('rex')) !== null,
    appInstalled: process.platform === 'darwin' && apps.some((app) => existsSync(app)),
    socketExists: existsSync(rexSocketPath()),
  };
}

let cached: { at: number; value: RexReadiness } | null = null;
let inFlight: Promise<RexReadiness | undefined> | null = null;

/** Never rejects: a check that fails reports nothing rather than a missing Rex. */
export function getRexReadiness(): Promise<RexReadiness | undefined> {
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
  inFlight ??= probeRex()
    .then((probe) => {
      const value = judgeRex(probe);
      cached = { at: Date.now(), value };
      return value;
    })
    .catch((err) => {
      console.warn(`[rex-readiness] could not check for Rex: ${err}`);
      return undefined;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
