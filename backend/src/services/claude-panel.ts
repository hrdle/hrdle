import { claudeFooterLines } from './claude-footer';

/**
 * A panel Claude Code draws over its input box - what `/usage`, `/model`,
 * `/config` and the like open - read off the screen as text.
 *
 * These write nothing to the transcript: they are screens, moved through with
 * the arrow keys and closed with Esc. So a chat view that only reads the
 * transcript shows nothing at all after one is opened, and the pane sits there
 * waiting for keys nobody can see the need for.
 *
 * ```
 * ▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔            <- top edge: the panel starts here
 *   Settings  Status   Config   Usage
 *   Current session
 *   ████████▌             17% used
 *   ↓ to navigate · ←/→ to switch · Esc to close
 * ```
 *
 * Measured on Claude Code under herdr 0.9.5. A panel taller than the screen
 * leaves its footer off and ends in a `↓`. One opened from the settings search
 * can sit above the input box, which is then cut off rather than shown as part
 * of the panel.
 *
 * The background tasks panel (`/tasks`, or ↓ from an empty input box) has no
 * top edge: it takes the input box's place, under its top rule, and ends in a
 * key line with `Esc to close` (measured on Claude Code 2.1.332).
 */

const TOP_EDGE = /^\s*▔{20,}\s*$/;
const BOX_RULE = /^\s*─{20,}\s*$/;
const CLOSE_HINT = /Esc to close\s*$/;

export interface ClaudePanel {
  lines: string[];
}

export function parseClaudePanel(screen: string): ClaudePanel | null {
  const lines = screen.split('\n').map((l) => l.replace(/\r$/, '').replace(/\s+$/, ''));
  let top = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (TOP_EDGE.test(lines[i] ?? '')) {
      top = i;
      break;
    }
  }
  if (top < 0) return inPlaceOfInputBox(lines);

  let end = lines.length;
  if (claudeFooterLines(lines.join('\n'))) {
    // The input box under the panel: its top rule is the second-last rule.
    const rules = lines.flatMap((l, i) => (i > top && BOX_RULE.test(l) ? [i] : []));
    if (rules.length >= 2) end = rules[rules.length - 2]!;
  }

  return trimmed(lines.slice(top + 1, end));
}

function inPlaceOfInputBox(lines: string[]): ClaudePanel | null {
  let rule = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (BOX_RULE.test(lines[i] ?? '')) {
      rule = i;
      break;
    }
  }
  if (rule < 0) return null;
  const below = lines.slice(rule + 1);
  const last = below.filter((l) => l.trim()).at(-1);
  // The input box's own footer (the mode, `2 shells`) never says Esc to close.
  if (!last || !CLOSE_HINT.test(last)) return null;
  return trimmed(below);
}

function trimmed(body: string[]): ClaudePanel | null {
  while (body.length > 0 && body[0]!.trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1]!.trim() === '') body.pop();
  if (body.length === 0) return null;

  // Drop the indent every line shares, so a narrow screen is not half margin.
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  return { lines: body.map((l) => l.slice(indent)) };
}

/**
 * The panel's key line, which wraps on a narrow pane (`Enter/Space to` /
 * `close · Esc to close`): the lines after the last blank one, rejoined.
 */
export function panelKeyLine(lines: string[]): string {
  const blank = lines.findLastIndex((l) => l.trim() === '');
  return lines
    .slice(blank + 1)
    .map((l) => l.trim())
    .join(' ');
}

/** Whether the panel offers `x to stop` for the row it has selected. */
export function panelOffersStop(panel: ClaudePanel): boolean {
  return /(^|·)\s*x to stop\s*(·|$)/.test(panelKeyLine(panel.lines));
}
