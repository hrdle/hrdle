import { INPUT_RULE } from './claude-footer';
import type { ClaudePanel } from './claude-panel';
import type { ClaudeProgress } from './claude-progress';

/**
 * What only Sakana Code's screen says, measured on 0.2.1:
 *
 * ```
 *                    ><>                                  <- a fish that swims
 *   Running command…  (2s · esc interrupt · ctrl+o tool calls)
 * ──────────────────────────────────                      <- input box
 * › Ask Sakana Code  ·  enter send  ·  ctrl+c quit
 * ──────────────────────────────────
 *  fugu-max · high · app · workspace-write  shift+tab change mode
 * ```
 */

const PROGRESS = /^\s*(\S.*?…)\s+\(([^·()]+?)\s*·\s*esc (?:interrupt|cancel)\b/;
const PANEL_TITLE = /^─ (\S.*?) ─{3,}$/;
const PANEL_KEYS = /\besc (?:close|cancel|back)\b/;

function screenLines(screen: string): string[] {
  return screen.split('\n').map((l) => l.replace(/\s+$/, ''));
}

/** The input box's two rules, or null when something else is in its place. */
function inputBox(lines: string[]): { top: number; bottom: number } | null {
  const bottom = lines.findLastIndex((l) => INPUT_RULE.test(l));
  const top = lines.findLastIndex((l, i) => i < bottom && INPUT_RULE.test(l));
  return top >= 0 && lines[top + 1]?.startsWith('›') ? { top, bottom } : null;
}

export function parseSakanaProgress(screen: string): ClaudeProgress | null {
  const lines = screenLines(screen);
  const box = inputBox(lines);
  if (!box) return null;
  const m = PROGRESS.exec(lines.slice(0, box.top).findLast((l) => l) ?? '');
  return m ? { glyph: '><>', label: m[1]!, detail: m[2]! } : null;
}

export type SakanaMode = 'readOnly' | 'workspaceWrite' | 'fullAccess';

const MODES: Record<string, SakanaMode> = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  'full-access': 'fullAccess',
};

/** The mode is the footer's last field: the directory before it may have any name. */
export function parseSakanaMode(screen: string): SakanaMode | null {
  const lines = screenLines(screen);
  const box = inputBox(lines);
  if (!box) return null;
  const last = lines.slice(box.bottom + 1).join(' ').split(' · ').at(-1) ?? '';
  return MODES[last.trim().split(/\s/)[0] ?? ''] ?? null;
}

/**
 * A panel drawn in place of the input box (`/model`, `/status`, `/usage`): a
 * rule carrying its title, down to a key line that offers Esc.
 */
export function parseSakanaPanel(screen: string): ClaudePanel | null {
  const lines = screenLines(screen);
  const end = lines.findLastIndex((l) => l);
  const top = lines.findLastIndex((l) => PANEL_TITLE.test(l));
  if (top < 0 || top >= end || !PANEL_KEYS.test(lines[end]!)) return null;
  const body = lines.slice(top + 1, end + 1);
  while (body[0] === '') body.shift();
  const indent = Math.min(...body.filter(Boolean).map((l) => l.length - l.trimStart().length));
  return { lines: [PANEL_TITLE.exec(lines[top]!)![1]!, '', ...body.map((l) => l.slice(indent))] };
}
