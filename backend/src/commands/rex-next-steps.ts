import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../shared/identity';

/**
 * What is left once `update` has put a machine on the Rex line: the
 * workspaces still in herdr are not moved by it, and the new server shows only
 * Rex's sessions, so someone who updated from a terminal is told here - the
 * dashboard is the only other place that says it. Kept out of update.ts, whose
 * timer path must never touch herdr.
 */
export function rexNextStepsLines(os: NodeJS.Platform, uid: number, home: string): string[] {
  const bin = IDENTITY.binaryName;
  const stop =
    os === 'darwin'
      ? `launchctl bootout gui/${uid} ${home}/Library/LaunchAgents/com.herdr.server.plist; launchctl disable gui/${uid}/com.herdr.server`
      : 'systemctl --user disable --now herdr.service';
  return [
    `${bin} now runs on Rex. The workspaces in herdr have not moved yet. To move them:`,
    `  1. ${stop}`,
    `  2. ${bin} migrate-rex --apply`,
    `  3. ${bin} cleanup-herdr --apply`,
    'Stopping herdr ends the agents running in it; migrate-rex starts each one again on its own conversation.',
  ];
}

/** The lines above, or nothing on a machine herdr never saved workspaces on. */
export function rexNextSteps(home = homedir()): string[] {
  if (!existsSync(join(home, '.config', 'herdr', 'session.json'))) return [];
  return rexNextStepsLines(platform(), process.getuid?.() ?? 501, home);
}
