import type { PaneQuestion } from './index';
import { MAX_CHOICES, truncateDetail } from './shared';

/**
 * What Gemini CLI asks, read off the rounded box it draws in place of its
 * input box. Measured on 0.73.0. There are two kinds, told apart by how a row
 * is drawn:
 *
 * ```
 * ╭──────────────────────────────╮     ╭──────────────────────────────╮
 * │ ? Shell  echo hi > out.txt   │     │ Answer Questions             │
 * │ ╭──────────────────────────╮ │     │                              │
 * │ │ echo hi > out.txt        │ │     │ Which color do you want?     │
 * │ ╰──────────────────────────╯ │     │                              │
 * │ Allow execution of [Shell]?  │     │ ● 1.  Red                    │
 * │                              │     │       Warm                   │
 * │ ● 1. Allow once              │     │   2.  Blue                   │
 * │   2. Allow for this session  │     │   3.  Enter a custom value   │
 * │   3. No, suggest ... (esc)   │     │                              │
 * ╰──────────────────────────────╯     │ Enter to select · ...        │
 *                                      ╰──────────────────────────────╯
 * ```
 *
 * On the left a tool asking to be allowed, and every dialog of Gemini's own
 * that puts a question (folder trust, sign-in). On the right a choice view:
 * `ask_user`, and a plan to approve. Its last row takes text, its rows have a
 * second space or a checkbox, and it shows three rows at a time whatever the
 * height of the pane, so a longer list is read from the call that asked it.
 * `/model` and the like draw the same box and rows, and ask nothing.
 *
 * Gemini CLI is not translated, so a few of its words are read as well.
 */

export interface GeminiRow {
  /** The row's number, which is also the key that chooses it. */
  number: number;
  label: string;
  description: string;
  checked?: boolean;
  cursor: boolean;
}

export interface GeminiDialog {
  kind: 'permission' | 'choice' | 'text' | 'review';
  /** What wants it: `Shell`, `WriteFile`. */
  title?: string;
  question: string;
  detail: string[];
  rows: GeminiRow[];
  /** The list runs past the rows shown. */
  clipped: boolean;
  /** The cursor is on the unnumbered row under the list (`Done`). */
  onDone: boolean;
}

const BOX_TOP = /^ ?╭─+╮$/;
const BOX_BOTTOM = /^ ?╰─+╯$/;
const INNER_BOX = /^\s*[│╭╰]/;
const INNER_EDGE = /^\s*[╭╰]─+[╮╯]$/;
const ROW = /^\s*(● )?\s*(\d+)\.( +)(?:\[([ x])\] ?)?(.*)$/;
const CLIPPED = /^\s*[▲▼]$/;
const KEY_HINT = /\bEsc to cancel\b/;
const REJECT = /\s*\(esc\)$/;
const ASK_TITLE = 'Answer Questions';
const MULTI_HINT = '(Select all that apply)';

/** The content of the box the screen ends in. */
function lastBox(raw: string[]): { body: string[]; width: number } | undefined {
  const lines = raw.map((l) => l.trimEnd());
  const end = lines.findLastIndex((l) => l);
  if (end < 0 || !BOX_BOTTOM.test(lines[end]!)) return undefined;
  const top = lines.findLastIndex((l, i) => i < end && BOX_TOP.test(l));
  if (top < 0) return undefined;
  return {
    body: lines.slice(top + 1, end).map((l) => l.replace(/^ ?│ ?/, '').replace(/ ?│$/, '').trimEnd()),
    width: lines[end]!.trim().length - 4,
  };
}

/**
 * Lines the box wrapped, put back together: one broke only because the next
 * word did not fit. A question is the end of its paragraph, whatever follows.
 */
function unwrap(lines: string[], width: number): string[] {
  const out: string[] = [];
  let lastLine = '';
  for (const line of lines) {
    const word = line.trim().split(' ')[0] ?? '';
    const wrapped = lastLine !== '' && !lastLine.endsWith('?') && word !== '' && !INNER_BOX.test(line) && !INNER_BOX.test(lastLine) && Bun.stringWidth(lastLine) + 1 + Bun.stringWidth(word) > width;
    if (wrapped) out[out.length - 1] += ` ${line.trim()}`;
    else out.push(line);
    lastLine = line;
  }
  return out;
}

function trimBlank(lines: string[]): string[] {
  const first = lines.findIndex((l) => l.trim());
  return first < 0 ? [] : lines.slice(first, lines.findLastIndex((l) => l.trim()) + 1);
}

/**
 * The last numbered list in the box, and where it starts. The text above it may
 * hold a list of its own, which a blank line ends.
 */
function readRows(body: string[]): { rows: GeminiRow[]; first: number; spaced: boolean } | undefined {
  let rows: GeminiRow[] = [];
  let first = -1;
  let spaced = false;
  let open = false;
  for (const [i, line] of body.entries()) {
    const m = ROW.exec(line);
    if (m) {
      const number = Number(m[2]);
      if (!open || number !== rows.at(-1)!.number + 1) {
        rows = [];
        first = i;
        spaced = false;
      }
      open = true;
      spaced ||= m[3]!.length > 1 || m[4] !== undefined;
      rows.push({
        number,
        label: m[5]!.trim(),
        description: '',
        cursor: !!m[1],
        ...(m[4] === undefined ? {} : { checked: m[4] === 'x' }),
      });
    } else if (line.trim() === '' || CLIPPED.test(line)) {
      open = false;
    } else if (open) {
      const row = rows.at(-1)!;
      row.description = [row.description, line.trim()].filter(Boolean).join(' ');
    }
  }
  return rows.length > 0 ? { rows, first, spaced } : undefined;
}

export function readGeminiDialog(raw: string[]): GeminiDialog | undefined {
  const box = lastBox(raw);
  if (!box) return undefined;
  const { body, width } = box;
  const title = body.find((l) => l.trim())?.trim();
  if (title === ASK_TITLE || KEY_HINT.test(unwrap(body, width).join(' '))) return readChoice(body, width, title ?? '');

  const list = readRows(body);
  if (!list || list.rows.length < 2 || list.rows[0]!.number !== 1 || list.rows.filter((r) => r.cursor).length !== 1) return undefined;
  const above = unwrap(trimBlank(body.slice(0, list.first)), width).map((l) => l.trimEnd());
  const at = above.findLastIndex((l) => l.endsWith('?') && !INNER_BOX.test(l));
  if (at < 0) return undefined;
  const heading = above.find((l) => /^\? /.test(l))?.slice(2).trim() ?? '';
  // On a narrow pane what it is about runs straight into the tool's name.
  const [, tool, subject = heading] = /^(\S.*?) {2,}(\S.*)$/.exec(heading) ?? [];
  const shown = [...above.slice(0, at), ...above.slice(at + 1)]
    .filter((l) => !INNER_EDGE.test(l) && !/^\? /.test(l) && l !== 'Action Required' && !/press Shift\+Tab$/.test(l))
    .map((l) => l.replace(/^│ ?/, '').replace(/ *│$/, ''));
  // For a command the box below the heading says it whole.
  const about = subject && !/^Allow execution of /.test(above[at]!.trim()) ? [subject] : [];
  return {
    kind: 'permission',
    ...(tool ? { title: tool } : {}),
    question: above[at]!.trim(),
    detail: trimBlank([...about, ...trimBlank(shown)]),
    rows: list.rows.map((r) => (r.description ? { ...r, label: `${r.label} ${r.description}`, description: '' } : r)),
    clipped: false,
    onDone: false,
  };
}

function readChoice(body: string[], width: number, title: string): GeminiDialog | undefined {
  const hint = body.findLastIndex((l) => /^Enter to /.test(l));
  if (hint < 0) return undefined;
  const asked = title === ASK_TITLE;
  const content = body.slice(0, hint);
  const tabs = content.findIndex((l) => /^←.*→$/.test(l));
  const start = asked ? Math.max(tabs, content.findIndex((l) => l.trim() === ASK_TITLE)) + 1 : 0;
  const onDone = content.some((l) => /^●\s+\S/.test(l) && !ROW.test(l));
  const clipped = content.some((l) => CLIPPED.test(l));
  const base = { detail: [], rows: [], clipped, onDone };
  const textOf = (lines: string[]) =>
    unwrap(trimBlank(lines.filter((l) => l.trim() !== MULTI_HINT)), width)
      .map((l) => l.trim())
      .join('\n')
      .trim();

  const list = readRows(content);
  if (list?.spaced && (list.rows.some((r) => r.cursor) || onDone)) {
    const text = textOf(content.slice(start, list.first).filter((l) => !CLIPPED.test(l)));
    if (asked) return { ...base, kind: 'choice', question: text, rows: list.rows };
    const [question = '', ...detail] = text.split('\n');
    return { ...base, kind: 'choice', question, detail: trimBlank(detail), rows: list.rows };
  }
  if (!asked) return undefined;
  const field = content.findLastIndex((l) => /^> /.test(l));
  if (field > start) return { ...base, kind: 'text', question: textOf(content.slice(start, field)) };
  return tabs >= 0 ? { ...base, kind: 'review', question: textOf(content.slice(start)) } : undefined;
}

/** The row answered by Esc: it stops the turn and hands the input box back. */
export function isGeminiReject(row: GeminiRow): boolean {
  return REJECT.test(row.label);
}

export function geminiRowLabel(row: GeminiRow): string {
  return row.label.replace(REJECT, '');
}

/** It opens an editor in the pane, which nothing away from the terminal can drive. */
export function isGeminiEditorRow(row: GeminiRow): boolean {
  return row.label === 'Modify with external editor';
}

/** Off the text field, where a digit would be typed rather than choose a row. */
const UP = '\x1b[A';
/**
 * A letter typed anywhere in the list goes to the field in place of what it
 * held, and is then deleted. The field's own digit would answer with whatever
 * had been left in it.
 */
const EMPTY_FIELD = 'x\x7f';

/** The keys for each numbered row of a choice view, its last being the text field. */
export function geminiChoiceKeys(dialog: GeminiDialog, fieldNumber: number): string[] {
  const leave = !dialog.onDone && dialog.rows.some((r) => r.cursor && r.number === fieldNumber) ? UP : '';
  return Array.from({ length: fieldNumber }, (_, i) => leave + (i + 1 === fieldNumber ? EMPTY_FIELD : String(i + 1)));
}

/** The same question as the glasses take any agent's, as far as the screen shows the whole of it. */
export function readGeminiPicker(lines: string[]): PaneQuestion | undefined {
  const dialog = readGeminiDialog(lines);
  if (!dialog || dialog.clipped || (dialog.kind !== 'permission' && dialog.kind !== 'choice')) return undefined;
  if (dialog.rows.length > MAX_CHOICES || dialog.rows.some((r) => r.checked !== undefined)) return undefined;
  const rows = dialog.rows.filter((r) => !isGeminiEditorRow(r));
  const choiceKeys = geminiChoiceKeys(dialog, dialog.rows.length);
  return {
    question: dialog.question,
    options: rows.map((r) => ({
      label: geminiRowLabel(r),
      detail: truncateDetail(r.description),
      ...(isGeminiReject(r) || (dialog.kind === 'choice' && r === dialog.rows.at(-1)) ? { freeText: true } : {}),
    })),
    multiSelect: false,
    choiceKeys:
      dialog.kind === 'choice' ? choiceKeys : rows.map((r) => (isGeminiReject(r) ? '\x1b' : String(r.number))),
  };
}
