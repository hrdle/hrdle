import { blankCursor, joinWrapped, lastIndex, RULE } from './shared';

/**
 * Claude Code's folder trust prompt, read by its frame.
 *
 * ```
 * ──────────────────────────────────────────      <- solid rule: the top
 *  Accessing workspace:                           <- the heading
 *
 *  /Users/m0a/main                                <- the folder
 *
 *  Quick safety check: Is this a project you      <- what it asks, wrapped
 *  created or one you trust? ...
 *
 *  Claude Code'll be able to read, edit, and execute
 *  files here.
 *
 *  Security guide                                 <- a link, not prose
 *
 *  ❯ No, exit                                     <- rows, unnumbered
 *    Yes, I trust this folder
 *
 *  Enter to confirm · Esc to cancel               <- the footer, last on screen
 * ```
 *
 * Measured under herdr 0.9.5 on Claude Code 2.1.337 (Linux) and on a Mac. It is
 * drawn before the session starts, so herdr has no session id for the pane yet
 * and refuses `agent.prompt` to it as blocked: until this is answered the chat
 * can neither show the conversation nor send to it. A workspace started with
 * nobody at the terminal - the main, a session made from the phone - waits
 * here, which is why it has to be answerable from the chat.
 *
 * Nothing on it is numbered, so a row is answered by walking the cursor to it.
 */
export interface ClaudeTrust {
  title: string;
  folder: string;
  /** The paragraphs between the folder and the rows, each rejoined. */
  body: string[];
  options: string[];
  /** The row the pane's cursor is on: every answer is a walk from here. */
  cursor: number;
}

const FOOTER = /^\s*enter to confirm\b/i;
/** The footer's second half, on a line of its own when a narrow pane wraps it. */
const FOOTER_TAIL = /^\s*esc to cancel\b/i;
const HEADING = /^\s*accessing workspace:\s*$/i;
const LINK = /^\s*security guide\s*$/i;

function footerAt(lines: string[]): number {
  const last = lastIndex(lines, (l) => l.trim().length > 0);
  if (last < 0) return -1;
  if (FOOTER.test(lines[last])) return last;
  if (!FOOTER_TAIL.test(lines[last])) return -1;
  const above = lastIndex(lines.slice(0, last), (l) => l.trim().length > 0);
  return above >= 0 && FOOTER.test(lines[above]) ? above : -1;
}

/** Runs of non-blank lines, trimmed. */
function paragraphs(lines: string[]): string[][] {
  const out: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (!line.trim()) {
      current = null;
      continue;
    }
    if (!current) {
      current = [];
      out.push(current);
    }
    current.push(line);
  }
  return out;
}

export function readClaudeTrust(screen: string[]): ClaudeTrust | undefined {
  const lines = screen.map((l) => l.replace(/\r$/, '').replace(/\s+$/, ''));
  const footer = footerAt(lines);
  if (footer < 0) return undefined;
  const top = lastIndex(lines.slice(0, footer), (l) => RULE.test(l));
  if (top < 0) return undefined;
  const heading = lines.findIndex((l, i) => i > top && l.trim().length > 0);
  if (heading < 0 || heading >= footer || !HEADING.test(lines[heading])) return undefined;

  const blocks = paragraphs(lines.slice(heading + 1, footer));
  const rows = blocks.pop();
  const folder = blocks.shift();
  if (!rows || rows.length < 2 || !folder) return undefined;

  const options: string[] = [];
  let cursor = -1;
  for (const line of rows) {
    const bare = blankCursor(line);
    if (bare !== line) {
      if (cursor >= 0) return undefined;
      cursor = options.length;
    }
    options.push(bare.trim().replace(/^\d+\.\s+/, ''));
  }
  if (cursor < 0) return undefined;

  return {
    title: lines[heading].trim(),
    // A path wider than the dialog is cut mid-name, not at a space.
    folder: folder.map((l) => l.trim()).join(''),
    body: blocks
      .filter((p) => !(p.length === 1 && LINK.test(p[0])))
      .map((p) => p.map((l) => l.trim()).reduce(joinWrapped)),
    options,
    cursor,
  };
}
