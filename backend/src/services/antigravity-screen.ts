import { INPUT_RULE } from './claude-footer';
import type { ClaudeMode } from './claude-mode';
import type { ClaudePanel } from './claude-panel';
import type { ClaudeProgress } from './claude-progress';

/**
 * What only Antigravity CLI's screen says, measured on 1.5.31:
 *
 * ```
 * ⢿  Running command... 2s
 * └ Tip: View and review artifacts with /artifact.
 * ────────────────────────────────────────                <- input box
 * > Accept-edits mode: file edits auto-approved ...       <- only while empty
 * ────────────────────────────────────────
 * esc to cancel        accept-edits · Gemini 3.1 Pro · low
 * ```
 *
 * A panel (`/model`, `/config`) is drawn under the input box, down to a line of
 * the keys it takes. A status line of the person's own takes the footer's place.
 */
const PROGRESS = /^([⠀-⣿])\s+(\S.*?\.\.\.)(?:\s+(\S.*))?$/;
const FOOTER = /^(?:\? for shortcuts|esc to cancel)(?: {2,}(\S.*))?$/;
const PANEL_KEYS = /^(?:Keyboard: |(\s+)\S.* Scroll(?: ·|$))/;


function screenLines(screen: string): string[] {
  return screen.split('\n').map((l) => l.trimEnd());
}

function inputBox(lines: string[]): { top: number; bottom: number } | null {
  for (let top = lines.length - 1; top >= 0; top--) {
    if (!INPUT_RULE.test(lines[top]!) || !/^>(?: |$)/.test(lines[top + 1] ?? '')) continue;
    const bottom = lines.findIndex((l, i) => i > top && INPUT_RULE.test(l));
    return bottom < 0 ? null : { top, bottom };
  }
  return null;
}

export function parseAntigravityProgress(screen: string): ClaudeProgress | null {
  const lines = screenLines(screen);
  const box = inputBox(lines);
  // A tip can stand between the two.
  const m = box && PROGRESS.exec(lines.slice(0, box.top).findLast((l) => l && !l.startsWith('└')) ?? '');
  return m ? { glyph: m[1]!, label: m[2]!, ...(m[3] ? { detail: m[3] } : {}) } : null;
}

const MODES: Array<[field: string, placeholder: string, mode: ClaudeMode]> = [
  ['accept-edits', 'Accept-edits mode:', 'acceptEdits'],
  ['auto', 'Auto mode:', 'auto'],
  ['plan', 'Plan mode:', 'plan'],
];

/**
 * The mode leads the right side of the footer, and the default one is not
 * named. On a narrow pane the footer leaves the whole side out rather than
 * cutting it, and the empty input box still says the mode.
 */
export function parseAntigravityMode(screen: string): ClaudeMode | null {
  const lines = screenLines(screen);
  const box = inputBox(lines);
  if (!box) return null;
  const typed = lines[box.top + 1]!.slice(2);
  const said = MODES.find(([, placeholder]) => typed.startsWith(placeholder));
  if (said) return said[2];
  const footer = lines.slice(box.bottom + 1).map((l) => FOOTER.exec(l)).findLast((m) => m);
  if (!footer?.[1]) return null;
  const field = footer[1].split(' · ')[0];
  return MODES.find(([name]) => name === field)?.[2] ?? 'manual';
}

export function parseAntigravityPanel(screen: string): ClaudePanel | null {
  const lines = screenLines(screen);
  const box = inputBox(lines);
  if (!box) return null;
  const below = lines.slice(box.bottom + 1);
  const keys = below.findIndex((l) => PANEL_KEYS.test(l));
  if (keys < 0) return null;
  // On a narrow pane the keys go on in further rows. `Keyboard:` ends at a blank
  // one; the keys of a panel that scrolls have the footer right below, set in
  // further than they are. Only the latter always name esc: `/config` drops what
  // does not fit.
  const indent = PANEL_KEYS.exec(below[keys]!)![1];
  const after = below.findIndex((l, i) => i > keys
    && (!l || FOOTER.test(l) || (indent !== undefined && l.length - l.trimStart().length !== indent.length)));
  const body = below.slice(0, after < 0 ? undefined : after);
  if (indent !== undefined && !/\besc\b/.test(body.slice(keys).join(' '))) return null;
  while (body[0] === '') body.shift();
  return { lines: body };
}

/**
 * The rating Antigravity asks for now and then takes the input box's place, and
 * a prompt pasted over it is gone. `0` skips it.
 */
export function asksForRating(screen: string): boolean {
  const tail = screenLines(screen).filter(Boolean).slice(-6);
  return tail.some((l) => l.includes("How's the CLI experience so far?")) && tail.some((l) => l.includes('[0] Skip'));
}
