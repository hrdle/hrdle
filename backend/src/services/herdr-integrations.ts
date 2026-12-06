import {
  AGENT_PROVIDERS,
  type AgentProvider,
  type HerdrIntegrationIssue,
} from '../../../shared/types';
import { getAgentAvailability } from './agent-availability';
import { herdrBin } from './herdr-client';
import {
  applyHermesPaneEnv,
  hermesPaneEnvConfigured,
  hermesProfiles,
  mergePassthrough,
  PANE_ENV_NAMES,
  readPassthrough,
} from './hermes-passthrough';
import { readFileSync } from 'node:fs';
import { backend } from './backend';
import { getRexIntegrationIssues, installRexIntegrations } from './rex/rex-integrations';

export const HERMES_PANE_ENV_TARGET = 'hermes-pane-env';

/**
 * Not a herdr integration, but the same kind of thing and fixed by the same
 * button: Hermes must be told to record the pane a session starts in, or the
 * chat view cannot tell which conversation a Hermes pane holds.
 */
export function hermesPaneEnvIssue(hermesInstalled: boolean): HerdrIntegrationIssue | undefined {
  if (!hermesInstalled || hermesPaneEnvConfigured()) return undefined;
  const profile = hermesProfiles()[0];
  let current: string[] = [];
  try {
    current = (profile && readPassthrough(readFileSync(profile.configPath, 'utf8'))) || [];
  } catch {
    // shown as if empty; the button itself re-reads through hermes
  }
  const { next } = mergePassthrough(current, PANE_ENV_NAMES);
  return {
    agent: 'hermes',
    target: HERMES_PANE_ENV_TARGET,
    state: 'pane-env',
    command: `hermes config set terminal.client_env_passthrough '${JSON.stringify(next)}'`,
  };
}

const CACHE_MS = 60_000;

type LineState =
  | { state: 'outdated'; installed: number; latest: number }
  | { state: 'missing' };

/**
 * `herdr integration status` lines, as far as they are understood:
 * `claude: outdated (v9 < v11) (<path>)` and `pi: not installed (<path>)`.
 * Anything else is passed over, so a reworded line costs a warning rather than
 * raising a false one.
 */
export function parseIntegrationStatus(output: string): Map<string, LineState> {
  const states = new Map<string, LineState>();
  for (const line of output.split('\n')) {
    const outdated = /^([\w-]+): outdated \(v(\d+) < v(\d+)\)/.exec(line);
    if (outdated) {
      states.set(outdated[1], {
        state: 'outdated',
        installed: Number(outdated[2]),
        latest: Number(outdated[3]),
      });
      continue;
    }
    const missing = /^([\w-]+): not installed\b/.exec(line);
    if (missing) states.set(missing[1], { state: 'missing' });
  }
  return states;
}

/**
 * The integrations worth a person's attention: an outdated one, and a missing
 * one for an agent this machine can actually start. A missing integration for
 * an agent that is not installed is not a problem anyone has.
 */
export function integrationIssues(
  states: Map<string, LineState>,
  isInstalled: (agent: AgentProvider) => boolean,
): HerdrIntegrationIssue[] {
  const issues: HerdrIntegrationIssue[] = [];
  for (const agent of Object.keys(AGENT_PROVIDERS) as AgentProvider[]) {
    // herdr names every integration Hrdle runs after the agent's own id.
    const target = agent;
    const state = states.get(target);
    if (!state) continue;
    if (state.state === 'outdated') {
      issues.push({ agent, target, state: 'outdated', installed: state.installed, latest: state.latest });
    } else if (isInstalled(agent)) {
      issues.push({ agent, target, state: 'missing' });
    }
  }
  return issues;
}

let cached: { at: number; value: HerdrIntegrationIssue[] | undefined } | null = null;

/** Undefined when herdr could not be asked: say nothing rather than guess. */
export async function getIntegrationIssues(): Promise<HerdrIntegrationIssue[] | undefined> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  if (backend.kind === 'rex') {
    const value = await getRexIntegrationIssues().catch(() => undefined);
    cached = { at: Date.now(), value };
    return value;
  }
  let value: HerdrIntegrationIssue[] | undefined;
  try {
    const proc = Bun.spawn([herdrBin(), 'integration', 'status'], {
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const [output, exit] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (exit === 0) {
      const { agents } = await getAgentAvailability();
      value = integrationIssues(parseIntegrationStatus(output), (a) => agents[a]?.installed === true);
      const paneEnv = hermesPaneEnvIssue(agents.hermes?.installed === true);
      if (paneEnv) value.push(paneEnv);
    }
  } catch {
    value = undefined;
  }
  cached = { at: Date.now(), value };
  return value;
}

/**
 * Install every integration that currently needs it. The list is read again
 * here rather than taken from the caller, so a stale dashboard cannot make
 * this install anything herdr no longer reports.
 */
export async function installIntegrationIssues(): Promise<{
  installed: string[];
  failed: { target: string; error: string }[];
}> {
  cached = null;
  if (backend.kind === 'rex') {
    const result = await installRexIntegrations();
    cached = null;
    return result;
  }
  const issues = (await getIntegrationIssues()) ?? [];
  const installed: string[] = [];
  const failed: { target: string; error: string }[] = [];
  for (const { target } of issues) {
    if (target === HERMES_PANE_ENV_TARGET) {
      const res = await applyHermesPaneEnv();
      if (res.failed.length === 0) installed.push(target);
      else failed.push({ target, error: res.failed.map((f) => `${f.profile}: ${f.error}`).join('; ') });
      continue;
    }
    const proc = Bun.spawn([herdrBin(), 'integration', 'install', target], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, exit] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exit === 0) installed.push(target);
    else failed.push({ target, error: (err.trim() || out.trim() || `exit ${exit}`).split('\n')[0] });
  }
  cached = null;
  return { installed, failed };
}
