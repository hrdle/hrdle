import type { PaneQuestion } from './index';
import { joinWrapped, MAX_CHOICES } from './shared';

/**
 * What Antigravity CLI asks, read off the block it draws in place of its input
 * box. Measured on 1.5.31:
 *
 * ```
 * Command                                  Question
 * ───────────────────────────────────      ───────────────────────────────────
 *
 * Requesting permission for:               Question 1/2: Which toppings?
 *    sleep 4 && echo hello > a-long-
 * name.txt                                   1. [ ] Cheese
 *                                          > 2. [x] Olives
 * Run this command?                          3. Write-in...
 * > 1. Yes, run command
 *   2. Yes, and always allow in this         ↑/↓ Navigate · space Toggle · ...
 * conversation for commands that start
 * with 'sleep'
 *   3. No, cancel
 *
 *   ↑/↓ Navigate · tab Amend
 * ```
 *
 * A row that does not fit goes on in column 0, where no row of its own starts.
 * Every choice is drawn, however many there are. Choosing `Write-in...` opens a
 * field under the list, and Tab on a `No` row one under the row; while either
 * is open a digit is typed into it. Whether to trust a folder is asked without
 * a heading or numbers. None of it is translated.
 */
export interface AntigravityRow {
  label: string;
  checked?: boolean;
}

export interface AntigravityDialog {
  kind: 'permission' | 'question' | 'trust';
  title?: string;
  /** `1/2`: which of a call's questions this is. */
  place?: string;
  question: string;
  detail: string[];
  rows: AntigravityRow[];
  /** The row the pane's cursor is on. */
  cursor: number;
  /** A text field is open, and takes every key. */
  typing: boolean;
}

const HINT = /^ {2}(?:↑\/↓ Navigate|enter Submit)(?: ·|$)/;
const RULE = /^─{10,}$/;
const ROW = /^(> | {2})(\d+)\. (?:\[([ x])\] )?(.*)$/;
const TRUST_ROW = /^(> | {2})(\S.*)$/;
const TRUST = /^Do you trust the contents of this project\?$/;
const ASKED = /^Question (\d+\/\d+): (.*)$/;
const FIELD = /^ {2}Your answer:$/;
const AMEND_FIELD = /^ {4}> ?/;
/** The footer, and a status line of the person's own. */
const MAX_BELOW_HINT = 6;

/**
 * `next` put back on the end of `text`, whose last row was `row`. The pane
 * breaks at a space, which is then gone, after a hyphen, and anywhere in a word
 * wider than itself.
 */
function carryOn(text: string, row: string, next: string, width: number): string {
  const oneWord = !row.trimStart().includes(' ') && Bun.stringWidth(row) >= width;
  return oneWord || /[^\s-]-$/.test(row) ? text + next : joinWrapped(text, next);
}

/** The paragraphs of a text, each on one line. An indented line is a line of its own. */
function paragraphs(lines: string[], width: number): string[] {
  const out: string[] = [];
  let last = '';
  for (const line of lines) {
    if (last && line && !line.startsWith(' ')) {
      out[out.length - 1] = carryOn(out.at(-1)!, last, line, width);
    } else out.push(line);
    last = line;
  }
  const first = out.findIndex((l) => l);
  return first < 0 ? [] : out.slice(first, out.findLastIndex((l) => l) + 1);
}

function dedent(lines: string[]): string[] {
  const indent = Math.min(...lines.filter(Boolean).map((l) => l.length - l.trimStart().length));
  return Number.isFinite(indent) ? lines.map((l) => l.slice(indent)) : lines;
}

export function readAntigravityDialog(raw: string[]): AntigravityDialog | undefined {
  const lines = raw.map((l) => l.trimEnd());
  const hint = lines.findLastIndex((l) => HINT.test(l));
  if (hint < 0 || lines.slice(hint + 1).filter(Boolean).length > MAX_BELOW_HINT) return undefined;
  return readTrust(lines, hint) ?? readNumbered(lines, hint);
}

function readNumbered(lines: string[], hint: number): AntigravityDialog | undefined {
  const first = lines.findLastIndex((l, i) => i < hint && ROW.exec(l)?.[2] === '1');
  const rule = lines.findLastIndex((l, i) => i < first && RULE.test(l));
  const title = lines[rule - 1];
  if (first < 0 || rule < 1 || !title) return undefined;
  const width = Bun.stringWidth(lines[rule]!);

  const rows: AntigravityRow[] = [];
  let cursor = -1;
  let typing = false;
  let last = '';
  for (const line of lines.slice(first, hint)) {
    const row = ROW.exec(line);
    if (row) {
      if (Number(row[2]) !== rows.length + 1) return undefined;
      if (row[1] === '> ') cursor = rows.length;
      rows.push({ label: row[4]!, ...(row[3] === undefined ? {} : { checked: row[3] === 'x' }) });
    } else if (FIELD.test(line) || (last && AMEND_FIELD.test(line))) {
      typing = true;
      break;
    } else if (last && line && !line.startsWith(' ')) {
      const current = rows.at(-1)!;
      current.label = carryOn(current.label, last, line, width);
    }
    last = line;
  }
  if (cursor < 0 || rows.length < 2) return undefined;

  const body = lines.slice(rule + 1, first);
  if (title === 'Question') {
    const asked = ASKED.exec(paragraphs(body, width).join('\n').replace(/\n{2,}/g, '\n').replace(/\n/g, ' '));
    if (!asked) return undefined;
    return { kind: 'question', place: asked[1]!, question: asked[2]!, detail: [], rows, cursor, typing };
  }
  const above = body.findLastIndex((l) => !l || l.startsWith(' '));
  const question = paragraphs(body.slice(above + 1), width).join(' ');
  if (!question.endsWith('?')) return undefined;
  const detail = paragraphs(
    body.slice(0, above + 1).filter((l) => l !== 'Requesting permission for:' && !/^ {2}shift\+tab to /.test(l)),
    width,
  );
  return { kind: 'permission', title, question, detail: dedent(detail), rows, cursor, typing };
}

function readTrust(lines: string[], hint: number): AntigravityDialog | undefined {
  const opening = lines.findLastIndex((l, i) => i < hint && l === 'Accessing workspace:');
  if (opening < 0) return undefined;
  const width = Math.max(...lines.slice(opening).map((l) => Bun.stringWidth(l)));
  const content = lines.slice(opening + 1, hint);
  const top = content.findIndex((l) => l.startsWith('> ') || l.startsWith('  '));
  if (top < 0) return undefined;
  const body = paragraphs(content.slice(0, top), width).filter(Boolean);
  const at = body.findIndex((l) => TRUST.test(l));
  const rows = content.slice(top).map((l) => TRUST_ROW.exec(l)).filter((m) => m !== null);
  const cursor = rows.findIndex((m) => m[1] === '> ');
  if (at < 0 || rows.length < 2 || cursor < 0) return undefined;
  return {
    kind: 'trust',
    question: body[at]!,
    detail: [...body.slice(0, at), ...body.slice(at + 1)],
    rows: rows.map((m) => ({ label: m[2]! })),
    cursor,
    typing: false,
  };
}

const UP = '\x1b[A';
const DOWN = '\x1b[B';

export function walk(from: number, to: number): string {
  return (to > from ? DOWN : UP).repeat(Math.abs(to - from));
}

/** The row that takes words of the person's own. Only a question has one. */
export function isWriteIn(dialog: AntigravityDialog, index: number): boolean {
  return dialog.kind === 'question' && index === dialog.rows.length - 1 && dialog.rows[index]?.label === 'Write-in...';
}

export function isMultiSelect(dialog: AntigravityDialog): boolean {
  return dialog.rows.some((r) => r.checked !== undefined);
}

/**
 * The keys that choose each row: its digit, which answers at once, or on a
 * multi-select ticks the box and takes the cursor there. Past nine rows there
 * is no digit, and a row is walked to; pressing 1 twice changes nothing and
 * says where the walk starts, whatever was pressed before it.
 */
export function rowKeys(dialog: AntigravityDialog): string[] {
  const multi = isMultiSelect(dialog);
  return dialog.rows.map((_, i) => {
    if (dialog.kind === 'trust') return `${walk(dialog.cursor, i)}\r`;
    if (i < MAX_CHOICES) return String(i + 1);
    if (!multi) return `${walk(dialog.cursor, i)}\r`;
    return `11${walk(0, i)}${isWriteIn(dialog, i) ? '\r' : ' '}`;
  });
}

/** Enter sends the ticks, but on the last row it opens the field. */
export function sendKeys(dialog: AntigravityDialog): string {
  return !dialog.typing && isWriteIn(dialog, dialog.cursor) ? `${UP}\r` : '\r';
}

/** The same question as the glasses take any agent's. */
export function readAntigravityPicker(lines: string[]): PaneQuestion | undefined {
  const dialog = readAntigravityDialog(lines);
  if (!dialog || dialog.typing || dialog.rows.length > MAX_CHOICES) return undefined;
  const multiSelect = isMultiSelect(dialog);
  return {
    question: dialog.question,
    options: dialog.rows.map((r, i) => ({
      label: r.checked === undefined ? r.label : `[${r.checked ? 'x' : ' '}] ${r.label}`,
      detail: '',
      ...(isWriteIn(dialog, i) ? { freeText: true } : {}),
    })),
    multiSelect,
    choiceKeys: rowKeys(dialog),
    ...(multiSelect ? { choiceSend: sendKeys(dialog) } : {}),
  };
}
