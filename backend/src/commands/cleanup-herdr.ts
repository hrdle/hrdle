import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { IDENTITY } from '../../../shared/identity';
import { herdrBinaryPath, herdrStopCommand } from './herdr-paths';
import { hermesPaneEnvProfiles, rollbackHermesPaneEnv } from '../services/hermes-passthrough';

/**
 * What the herdr setup left on this machine, taken back once it runs on Rex:
 * herdr's agent integrations, its supervised server, and the herdr pane
 * variables in Hermes's passthrough list. None of them does harm when left,
 * and herdr may be wanted back, so this only lists them unless `--apply` is
 * given. herdr itself, `~/.config/herdr` and its `session.json` stay.
 *
 * Delete this file and its CLI verb a month after the release that switches
 * to Rex.
 */

export interface CleanupStep {
  label: string;
  run: () => Promise<string | undefined>;
}

type Exec = (argv: string[]) => { ok: boolean; out: string };

const exec: Exec = (argv) => {
  const r = Bun.spawnSync(argv, { stdout: 'pipe', stderr: 'pipe' });
  return { ok: r.exitCode === 0, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() };
};

/** Loaded, or not disabled: it is running or will start at the next login. */
function launchdServiceLive(domain: string, run: Exec): boolean {
  if (run(['launchctl', 'print', `${domain}/com.herdr.server`]).ok) return true;
  return !/"com\.herdr\.server" => (?:disabled|true)/.test(run(['launchctl', 'print-disabled', domain]).out);
}

function systemdServiceLive(run: Exec): boolean {
  const word = (argv: string[]) => run(argv).out.split('\n')[0]?.trim();
  return (
    word(['systemctl', '--user', 'is-active', 'herdr.service']) === 'active' ||
    word(['systemctl', '--user', 'is-enabled', 'herdr.service']) === 'enabled'
  );
}

/** The agents `herdr integration status` reports as installed, current or not. */
export function installedIntegrations(status: string): string[] {
  const agents: string[] = [];
  for (const line of status.split('\n')) {
    const m = /^([a-z0-9_-]+):\s+(.*)$/.exec(line.trim());
    if (m && !m[2].startsWith('not installed')) agents.push(m[1]);
  }
  return agents;
}

export async function planHerdrCleanup(
  opts: { home?: string; platform?: NodeJS.Platform; herdr?: string | null; hermesProfiles?: string[]; exec?: Exec } = {},
): Promise<CleanupStep[]> {
  const home = opts.home ?? homedir();
  const platform = opts.platform ?? process.platform;
  const herdr = opts.herdr === undefined ? herdrBinaryPath() : opts.herdr;
  const run = opts.exec ?? exec;
  const must = (argv: string[]) => {
    const r = run(argv);
    if (!r.ok) throw new Error(`${argv.join(' ')}: ${r.out || 'failed'}`);
    return r.out || undefined;
  };
  const steps: CleanupStep[] = [];

  if (herdr) {
    const status = run([herdr, 'integration', 'status']);
    for (const agent of status.ok ? installedIntegrations(status.out) : []) {
      steps.push({ label: `herdr integration uninstall ${agent}`, run: async () => must([herdr, 'integration', 'uninstall', agent]) });
    }
  }

  // The unit and the plist stay, so herdr can be started again by hand - and
  // so their presence alone says nothing about whether this step is still due.
  if (platform === 'darwin') {
    const plist = path.join(home, 'Library', 'LaunchAgents', 'com.herdr.server.plist');
    const domain = `gui/${process.getuid?.() ?? 501}`;
    if (existsSync(plist) && launchdServiceLive(domain, run)) {
      steps.push({
        label: `stop the herdr server and keep it from starting at login (${plist} stays)`,
        run: async () => {
          // bootout fails when it is not loaded, which is the state wanted.
          run(['launchctl', 'bootout', domain, plist]);
          return must(['launchctl', 'disable', `${domain}/com.herdr.server`]);
        },
      });
    }
  } else {
    const unit = path.join(home, '.config', 'systemd', 'user', 'herdr.service');
    if (existsSync(unit) && systemdServiceLive(run)) {
      steps.push({
        label: `stop the herdr server and keep it from starting at boot (${unit} stays)`,
        run: async () => must(['systemctl', '--user', 'disable', '--now', 'herdr.service']),
      });
    }
  }

  const profiles = opts.hermesProfiles ?? (await hermesPaneEnvProfiles());
  if (profiles.length > 0) {
    steps.push({
      label: `take HERDR_* out of Hermes's terminal.client_env_passthrough (profiles: ${profiles.join(', ')})`,
      run: async () => {
        const r = await rollbackHermesPaneEnv();
        if (r.failed.length > 0) throw new Error(r.failed.map((f) => `${f.profile}: ${f.error}`).join('; '));
        return undefined;
      },
    });
  }
  return steps;
}

// The plan runs `herdr integration status`, too slow for every dashboard poll,
// and what it finds changes only when someone runs the cleanup.
const LEFTOVERS_TTL_MS = 10 * 60_000;
let leftovers: { at: number; labels: string[] } | null = null;

export async function herdrLeftovers(): Promise<string[] | undefined> {
  if (!leftovers || Date.now() - leftovers.at > LEFTOVERS_TTL_MS) {
    leftovers = { at: Date.now(), labels: (await planHerdrCleanup()).map((s) => s.label) };
  }
  return leftovers.labels.length > 0 ? leftovers.labels : undefined;
}

export async function runCleanupHerdr(opts: { apply: boolean; force?: boolean }): Promise<void> {
  // Stopping herdr ends every agent still running in it; what has not come
  // across to Rex yet would lose its running work.
  if (opts.apply && !opts.force) {
    const { herdrWorkspacesNotOnRex } = await import('./migrate-rex');
    const left = await herdrWorkspacesNotOnRex().catch(() => []);
    if (left.length > 0) {
      console.error(`error: ${left.length} herdr workspace(s) are not on Rex yet: ${left.join(', ')}`);
      console.error(`Move them first: ${herdrStopCommand()}, then ${IDENTITY.binaryName} migrate-rex --apply.`);
      console.error('Or run again with --force to clean up anyway.');
      process.exitCode = 1;
      return;
    }
  }
  const steps = await planHerdrCleanup();
  if (steps.length === 0) {
    console.log('Nothing of herdr is left to clean up.');
    return;
  }
  if (!opts.apply) {
    console.log('These would be done:');
    for (const s of steps) console.log(`  - ${s.label}`);
    console.log('\nherdr itself, ~/.config/herdr and its session.json are kept.');
    console.log('Nothing was changed. Run again with --apply to do them.');
    return;
  }
  let failed = 0;
  for (const s of steps) {
    try {
      await s.run();
      console.log(`done: ${s.label}`);
    } catch (err) {
      failed++;
      console.error(`error: ${s.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}
