import { codexPanelTop } from '../codex-panel';
import type { PaneQuestion } from './index';
import { joinWrapped } from './shared';

/**
 * Codex's approval prompt: a command it wants to run outside its sandbox, an
 * edit, network access - drawn in place of the input box, the turn held until
 * it is answered.
 *
 * ```
 *   Would you like to run the following command?      <- the question
 *
 *   Environment: local                                 <- detail, as drawn
 *
 *   Reason: ...
 *
 *   $ touch /tmp/hello.txt
 *
 *
 * › 1. Yes, proceed (y)                                <- the cursor row
 *   2. Yes, and don't ask again for commands that start with `touch /tmp/
 *      hello.txt` (p)                                  <- a wrapped row
 *   3. No, and tell Codex what to do differently (esc)
 *
 *   Press enter to confirm or esc to cancel
 * ```
 *
 * Measured on Codex 0.177.4. What makes this screen the approval prompt and
 * not one of the pickers drawn in the same place (`/model`, `/permissions`)
 * is that every row ends in the key that answers it, in parentheses; no picker
 * row carries one. The rows are answered by those keys rather than by their
 * digits. The row whose key is Esc declines and gives the input box back, so
 * the person may say what to do instead: it takes optional text, sent as a
 * prompt after the Esc. The wording above is the model's or Codex's and is
 * read only as text; the top is where `codexPanelTop` finds it.
 */

export interface CodexApproval {
  question: string;
  detail: string[];
  options: Array<{ label: string; key: string }>;
  cursor: number;
}

const ROW = /^(›| ) (\d+)\. (.*)$/;
const CONTINUATION = /^ {5,}\S/;
const KEY_HINT = /\s\(([^()\s]+)\)$/;

function keyOf(hint: string): string {
  return hint.toLowerCase() === 'esc' ? '\x1b' : hint;
}

export function readCodexApproval(raw: string[]): CodexApproval | undefined {
  const lines = raw.map((l) => l.replace(/\r$/, '').replace(/\s+$/, ''));
  const width = Math.max(0, ...lines.map((l) => l.length));
  let end = lines.length - 1;
  while (end >= 0 && lines[end]!.trim() === '') end--;
  if (end < 0 || lines[end]!.includes('│') || ROW.test(lines[end]!) || !/\besc\b/i.test(lines[end]!)) return undefined;

  let last = end - 1;
  while (last >= 0 && lines[last]!.trim() === '') last--;
  let first = last;
  while (first >= 0 && (ROW.test(lines[first]!) || CONTINUATION.test(lines[first]!))) first--;
  first++;
  if (first > last || !ROW.test(lines[first]!)) return undefined;

  const rows: Array<{ text: string; cursor: boolean; edge: boolean }> = [];
  for (let i = first; i <= last; i++) {
    const line = lines[i]!;
    const row = ROW.exec(line);
    if (row) {
      if (Number(row[2]) !== rows.length + 1) return undefined;
      rows.push({ text: row[3]!.trim(), cursor: row[1] === '›', edge: line.length >= width - 1 });
    } else {
      const prev = rows[rows.length - 1]!;
      // A row that ran to the screen's edge was broken mid-word.
      prev.text = prev.edge ? prev.text + line.trim() : joinWrapped(prev.text, line.trim());
      prev.edge = line.length >= width - 1;
    }
  }
  const cursor = rows.findIndex((r) => r.cursor);
  if (cursor < 0 || rows.filter((r) => r.cursor).length !== 1) return undefined;
  const options: CodexApproval['options'] = [];
  for (const row of rows) {
    const hint = KEY_HINT.exec(row.text);
    if (!hint) return undefined;
    options.push({ label: row.text.slice(0, hint.index).trim(), key: keyOf(hint[1]!) });
  }

  const above = lines.slice(codexPanelTop(lines, first), first).map((l) => l.trim()).filter(Boolean);
  const question = above[0];
  if (!question) return undefined;
  return { question, detail: above.slice(1), options, cursor };
}

/** The same prompt as the glasses take any agent's question. */
export function readCodexApprovalPicker(lines: string[]): PaneQuestion | undefined {
  const approval = readCodexApproval(lines);
  if (!approval) return undefined;
  return {
    question: approval.question,
    options: approval.options.map((o) => ({ label: o.label, detail: '', ...(o.key === '\x1b' ? { freeText: true } : {}) })),
    multiSelect: false,
    choiceKeys: approval.options.map((o) => o.key),
  };
}
