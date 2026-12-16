import { chmod, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import type { AgentIntegrationIssue } from '../../../../shared/types';
import { agentCommandPath, getAgentAvailability } from '../agent-availability';
import { getDataDir, rewriteUserFile } from '../../utils/storage';
import { rexClient } from './rex-client';

/**
 * What lets Rex, and so hrdle, tell which conversation each pane holds, for
 * the agents that do not say so themselves. Each one reports its own resume
 * command to its terminal (OSC 7577); Rex records it, restarts the agent with
 * it after a restart, and hrdle reads the conversation id out of it. Nothing
 * here matches by directory: two panes in one directory are common.
 *
 * - Codex: nothing to install. From 0.176 it reports itself, and it takes
 *   `OSC7577_TOKEN` out of its own environment, so no hook of its could.
 * - Grok: a SessionStart hook runs the script below.
 * - OpenCode: a TUI plugin. Its server can be shared by every pane, so only the
 *   TUI knows its own terminal.
 * - Antigravity CLI: a plugin of its own, whose hooks run the script below.
 * - Rex: trust rules, so a restart runs the reported command by itself.
 *
 * Claude Code (Rex's own hook), pi and Sakana Code report without any of this.
 * Outside a Rex pane there is no `OSC7577_TOKEN`, and all of it does nothing.
 */

export const HOOK_FILE = 'rex-resume-hook.sh';

export const HOOK_SCRIPT = `#!/bin/sh
# Reports the agent's resume command to Rex (OSC 7577).
# usage: ${HOOK_FILE} <agent>   (hook JSON on stdin)
[ "$1" != antigravity ] || echo '{}'
[ -n "\${OSC7577_TOKEN:-}" ] || exit 0
input=$(cat)
id=$(printf '%s' "$input" | sed -n 's/.*"session_id" *: *"\\([^"]*\\)".*/\\1/p')
[ -n "$id" ] || id=$(printf '%s' "$input" | sed -n 's/.*"sessionId" *: *"\\([^"]*\\)".*/\\1/p')
dir=$PWD
if [ "$1" = antigravity ]; then
  line=$(printf '%s' "$input" | tr -d '\\n')
  # A subagent's hook names its own conversation beside the one it belongs to.
  id=$(printf '%s' "$line" | sed -n 's/.*"rootConversationId" *: *"\\([0-9a-f-]*\\)".*/\\1/p')
  # Antigravity runs a plugin's hooks in the plugin's own directory. A path with
  # an escape in it is asked of the process instead.
  at=$(printf '%s' "$line" | sed -n 's/.*"cwd" *: *"\\([^"\\\\]*\\)".*/\\1/p')
  [ -n "$at" ] || at=$(readlink "/proc/$PPID/cwd" 2>/dev/null)
  dir=\${at:-$PWD}
fi
[ -n "$id" ] || exit 0
case "$1" in
  grok) set -- grok --resume "$id" ;;
  antigravity) set -- agy --conversation "$id" ;;
  *) exit 0 ;;
esac
# A hook has no terminal of its own: the nearest ancestor with one is the agent,
# and its terminal is where Rex reads the report from.
p=$PPID; tty=""
while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
  t=$(ps -o tty= -p "$p" 2>/dev/null | tr -d ' ')
  case "$t" in ""|"?"|"??") p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ') ;; *) tty="/dev/$t"; break ;; esac
done
[ -n "$tty" ] || exit 0
pid=$(ps -o tpgid= -p "$p" 2>/dev/null | tr -d ' ')
[ -n "$pid" ] && [ "$pid" -gt 0 ] 2>/dev/null || exit 0
# An agy that another agent runs is not what the pane holds.
[ "$1" != agy ] || [ "$(ps -o pgid= -p "$PPID" 2>/dev/null | tr -d ' ')" = "$pid" ] || exit 0
b64() { printf '%s' "$1" | base64 | tr -d '\\n'; }
argv=""; for a in "$@"; do argv="\${argv:+$argv,}$(b64 "$a")"; done
body="pid=$pid:time=$(date +%s):argv=$argv:cwd=$(b64 "$dir")"
if command -v sha256sum >/dev/null 2>&1; then mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | sha256sum | cut -c1-64)
else mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | shasum -a 256 | cut -c1-64); fi
printf '\\033]7577;%s:mac=%s\\033\\\\' "$body" "$mac" > "$tty" 2>/dev/null
exit 0
`;

export const OPENCODE_PLUGIN = `// Installed by hrdle. Reports the conversation this OpenCode TUI shows to Rex
// (OSC 7577). Outside a Rex pane there is no token, and this does nothing.
import { createHash } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";

const b64 = (s) => Buffer.from(s).toString("base64");

function report(sessionID) {
  const token = process.env.OSC7577_TOKEN;
  const argv = ["opencode", "--session", sessionID].map(b64).join(",");
  const body = \`pid=\${process.pid}:time=\${Math.floor(Date.now() / 1000)}:argv=\${argv}:cwd=\${b64(process.cwd())}\`;
  const mac = createHash("sha256").update(\`\${body}:\${token}\`).digest("hex");
  let fd;
  try {
    fd = openSync("/dev/tty", "w");
    writeSync(fd, \`\\x1b]7577;\${body}:mac=\${mac}\\x1b\\\\\`);
  } catch {
    // no terminal to report to
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// A subagent's session is a turn of its parent, not one to resume.
function rootOf(id, get) {
  const seen = new Set();
  while (typeof id === "string" && !seen.has(id)) {
    seen.add(id);
    const session = get(id);
    if (!session?.parentID) return id;
    id = session.parentID;
  }
}

// The TUI says which conversation it shows only through its route.
function watch(shown) {
  let reported;
  const timer = setInterval(() => {
    const id = shown();
    if (!id || id === reported) return;
    reported = id;
    report(id);
  }, 500);
  timer.unref?.();
  return () => clearInterval(timer);
}

function setup(api) {
  if (!process.env.OSC7577_TOKEN) return;
  return watch(() => {
    const r = api.ui.router.current();
    return r?.type === "session" ? rootOf(r.sessionID, (id) => api.data.session.get(id)) : undefined;
  });
}

export default { id: "hrdle.rex-resume", setup };
`;

const OPENCODE_DIR = 'hrdle-rex-resume';

/** The plugin's name, and its hooks'. */
export const ANTIGRAVITY_PLUGIN = 'hrdle-rex';

function antigravityPluginDir(home: string): string {
  return path.join(home, '.gemini', 'config', 'plugins', ANTIGRAVITY_PLUGIN);
}

/**
 * A plugin leaves the person's own hooks file alone. `SessionStart` runs only
 * at the first prompt of a new conversation; one resumed, forked or switched to
 * runs `PreInvocation`, which comes before every request to the model.
 */
export function antigravityPluginFiles(command: string): Record<string, string> {
  const hooks = [{ type: 'command', command }];
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  return {
    'plugin.json': json({
      name: ANTIGRAVITY_PLUGIN,
      version: '1.0.0',
      description: `Tells Rex, and so ${IDENTITY.productName}, which conversation a pane holds`,
    }),
    'hooks.json': json({ [ANTIGRAVITY_PLUGIN]: { SessionStart: hooks, PreInvocation: hooks } }),
  };
}

/**
 * hrdle starts Codex with `--no-daemon` (`agentCommand` in backend/rex.ts) and
 * Codex keeps the flag in the command it reports, which Rex's own rule for
 * Codex does not trust. A resumed Codex reports itself only once it is next
 * spoken to, so Rex reads its command line instead (`detect`): otherwise a
 * second restart before that would lose it. Grok has no rule of Rex's own. An
 * id element is what lets a rule trust a reported command.
 *
 * Sakana Code has none either. It reports itself by its full path, which a rule
 * naming the bare command does not match, and its ids are not UUIDs. The flags
 * are the ones it can be started with: a flag the rule leaves out would make
 * the whole record untrusted. `-C` is kept as typed, because the restart runs
 * in the directory the first launch did; `--last` and `--fork` chose the
 * conversation the report now names.
 *
 * Antigravity CLI has no rule either. Its hooks run only once it is spoken to,
 * so a resumed one is read off its command line until then, as Codex is.
 */
export const REX_TRUST_LUA = [
  'rex.set("resume.trust.codex.flags.--no-daemon", "keep")',
  'rex.set("resume.trust.codex.detect", true)',
  'rex.set("resume.trust.grok", { command = { "grok", "--resume", rex.match.uuid } })',
  'rex.set("resume.trust.antigravity", { command = { "agy", "--conversation", rex.match.uuid }, detect = true })',
  'rex.set("resume.trust.sakana", {',
  '  command = { (os.getenv("HOME") or "") .. "/.sakana/cli/current/sakana", "resume", rex.match.name },',
  '  flags = {',
  '    ["--model"] = { "keep", values = 1 },',
  '    ["--effort"] = { "keep", values = 1 },',
  '    ["--permission-mode"] = { "keep", values = 1 },',
  '    ["-C"] = { "keep", values = 1 },',
  '    ["--cwd"] = { "keep", values = 1 },',
  '    ["--cd"] = { "keep", values = 1 },',
  '    ["--yolo"] = "keep",',
  '    ["--deny-network"] = "keep",',
  '    ["--no-web-search"] = "keep",',
  '    ["--last"] = "drop",',
  '    ["--fork"] = "drop",',
  '  },',
  '})',
].join('\n');

const LUA_BEGIN = '-- hrdle: begin (rewritten by hrdle)';
const LUA_END = '-- hrdle: end';

interface HookCommand {
  type?: string;
  command?: string;
  timeout?: number;
}
interface HooksJson {
  hooks?: Record<string, Array<{ matcher?: string; hooks?: HookCommand[] }>>;
  [key: string]: unknown;
}

/** The SessionStart entry, put in place of any earlier one of ours. */
export function mergeSessionStartHook(content: string | null, command: string): string {
  const parsed: HooksJson = content?.trim() ? (JSON.parse(content) as HooksJson) : {};
  const hooks = parsed.hooks && typeof parsed.hooks === 'object' ? parsed.hooks : {};
  const others = (Array.isArray(hooks.SessionStart) ? hooks.SessionStart : []).filter(
    (e) => !e.hooks?.some((h) => h.command?.includes(HOOK_FILE)),
  );
  hooks.SessionStart = [...others, { hooks: [{ type: 'command', command, timeout: 10 }] }];
  parsed.hooks = hooks;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/** `entry` added to the list under `key` of an OpenCode config, once. */
export function mergePluginList(content: string | null, key: 'plugins', entry: string): string {
  const parsed: Record<string, unknown> = content?.trim() ? JSON.parse(content) : {};
  const list = Array.isArray(parsed[key]) ? (parsed[key] as unknown[]) : [];
  if (!list.includes(entry)) parsed[key] = [...list, entry];
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/** Our block of `init.lua`, rewritten in place; the rest is the person's. */
export function mergeInitLua(content: string | null): string {
  const block = `${LUA_BEGIN}\n${REX_TRUST_LUA}\n${LUA_END}\n`;
  const text = content ?? '';
  const start = text.indexOf(LUA_BEGIN);
  const end = text.indexOf(LUA_END);
  if (start >= 0 && end > start) return text.slice(0, start) + block + text.slice(end + LUA_END.length).replace(/^\n/, '');
  return text ? `${text.replace(/\n*$/, '\n')}\n${block}` : block;
}

/** The SessionStart entries of ours taken out; null when there were none. */
export function stripSessionStartHook(content: string): string | null {
  const parsed = JSON.parse(content) as HooksJson;
  const list = parsed.hooks?.SessionStart;
  if (!Array.isArray(list)) return null;
  const kept = list.filter((e) => !e.hooks?.some((h) => h.command?.includes(HOOK_FILE)));
  if (kept.length === list.length) return null;
  if (kept.length > 0) (parsed.hooks as NonNullable<HooksJson['hooks']>).SessionStart = kept;
  else delete parsed.hooks?.SessionStart;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/** `entry` taken out of the list under `key`; null when it was not there. */
export function stripPluginList(content: string, key: 'plugins', entry: string): string | null {
  const parsed: Record<string, unknown> = JSON.parse(content);
  const list = Array.isArray(parsed[key]) ? (parsed[key] as unknown[]) : [];
  if (!list.includes(entry)) return null;
  parsed[key] = list.filter((e) => e !== entry);
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/** Our block taken out of `init.lua`; null when it was not there. */
export function stripInitLua(content: string): string | null {
  const start = content.indexOf(LUA_BEGIN);
  const end = content.indexOf(LUA_END);
  if (start < 0 || end < start) return null;
  const before = content.slice(0, start).replace(/\n+$/, '\n');
  const after = content.slice(end + LUA_END.length).replace(/^\n/, '');
  return before.trim() || after.trim() ? `${before}${after}` : '';
}

/**
 * Everything installRexIntegrations put on this machine, taken back for
 * `uninstall`. The person's own entries in the same files stay.
 */
export async function removeRexIntegrations(home = homedir(), dataDir = getDataDir()): Promise<{ removed: string[]; failed: string[] }> {
  const removed: string[] = [];
  const failed: string[] = [];
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const edits: Array<[string, (c: string) => string | null]> = [
    // Migration, deleted with withoutLegacyCodexHook.
    [path.join(home, '.codex', 'hooks.json'), stripSessionStartHook],
    [path.join(config, 'opencode', 'cli.json'), (c) => stripPluginList(c, 'plugins', `./${OPENCODE_DIR}`)],
    [path.join(config, 'rex', 'init.lua'), stripInitLua],
  ];
  for (const [file, strip] of edits) {
    const content = await read(file);
    if (content === null) continue;
    try {
      const next = strip(content);
      if (next === null) continue;
      await rewriteUserFile(file, next);
      removed.push(file);
    } catch (err) {
      failed.push(`${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  for (const file of [
    path.join(home, '.grok', 'hooks', 'hrdle-rex.json'),
    path.join(dataDir, HOOK_FILE),
    path.join(config, 'opencode', OPENCODE_DIR),
    antigravityPluginDir(home),
  ]) {
    if (!(await stat(file).catch(() => null))) continue;
    await rm(file, { recursive: true, force: true });
    removed.push(file);
  }
  return { removed, failed };
}

interface Target {
  target: string;
  agent: AgentIntegrationIssue['agent'];
  /** Undefined when this machine has nothing to change for it. */
  plan: () => Promise<Array<{ file: string; content: string; mode?: number }> | undefined>;
  after?: () => Promise<void>;
}

async function read(file: string): Promise<string | null> {
  return readFile(file, 'utf8').catch(() => null);
}

/** Only the files whose content differs. */
async function changed(files: Array<{ file: string; content: string; mode?: number }>) {
  const out = [];
  for (const f of files) if ((await read(f.file)) !== f.content) out.push(f);
  return out.length ? out : undefined;
}

/** `[major, minor]` of an agent's `--version`, or null when it cannot be read. */
async function agentVersion(agent: 'opencode' | 'codex'): Promise<[number, number] | null> {
  try {
    // The service's PATH is shorter than a pane's.
    const bin = await agentCommandPath(agent);
    if (!bin) return null;
    const proc = Bun.spawn([bin, '--version'], { stdout: 'pipe', stderr: 'ignore' });
    const out = await new Response(proc.stdout).text();
    const m = /(\d+)\.(\d+)\.\d+/.exec(out);
    return m ? [Number(m[1]), Number(m[2])] : null;
  } catch {
    return null;
  }
}

/** The first Codex that reports its own conversation to Rex. */
export const CODEX_REPORTS_FROM: [number, number] = [0, 176];

// Migration: an earlier setup put a SessionStart hook for Codex in
// ~/.codex/hooks.json. Delete on 2026-12-20, with its call in the codex target,
// the hooks.json line in removeRexIntegrations and stripSessionStartHook.
async function withoutLegacyCodexHook(file: string) {
  const content = await read(file);
  if (content === null) return [];
  let next: string | null;
  try {
    next = stripSessionStartHook(content);
  } catch {
    return [];
  }
  return next === null ? [] : [{ file, content: next }];
}

export function rexIntegrationTargets(
  home = homedir(),
  dataDir = getDataDir(),
  versionFor: typeof agentVersion = agentVersion,
): Target[] {
  const hookPath = path.join(dataDir, HOOK_FILE);
  const hook = { file: hookPath, content: HOOK_SCRIPT, mode: 0o755 };
  const hookFor = (agent: string, file: string) => async () => {
    let merged: string;
    try {
      merged = mergeSessionStartHook(await read(file), `${hookPath} ${agent}`);
    } catch {
      throw new Error(`${file} is not JSON`);
    }
    return changed([hook, { file, content: merged }]);
  };
  const opencodeDir = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
  const rexInit = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'rex', 'init.lua');
  return [
    {
      target: 'codex',
      agent: 'codex',
      plan: async () => {
        const version = await versionFor('codex');
        if (version === null) throw new Error('could not read the Codex version');
        const [major, minor] = CODEX_REPORTS_FROM;
        if (version[0] < major || (version[0] === major && version[1] < minor)) {
          throw new Error(`Codex ${version.join('.')} does not report its conversation to Rex; update Codex to ${major}.${minor} or later`);
        }
        const files = await withoutLegacyCodexHook(path.join(home, '.codex', 'hooks.json'));
        return files.length ? files : undefined;
      },
    },
    { target: 'grok', agent: 'grok', plan: hookFor('grok', path.join(home, '.grok', 'hooks', 'hrdle-rex.json')) },
    {
      target: 'antigravity',
      agent: 'antigravity',
      plan: () =>
        changed([
          hook,
          ...Object.entries(antigravityPluginFiles(`${hookPath} antigravity`)).map(([file, content]) => ({
            file: path.join(antigravityPluginDir(home), file),
            content,
          })),
        ]),
    },
    {
      target: 'opencode',
      agent: 'opencode',
      plan: async () => {
        const files = [{ file: path.join(opencodeDir, OPENCODE_DIR, 'tui.js'), content: OPENCODE_PLUGIN }];
        // 1.x reports no state to Rex, so on Rex it is not an agent at all.
        const major = (await versionFor('opencode'))?.[0] ?? null;
        if (major === null) throw new Error('could not read the OpenCode version');
        if (major < 2) throw new Error(`OpenCode ${major}.x reports nothing to Rex; update OpenCode to 2 or later`);
        // 2.x reads its TUI plugins from cli.json and creates that file on its
        // first start, from 1.x's tui.json; one made here first would skip that.
        const cli = path.join(opencodeDir, 'cli.json');
        const current = await read(cli);
        if (current === null) throw new Error('start OpenCode once, then try again');
        files.push({ file: cli, content: mergePluginList(current, 'plugins', `./${OPENCODE_DIR}`) });
        return changed(files);
      },
    },
    {
      target: 'rex',
      agent: 'codex',
      plan: async () => changed([{ file: rexInit, content: mergeInitLua(await read(rexInit)) }]),
      after: async () => {
        await rexClient.call('server.config_reload');
      },
    },
  ];
}

async function relevant(targets: Target[]): Promise<Target[]> {
  const { agents } = await getAgentAvailability();
  return targets.filter((t) => t.target === 'rex' || agents[t.agent]?.installed === true);
}

/** The pieces that are missing or differ, as the dashboard lists integrations. */
export async function getRexIntegrationIssues(targets = rexIntegrationTargets()): Promise<AgentIntegrationIssue[]> {
  const issues: AgentIntegrationIssue[] = [];
  for (const t of await relevant(targets)) {
    const plan = await t.plan().catch(() => [{ file: '', content: '' }]);
    if (plan) issues.push({ agent: t.agent, target: t.target, state: 'missing', command: `${IDENTITY.binaryName} setup` });
  }
  return issues;
}

export async function installRexIntegrations(targets = rexIntegrationTargets()): Promise<{
  installed: string[];
  failed: { target: string; error: string }[];
}> {
  const installed: string[] = [];
  const failed: { target: string; error: string }[] = [];
  for (const t of await relevant(targets)) {
    try {
      const plan = await t.plan();
      if (!plan) continue;
      for (const f of plan) {
        await mkdir(path.dirname(f.file), { recursive: true });
        await rewriteUserFile(f.file, f.content);
        if (f.mode) await chmod(f.file, f.mode);
      }
      await t.after?.();
      installed.push(t.target);
    } catch (err) {
      failed.push({ target: t.target, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { installed, failed };
}
