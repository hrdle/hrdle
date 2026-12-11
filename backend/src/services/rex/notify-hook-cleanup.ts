import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { HOOK_COMMAND, IDENTITY } from '../../../../shared/identity';
import { notifyCommandFor } from '../notify-command';
import { getDataDir, rewriteUserFile } from '../../utils/storage';

/**
 * Takes the `hrdle notify` hooks out of the agents' configs. On Rex every
 * agent reports its own state and the notification comes from that, so a hook
 * still posting a `Stop` would notify each turn twice.
 *
 * Only what hrdle itself wrote is matched: the running binary's
 * `<path> notify` and the bare `hrdle notify` from the setup instructions.
 * Every file is copied aside before it is rewritten.
 */

type HookEntry = { command?: unknown };
type HookGroup = { hooks?: HookEntry[] };
type HooksFile = { hooks?: Record<string, HookGroup[]> };

export function stripNotifyHooksJson(content: string, commands: ReadonlySet<string>): { content: string; removed: number } {
  const json = JSON.parse(content) as HooksFile;
  if (!json.hooks || typeof json.hooks !== 'object') return { content, removed: 0 };
  let removed = 0;
  for (const [event, groups] of Object.entries(json.hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups
      .map((group) => {
        if (!Array.isArray(group.hooks)) return group;
        const hooks = group.hooks.filter((h) => !(typeof h.command === 'string' && commands.has(h.command.trim())));
        removed += group.hooks.length - hooks.length;
        return { ...group, hooks };
      })
      .filter((group) => !Array.isArray(group.hooks) || group.hooks.length > 0);
    if (kept.length > 0) json.hooks[event] = kept;
    else delete json.hooks[event];
  }
  if (removed === 0) return { content, removed };
  return { content: `${JSON.stringify(json, null, 2)}\n`, removed };
}

/** Removes each `[[hooks]]` table whose `command` is one of ours, line by line, so the rest of the file stays as written. */
export function stripNotifyHooksToml(content: string, commands: ReadonlySet<string>): { content: string; removed: number } {
  const lines = content.split('\n');
  const out: string[] = [];
  let removed = 0;
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim() !== '[[hooks]]') {
      out.push(lines[i++]);
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !lines[end].trim().startsWith('[')) end++;
    const table = lines.slice(i, end);
    const ours = table.some((line) => {
      const m = /^\s*command\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(line);
      return m ? commands.has(m[1].replace(/\\(.)/g, '$1').trim()) : false;
    });
    if (ours) {
      removed++;
      // Comments and blank lines just above the next table belong to it.
      while (end > i + 1 && /^\s*(#.*)?$/.test(lines[end - 1])) end--;
      i = end;
      while (i < lines.length && lines[i].trim() === '' && (out.length === 0 || out[out.length - 1].trim() === '')) i++;
    } else {
      out.push(...table);
      i = end;
    }
  }
  return { content: removed ? out.join('\n') : content, removed };
}

export function notifyHookTargets(home: string): Array<{ file: string; format: 'json' | 'toml' }> {
  return [
    { file: join(home, '.claude', 'settings.json'), format: 'json' },
    { file: join(home, '.codex', 'hooks.json'), format: 'json' },
    { file: join(home, '.kimi-code', 'config.toml'), format: 'toml' },
  ];
}

export async function removeNotifyHooks(
  opts: { home?: string; dataDir?: string; execPath?: string } = {},
): Promise<Array<{ file: string; removed: number; backup: string }>> {
  const execPath = opts.execPath ?? process.execPath;
  // Run from source, the hooks on this machine belong to an installed hrdle
  // that may still need them.
  if (!basename(execPath).startsWith(IDENTITY.binaryName)) return [];
  const commands = new Set([notifyCommandFor(execPath), HOOK_COMMAND]);
  const backupDir = join(opts.dataDir ?? getDataDir(), 'notify-hooks-backup');
  const done: Array<{ file: string; removed: number; backup: string }> = [];
  for (const { file, format } of notifyHookTargets(opts.home ?? homedir())) {
    let before: string;
    try {
      before = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    let result: { content: string; removed: number };
    try {
      result = format === 'json' ? stripNotifyHooksJson(before, commands) : stripNotifyHooksToml(before, commands);
    } catch (err) {
      console.warn(`warning: could not read ${file} to remove the notify hooks:`, err);
      continue;
    }
    if (result.removed === 0) continue;
    await mkdir(backupDir, { recursive: true });
    const backup = join(backupDir, `${basename(join(file, '..'))}-${basename(file)}`);
    await copyFile(file, backup);
    await rewriteUserFile(file, result.content);
    console.log(`removed ${result.removed} notify hook(s) from ${file} (the file before: ${backup})`);
    done.push({ file, removed: result.removed, backup });
  }
  return done;
}
