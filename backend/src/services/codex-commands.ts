import type { SlashCommand } from './slash-commands';
import { agentCommandPath } from './agent-availability';

/**
 * Codex's commands and skills for the chat view's palette.
 *
 * Codex prints no list of its slash commands, and its app server has no method
 * for them, so the built-ins are written down here, as Codex 0.177.4's own `/`
 * popup lists them, and only those the chat can carry through: commands that
 * do their work at once, and pickers and overlays whose screen
 * `codex-panel.ts` reads and the arrow keys, Enter and Esc drive. Left out
 * are `/diff` (a pane beside the conversation), screens driven by other keys
 * (`/experimental` toggles with space), and `/recap`, whose answer is a
 * terminal cell that never reaches the transcript.
 *
 * Codex has no user-defined slash commands any more (`~/.codex/prompts` is not
 * read; `/presets` keeps numbered shortcut slots). What a person adds is a
 * skill, mentioned as `$name`, so skills carry that sigil. They are asked of
 * Codex itself, through `codex app-server`'s `skills/list` for the pane's
 * directory, since that is what knows the user's, the repository's, the
 * plugins' and its own system skills.
 */
export const CODEX_BUILTINS: readonly SlashCommand[] = [
  { name: 'model', description: 'choose what model and reasoning effort to use', kind: 'command', scope: 'user' },
  { name: 'permissions', description: 'choose what Codex is allowed to do', kind: 'command', scope: 'user' },
  { name: 'review', description: 'review my current changes and find issues', kind: 'command', scope: 'user' },
  { name: 'status', description: 'show current session configuration and token usage', kind: 'command', scope: 'user' },
  { name: 'usage', description: 'view account usage or use a usage limit reset', kind: 'command', scope: 'user' },
  { name: 'new', description: 'start a new chat during a conversation', kind: 'command', scope: 'user' },
  { name: 'compact', description: 'summarize conversation to prevent hitting the context limit', kind: 'command', scope: 'user' },
  { name: 'plan', description: 'switch to Plan mode', kind: 'command', scope: 'user' },
  { name: 'goal', description: 'set or view the goal for a long-running task', kind: 'command', scope: 'user' },
  { name: 'rename', description: 'rename the current thread', kind: 'command', scope: 'user' },
  { name: 'init', description: 'create an AGENTS.md file with instructions for Codex', kind: 'command', scope: 'user' },
  { name: 'fork', description: 'fork the current chat', kind: 'command', scope: 'user' },
  { name: 'stop', description: 'stop all background terminals', kind: 'command', scope: 'user' },
  { name: 'clear', description: 'clear the terminal and start a new chat', kind: 'command', scope: 'user' },
];

const TIMEOUT_MS = 30_000;
const CACHE_MS = 5 * 60_000;
const DESCRIPTION_MAX = 200;

interface SkillMetadata {
  name?: unknown;
  description?: unknown;
  shortDescription?: unknown;
  interface?: { shortDescription?: unknown } | null;
  enabled?: unknown;
}
interface SkillsListResult {
  data?: Array<{ skills?: SkillMetadata[] }>;
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const t = value.trim();
  if (!t) return undefined;
  return t.length > DESCRIPTION_MAX ? `${t.slice(0, DESCRIPTION_MAX - 1)}…` : t;
}

/** Enabled skills, each name once (a user skill shadows a system one of the same name). */
export function skillsFromList(result: SkillsListResult): SlashCommand[] {
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const entry of result.data ?? []) {
    for (const skill of entry.skills ?? []) {
      if (typeof skill.name !== 'string' || !skill.name || skill.enabled === false) continue;
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      out.push({
        name: skill.name,
        description: text(skill.interface?.shortDescription) ?? text(skill.shortDescription) ?? text(skill.description),
        kind: 'skill',
        scope: 'user',
        sigil: '$',
      });
    }
  }
  return out;
}

/** One `skills/list` over a short-lived `codex app-server` on stdio. */
async function readSkills(bin: string, cwd: string): Promise<SkillsListResult | null> {
  const proc = Bun.spawn([bin, 'app-server'], {
    cwd,
    env: process.env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
  try {
    const send = (msg: object) => proc.stdin.write(`${JSON.stringify(msg)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'hrdle', version: '0' } } });
    send({ jsonrpc: '2.0', method: 'initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'skills/list', params: { cwds: [cwd] } });
    await proc.stdin.flush();

    const decoder = new TextDecoder();
    let buffered = '';
    for await (const chunk of proc.stdout) {
      buffered += decoder.decode(chunk, { stream: true });
      let nl = buffered.indexOf('\n');
      while (nl >= 0) {
        const line = buffered.slice(0, nl);
        buffered = buffered.slice(nl + 1);
        nl = buffered.indexOf('\n');
        let msg: { id?: unknown; result?: unknown; error?: unknown };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== 2) continue;
        return msg.error ? null : ((msg.result ?? null) as SkillsListResult | null);
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
    proc.kill();
  }
}

const cache = new Map<string, { at: number; value: SlashCommand[] }>();

export async function codexSlashCommands(cwd: string | null): Promise<SlashCommand[]> {
  const key = cwd ?? '';
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let skills: SlashCommand[] = [];
  try {
    const bin = await agentCommandPath('codex');
    if (bin && cwd) {
      const result = await readSkills(bin, cwd);
      if (result) skills = skillsFromList(result);
    }
  } catch (error) {
    console.warn('[codex] could not read its skills:', error instanceof Error ? error.message : error);
  }
  const value = [...CODEX_BUILTINS, ...skills];
  cache.set(key, { at: Date.now(), value });
  return value;
}
