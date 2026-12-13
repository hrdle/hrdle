import type { ClaudePanel } from './claude-panel';

/**
 * A picker or overlay Codex draws in place of its input box - what `/model`,
 * `/permissions`, `/review` and `/status` open - read off the screen as text,
 * so the chat can show it and move through it with the arrow keys, Enter and
 * Esc, as it does Claude Code's panels.
 *
 * ```
 * • ok                                     <- the last history cell
 *                                          <- two blank lines: the panel starts below
 *
 *   Select Model and Effort
 *
 *
 * › 3. GPT-6.2-Astra (current)  Previous generation model ...
 *   4. GPT-6.1 Terra            Efficient model ...
 *
 *   enter select · esc back                <- the key line ends the panel
 * ```
 *
 * Measured on Codex 0.177.4. Every panel ends in a key line that offers
 * `esc back`, `esc close` or `esc cancel`; the input box's own hints never
 * do, and its `esc to interrupt` while a turn runs is not one. The top has no
 * edge, so it is found from the history above: the last cell begins with a
 * bullet in the first column (`•`, `▸`, `└`, `■`), and the panel starts after
 * the first run of two blank lines below it. A cell's own paragraphs are one blank line
 * apart; a panel's title may be followed by two, which is why the first run
 * is taken and not the last. `›` is no bullet here: a picker marks its
 * selected row with it. `/diff` opens a pane beside the conversation rather
 * than a panel under it, and is not read.
 */

const KEY_LINE = /\besc (back|close|cancel)\b/;
const HISTORY_BULLET = /^[•▸└■]/;

export function parseCodexPanel(screen: string): ClaudePanel | null {
  const lines = screen.split('\n').map((l) => l.replace(/\r$/, '').replace(/\s+$/, ''));
  let end = lines.length - 1;
  while (end >= 0 && lines[end]!.trim() === '') end--;
  if (end < 0 || !KEY_LINE.test(lines[end]!)) return null;
  // `/diff` opens a side pane beside the conversation; its rows are two
  // screens' halves and would read as nonsense.
  if (lines[end]!.includes('│')) return null;

  return trimmed(lines.slice(codexPanelTop(lines, end), end + 1));
}

/**
 * Where the panel that reaches down to `end` begins: after the first gap of
 * two blank lines below the last history bullet above it. Lines are given with
 * their trailing whitespace already trimmed.
 */
export function codexPanelTop(lines: string[], end: number): number {
  let cell = -1;
  for (let i = end - 1; i >= 0; i--) {
    if (HISTORY_BULLET.test(lines[i]!)) {
      cell = i;
      break;
    }
  }
  return afterFirstGap(lines, cell + 1, end) ?? afterBlank(lines, cell + 1, end) ?? cell + 1;
}

/** The line after the first run of two or more blank lines in [from, to). */
function afterFirstGap(lines: string[], from: number, to: number): number | null {
  for (let i = from; i + 1 < to; i++) {
    if (lines[i]!.trim() === '' && lines[i + 1]!.trim() === '') {
      let j = i;
      while (j < to && lines[j]!.trim() === '') j++;
      return j;
    }
  }
  return null;
}

/** The line after the first blank line in [from, to), for a cell with no gap below it. */
function afterBlank(lines: string[], from: number, to: number): number | null {
  if (from === 0) return null;
  for (let i = from; i < to; i++) if (lines[i]!.trim() === '') return i + 1;
  return null;
}

function trimmed(body: string[]): ClaudePanel | null {
  while (body.length > 0 && body[0]!.trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1]!.trim() === '') body.pop();
  if (body.length === 0) return null;
  // Padding rows inside a panel are one gap to a reader on a phone.
  body = body.filter((l, i) => l.trim() !== '' || body[i - 1]?.trim() !== '');
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  return { lines: body.map((l) => l.slice(Math.min(indent, l.length - l.trimStart().length))) };
}
