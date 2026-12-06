import { userInfo } from 'node:os';
import {
  AGENT_PROVIDER_IDS,
  AGENT_PROVIDERS,
  type AgentAvailabilityResponse,
} from '../../../shared/types';

const PATH_MARKER = '__HRDLE_PATH__';
const SHELL_TIMEOUT_MS = 10_000;
const CACHE_MS = 30_000;

/**
 * The PATH a pane's shell ends up with. herdr types an agent's command into
 * an interactive login shell, and that is where nvm, mise, `~/.local/bin` and
 * the agents' own installers add themselves - the service's own PATH is a
 * different, shorter one, and searching it reports agents missing that start
 * fine in a pane.
 */
/**
 * launchd sets no SHELL, and on macOS Bun's userInfo() answers the shell as
 * the word `unknown`; zsh is what a Mac account has unless it was changed.
 */
export function loginShell(user: string | null | undefined = userInfo().shell, platform: NodeJS.Platform = process.platform): string {
  if (user && user !== 'unknown') return user;
  return platform === 'darwin' ? '/bin/zsh' : '/bin/sh';
}

async function paneShellPath(): Promise<string | null> {
  const shell = process.env.SHELL || loginShell();
  const proc = Bun.spawn([shell, '-lic', `printf '\\n${PATH_MARKER}%s\\n' "$PATH"`], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  });
  // An rc file that waits on something (a prompt, `exec tmux`) must not hold
  // the create dialog open.
  const timer = setTimeout(() => proc.kill(), SHELL_TIMEOUT_MS);
  try {
    return parseShellPath(await new Response(proc.stdout).text());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where a pane's shell would find `command`, for running an agent's own CLI
 * from the service (whose PATH lacks `~/.local/bin` and the like).
 */
export async function agentCommandPath(command: string): Promise<string | null> {
  const path = await paneShellPath().catch(() => null);
  return Bun.which(command, path ? { PATH: path } : undefined);
}

/** The PATH line out of whatever else the rc files printed. */
export function parseShellPath(output: string): string | null {
  const line = output.split('\n').find((l) => l.startsWith(PATH_MARKER));
  const path = line?.slice(PATH_MARKER.length).trim();
  return path ? path : null;
}

/**
 * Looked up as files on the PATH rather than with the shell's `command -v`,
 * which also answers for aliases and functions: `alias pi='pnpm install'` is
 * not pi.
 */
export function findAgents(
  path: string,
  which: (cmd: string, path: string) => string | null = (cmd, p) => Bun.which(cmd, { PATH: p }),
): AgentAvailabilityResponse {
  const agents: AgentAvailabilityResponse['agents'] = {};
  for (const id of AGENT_PROVIDER_IDS) {
    agents[id] = { installed: which(AGENT_PROVIDERS[id].command, path) !== null };
  }
  return { agents };
}

let cached: { at: number; value: AgentAvailabilityResponse } | null = null;
let inFlight: Promise<AgentAvailabilityResponse> | null = null;

/** Never rejects: a check that fails reports every agent as unknown. */
export function getAgentAvailability(): Promise<AgentAvailabilityResponse> {
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
  inFlight ??= paneShellPath()
    .then((path) => {
      if (!path) return { agents: {} };
      const value = findAgents(path);
      cached = { at: Date.now(), value };
      return value;
    })
    .catch((err) => {
      console.warn(`[agent-availability] could not read the pane shell's PATH: ${err}`);
      return { agents: {} };
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
