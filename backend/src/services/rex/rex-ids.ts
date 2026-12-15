import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AgentProvider } from '../../../../shared/types';

/**
 * A pane as the backend addresses it internally: every block call names its
 * session too, so the ref carries both. Sessions, panes and tabs are otherwise
 * addressed by Rex's own ids (`session:<uuid>`, `block:<uuid>`, `window:<uuid>`).
 */
export function paneRefOf(rexSessionId: string, rexBlockId: string): string {
  return `${rexSessionId}|${rexBlockId}`;
}

export function splitPaneRef(ref: string): { sessionId: string; blockId: string } | null {
  const [sessionId, blockId] = ref.split('|');
  return sessionId && blockId ? { sessionId, blockId } : null;
}

/** When a UUIDv7 was made: its first 48 bits are milliseconds since the epoch. */
export function uuidV7Time(rexId: string): Date | null {
  const hex = rexId.replace(/^[a-z]+:/, '').replace(/-/g, '').slice(0, 12);
  if (!/^[0-9a-f]{12}$/.test(hex)) return null;
  return new Date(Number.parseInt(hex, 16));
}

/** The `app` an agent names itself with in its program status (OSC 7501). */
const APP_TO_AGENT: Record<string, AgentProvider> = {
  'claude-code': 'claude',
  claude: 'claude',
  codex: 'codex',
  grok: 'grok',
  opencode: 'opencode',
  pi: 'pi',
  hermes: 'hermes',
  'sakana-code': 'sakana',
};

export function agentOfApp(app: string | undefined): AgentProvider | undefined {
  return app ? APP_TO_AGENT[app] : undefined;
}

/** The program a resume record restarts, by the agent that would run it. */
const PROGRAM_TO_AGENT: Record<string, AgentProvider> = {
  claude: 'claude',
  codex: 'codex',
  grok: 'grok',
  opencode: 'opencode',
  pi: 'pi',
  hermes: 'hermes',
  sakana: 'sakana',
  gemini: 'gemini',
};

export function agentOfProgram(program: string | undefined): AgentProvider | undefined {
  return program ? PROGRAM_TO_AGENT[path.basename(program)] : undefined;
}

/**
 * Gemini CLI names itself in no report, and its process is `node`: what tells
 * it is the script that runs, which is the command's own path.
 */
export function isGeminiProcess(process: { name?: string; script?: string } | undefined): boolean {
  return !!process && [process.name, process.script].some((p) => p && path.basename(p) === 'gemini');
}

/**
 * The state a program status record stands for. Sakana Code ends a turn that
 * failed with `error` and keeps it until the next prompt; that turn is as over
 * as a finished one, and as much waiting to be looked at.
 */
export function stateOfStatus(record: { app?: string; state?: string } | undefined): string | undefined {
  return record?.state === 'error' && agentOfApp(record.app) === 'sakana' ? 'done' : record?.state;
}

const SESSION_FLAGS = new Set(['--resume', '-r', '--session', '-s', 'resume']);

/**
 * The agent's own session id in the command a resume record would run:
 * `claude --resume <id>`, `codex resume <id>`, `grok --resume <id>`,
 * `gemini --resume <id>`, `sakana resume <id> -C <dir>`, `pi --session <dir>/<time>_<id>.jsonl`. Null when the command names none.
 */
export function sessionIdInCommand(command: string[]): string | null {
  // Codex's -s is --sandbox, and its value would read as a session id.
  const codex = path.basename(command[0] ?? '') === 'codex';
  for (let i = 0; i < command.length - 1; i++) {
    if (!SESSION_FLAGS.has(command[i]) || (codex && command[i] === '-s')) continue;
    let value = command[i + 1];
    if (!value || value.startsWith('-')) continue;
    if (value.includes('/')) {
      value = path.basename(value).replace(/\.jsonl$/, '');
      const m = /_([0-9a-f-]{36})$/.exec(value);
      if (m) value = m[1];
    }
    return value;
  }
  return null;
}

/**
 * Claude Code's conversation id for a running process, from the file it keeps
 * for itself at `~/.claude/sessions/<pid>.json`. Its status report carries no
 * id, and this file follows `/clear` where a resume record can lag behind.
 */
export function claudeSessionIdOfPid(pid: number, home = homedir()): string | null {
  try {
    const raw = JSON.parse(readFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), 'utf8'));
    return typeof raw?.sessionId === 'string' ? raw.sessionId : null;
  } catch {
    return null;
  }
}
