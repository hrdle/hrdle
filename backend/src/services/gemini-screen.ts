import type { AgentStatus } from './backend/types';
import type { ClaudeMode } from './claude-mode';
import type { ClaudePanel } from './claude-panel';
import type { ClaudeProgress } from './claude-progress';
import { readGeminiDialog } from './pane-readers/gemini';
import { GEMINI_EXTENSION } from './rex/rex-integrations';

/**
 * What only Gemini CLI's window title and screen say, measured on 0.73.0. It
 * reports no state to Rex; its title is the one thing that follows every
 * change, an approval and an Esc included, where its hooks leave both out.
 *
 * ```
 *  ⠼ Thinking... (esc to cancel, 2s)                             ? for shortcuts
 * ────────────────────────────────────────
 *  auto-accept edits Shift+Tab to plan                        <- the mode
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄                     <- input box
 *  >   Type your message or @path/to/file
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 *  workspace (/directory)      sandbox      /model
 * ```
 */

// Padded to 80 columns, which keeps another program's title that begins with
// the same mark from being read as Gemini's.
const TITLE_WIDTH = 80;
const TITLES: Array<[RegExp, AgentStatus]> = [
  [/^◇ {2}Ready \(/, 'idle'],
  [/^[✦⏲] {2}\S/, 'working'],
  [/^✋ {2}Action Required \(/, 'blocked'],
];

export function geminiStateOfTitle(title: string | undefined): AgentStatus | undefined {
  if (!title || title.length < TITLE_WIDTH) return undefined;
  return TITLES.find(([mark]) => mark.test(title))?.[1];
}

const BOX_TOP = /^▄{20,}$/;
const BOX_BOTTOM = /^▀{20,}$/;
const RULE = /^─{20,}$/;
const PROGRESS = /^ (\S) (.+?) \(esc to cancel, ([^()]+)\)/;

function screenLines(screen: string): string[] {
  return screen.split('\n').map((l) => l.trimEnd());
}

/** Where the input box starts, or -1 when something is drawn in its place. A sent prompt is boxed the same way. */
function inputBoxTop(lines: string[]): number {
  const bottom = lines.findLastIndex((l) => BOX_BOTTOM.test(l));
  const top = lines.findLastIndex((l, i) => i < bottom && BOX_TOP.test(l));
  return top > 0 && lines.slice(Math.max(0, top - 4), top).some((l) => RULE.test(l)) ? top : -1;
}

/**
 * The state of a pane Gemini runs in. Its title says `Ready` while a dialog of
 * its own is up (folder trust, sign-in, reading outside the project), and says
 * nothing at all with `ui.hideWindowTitle` or `ui.dynamicWindowTitle` off, so
 * anything but a turn under way is checked on the screen. It also says `Action
 * Required` over a command that has printed nothing for thirty seconds, which
 * asks nothing: the progress line is still up then. `unknown` until the
 * input box is drawn: a prompt written before that is lost.
 */
export function geminiState(title: string | undefined, screen: string | null): AgentStatus {
  const said = geminiStateOfTitle(title);
  if (said === 'working') return said;
  if (!screen) return said ?? 'unknown';
  const lines = screenLines(screen);
  if (readGeminiDialog(lines)) return 'blocked';
  if (said === 'blocked') return inputBoxTop(lines) < 0 ? 'blocked' : 'working';
  if (parseGeminiPanel(screen)) return 'idle';
  if (inputBoxTop(lines) < 0) return 'unknown';
  return !said && parseGeminiProgress(screen) ? 'working' : 'idle';
}

/**
 * A hook's name is kept on the line for three seconds however fast it was, so
 * every turn would open with hrdle's own.
 */
const OWN_HOOK = `Executing Hook: ${GEMINI_EXTENSION}`;

export function parseGeminiProgress(screen: string): ClaudeProgress | null {
  const lines = screenLines(screen);
  const top = inputBoxTop(lines);
  if (top < 0) return null;
  const rule = lines.findLastIndex((l, i) => i < top && RULE.test(l));
  const m = PROGRESS.exec(lines.slice(0, rule).findLast((l) => l) ?? '');
  return m ? { glyph: m[1]!, label: m[2] === OWN_HOOK ? 'Working...' : m[2]!, detail: m[3]! } : null;
}

const MODES: Array<[RegExp, ClaudeMode]> = [
  [/^\s*YOLO\b/, 'bypass'],
  [/^\s*auto-accept edits\b/, 'acceptEdits'],
  [/^\s*plan\b/, 'plan'],
  [/^\s*\S+ to accept edits\b/, 'manual'],
];

/**
 * The approval mode, between the rule and the input box. Each is one the chat
 * already has a name for: `default` is Claude's manual, YOLO its bypass.
 */
export function parseGeminiMode(screen: string): ClaudeMode | null {
  const lines = screenLines(screen);
  const top = inputBoxTop(lines);
  if (top < 0) return null;
  const rule = lines.findLastIndex((l, i) => i < top && RULE.test(l));
  for (const line of lines.slice(rule + 1, top)) {
    const mode = MODES.find(([words]) => words.test(line))?.[1];
    if (mode) return mode;
  }
  return null;
}

const PANEL_KEYS = /\bEsc to (?:close|cancel)\b/i;

/**
 * A dialog a command opened (`/model`, `/settings`) in place of the input box.
 * One that asks something is a question and read as one instead.
 */
export function parseGeminiPanel(screen: string): ClaudePanel | null {
  const lines = screenLines(screen);
  const end = lines.findLastIndex((l) => l);
  if (end < 0 || !/^ ?╰─+╯$/.test(lines[end]!) || readGeminiDialog(lines)) return null;
  const top = lines.findLastIndex((l, i) => i < end && /^ ?╭─+╮$/.test(l));
  if (top < 0) return null;
  const body = lines.slice(top + 1, end).map((l) => l.replace(/^ ?│ ?/, '').replace(/ ?│$/, '').trimEnd());
  if (!PANEL_KEYS.test(body.join(' '))) return null;
  while (body[0] === '') body.shift();
  while (body.at(-1) === '') body.pop();
  return { lines: body };
}
