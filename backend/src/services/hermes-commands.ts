import type { SlashCommand } from './slash-commands';
import { agentCommandPath } from './agent-availability';

/**
 * Hermes's own slash commands and skills for the chat view's palette - the
 * list its TUI completes, since the chat types into that TUI.
 *
 * Hermes has no CLI that prints it, so it is asked of Hermes's own code:
 * `hermes --print-runtime-command` gives the interpreter and the bootstrap a
 * launch runs, and the module it would run is swapped for a few lines that
 * print `slash_completions('/')` (what the TUI offers) and `command_catalog()`
 * (which says which commands need a terminal screen of their own). Both are
 * Hermes internals, so any surprise yields an empty palette, never an error.
 */

const RUN_MODULE = /runpy\.run_module\('hermes_cli\.main'[^)]*\)/;
const DUMP = [
  'import json',
  'from tui_gateway.command_discovery import command_catalog, slash_completions',
  "c = command_catalog()",
  "print('__HRDLE__' + json.dumps({'items': slash_completions('/').get('items', []), 'canon': c.get('canon', {}), 'commands': c.get('commands', {})}, default=str))",
].join('; ');
const TIMEOUT_MS = 30_000;
const CACHE_MS = 5 * 60_000;

interface Item { text?: unknown; meta?: unknown; kind?: unknown }
interface Dump { items?: Item[]; canon?: Record<string, string>; commands?: Record<string, { desktop?: unknown }> }

/**
 * What the palette offers: canonical names only (`/reset` is `/new`), and
 * not the commands Hermes itself keeps off a composer because they draw a
 * terminal screen (`desktop` set), nor the TUI's own `/`-prefixed controls.
 */
export function paletteFromDump(dump: Dump): SlashCommand[] {
  const seen = new Set<string>();
  const result: SlashCommand[] = [];
  for (const item of dump.items ?? []) {
    if (typeof item.text !== 'string' || !item.text || item.text.startsWith('/')) continue;
    const slash = `/${item.text}`;
    const kind = item.kind === 'skill' ? 'skill' : 'command';
    if (kind === 'command') {
      const canonical = dump.canon?.[slash];
      if (canonical && canonical !== slash) continue;
      const desktop = dump.commands?.[slash]?.desktop;
      if (desktop !== null && desktop !== undefined) continue;
    }
    if (seen.has(item.text)) continue;
    seen.add(item.text);
    result.push({
      name: item.text,
      description: typeof item.meta === 'string' && item.meta ? item.meta : undefined,
      kind,
      scope: 'user',
    });
  }
  return result;
}

const cache = new Map<string, { at: number; value: SlashCommand[] }>();

export async function hermesSlashCommands(cwd: string | null): Promise<SlashCommand[]> {
  const key = cwd ?? '';
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let value: SlashCommand[] = [];
  try {
    const bin = await agentCommandPath('hermes');
    if (bin) {
      const runtime = Bun.spawnSync([bin, '--print-runtime-command'], { stdout: 'pipe', stderr: 'ignore', timeout: TIMEOUT_MS });
      const argv = JSON.parse(runtime.stdout.toString()) as unknown;
      const last = Array.isArray(argv) ? argv[argv.length - 1] : undefined;
      if (Array.isArray(argv) && argv.every((a) => typeof a === 'string') && typeof last === 'string' && RUN_MODULE.test(last)) {
        const proc = Bun.spawn([...argv.slice(0, -1), last.replace(RUN_MODULE, DUMP)], {
          cwd: cwd ?? undefined,
          env: process.env,
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'ignore',
        });
        const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
        const out = await new Response(proc.stdout).text().finally(() => clearTimeout(timer));
        const line = out.split('\n').find((l) => l.startsWith('__HRDLE__'));
        if (line) value = paletteFromDump(JSON.parse(line.slice('__HRDLE__'.length)) as Dump);
      }
    }
  } catch (error) {
    console.warn('[hermes] could not read its slash commands:', error instanceof Error ? error.message : error);
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}
