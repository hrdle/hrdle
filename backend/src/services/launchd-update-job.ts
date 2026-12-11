import { existsSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { SERVICE } from '../../../shared/identity';

/**
 * Re-registers the macOS daily update job with launchd once the server is up.
 *
 * launchd keeps a code requirement for each job's program, taken when the job
 * is registered. `hrdle update` replaces that program, and re-registers the
 * server's job around the swap, but the update job was registered once by
 * `hrdle setup`: after the first update its next run is refused ("Unable to
 * get updated LWCR", exit 78) without writing a line to its log, and auto
 * update stops for good. Every update restarts the server, so the server is
 * where the job is registered again.
 *
 * The update job may be the process that restarted this server, and booting
 * a job out kills its process, so a running job is waited for.
 */

const RETRY_MS = 60_000;
const MAX_TRIES = 30;

type Run = (args: string[]) => { exitCode: number; stdout: string };

const run: Run = (args) => {
  const result = Bun.spawnSync(args);
  return { exitCode: result.exitCode ?? 1, stdout: result.stdout.toString() };
};

/**
 * The job's own `state` in `launchctl print`, which comes before the nested
 * ones (its sockets and endpoints have a `state` too). Unreadable is not
 * running.
 */
export function jobIsRunning(printOutput: string): boolean {
  return /^\s*state = (.+?)\s*$/m.exec(printOutput)?.[1] === 'running';
}

export interface ReregisterDeps {
  run?: Run;
  plistPath?: string;
  execPath?: string;
  uid?: number;
  setTimer?: (fn: () => void, ms: number) => void;
}

/** One attempt: `true` when done (registered, or nothing to do), `false` to retry. */
export function reregisterUpdateJobOnce(deps: ReregisterDeps = {}): boolean {
  const exec = deps.run ?? run;
  const uid = deps.uid ?? process.getuid?.() ?? 501;
  const plistPath = deps.plistPath ?? join(homedir(), 'Library', 'LaunchAgents', SERVICE.launchdUpdatePlist);
  if (!existsSync(plistPath)) return true;
  // Only the hrdle the job runs: a second one on the same Mac (a dev or test
  // server) would otherwise bounce the installed one's job.
  const execPath = deps.execPath ?? process.execPath;
  if (!readFileSync(plistPath, 'utf8').includes(`<string>${execPath}</string>`)) return true;
  const domain = `gui/${uid}`;
  const printed = exec(['launchctl', 'print', `${domain}/${SERVICE.launchdUpdateLabel}`]);
  if (printed.exitCode === 0 && jobIsRunning(printed.stdout)) return false;
  exec(['launchctl', 'bootout', domain, plistPath]);
  const loaded = exec(['launchctl', 'bootstrap', domain, plistPath]);
  if (loaded.exitCode !== 0) console.warn(`warning: could not re-register ${SERVICE.launchdUpdateLabel} with launchd`);
  return true;
}

export function scheduleUpdateJobReregistration(deps: ReregisterDeps = {}): void {
  if (platform() !== 'darwin') return;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref?.());
  let tries = 0;
  const attempt = () => {
    tries++;
    let done = true;
    try {
      done = reregisterUpdateJobOnce(deps);
    } catch (err) {
      console.warn('warning: re-registering the update job failed:', err);
    }
    if (!done && tries < MAX_TRIES) setTimer(attempt, RETRY_MS);
  };
  setTimer(attempt, RETRY_MS);
}
