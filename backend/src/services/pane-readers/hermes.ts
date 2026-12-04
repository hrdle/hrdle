import { type PickerOption, joinWrapped, lastIndex } from './shared';
import type { PaneQuestion } from './index';

/**
 * Reading Hermes's clarify panel off the pane it is drawn on.
 *
 * Hermes writes an open question to no transcript until it is answered, so the
 * screen is the only source - the same reason Claude's picker is read by its
 * frame. The panel is Hermes's own CLI (`hermes_cli/cli_tui_mixin.py`,
 * `_get_clarify_display_fragments`), a bordered box:
 *
 * ```
 * ╭─ Hermes Agent needs your input ────────────────╮
 * │ 1 question                                     │
 * │ ▸ どの方式にしますか？                          │
 * │ ❯ 1. 案A                                       │
 * │   2. 案B                                       │
 * │     3. Other (type your answer)                │
 * ╰────────────────────────────────────────────────╯
 * ```
 *
 * Nothing here is read by its wording. `needs your input`, `1 question` and
 * `Other (type your answer)` are all catalog strings that change with the
 * language, so what this reads is the shape: a `▸` row is the question the
 * panel is on, the numbered rows under it are its choices, `❯` marks the one
 * the pane's cursor is on, and a `[x]`/`[ ]` before a number makes it a
 * multi-select. The numbered `❯` row is also what proves this is the clarify
 * panel and not another modal - the approval prompt marks its rows `▸` and
 * numbers nothing, and the model picker numbers nothing either.
 *
 * Only the active question's choices are drawn (Hermes expands one question at
 * a time and Tab walks the rest), which is exactly what a caller relaying one
 * question to a person needs. Hermes draws `Other (type your answer)` as the
 * row after the last choice, so the last numbered row is the one that opens a
 * field.
 */

/** The panel's own edges. Every Hermes modal is drawn in the same box. */
const OPEN = /^[╭┌]/;
const CLOSE = /^[╰└]/;

/** The question the panel is on, and the ones a Tab has left. */
const ACTIVE = /^▸\s*(.*)$/;
const SETTLED = /^[·✓]\s/;

/** A numbered choice, with the box a multi-select carries in front of it. */
const CHOICE_BOX = /^(?:❯\s*)?(\[[ xX*✓✔]\])\s*(\d+)\.\s*(.*)$/;
const CHOICE = /^(?:❯\s*)?(\d+)\.\s*(.*)$/;

/** The row under the cursor glyph, which only the clarify panel draws. */
const CURSOR_CHOICE = /^❯\s*(?:\[[ xX*✓✔]\]\s*)?\d+\./;

/** Characters a terminal draws two columns wide. */
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;

function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += WIDE.test(ch) ? 2 : 1;
  return width;
}

interface Row {
  text: string;
  /**
   * The row reaches the panel's inner edge, so the next row continues its word
   * rather than starting a new one.
   *
   * Hermes wraps by column, not by word, so a long token arrives split - the
   * capture this was written against had `QuestionCard` come through as `Que`
   * and `stionCard`, and `joinWrapped` put a space back between them. A row
   * that fills the box is a column break and joins with nothing; a row that
   * stops short was broken at a space, which `joinWrapped` puts back.
   */
  full: boolean;
}

/**
 * One line of the panel's interior, between its two vertical edges.
 *
 * `width` is the inner edge; a row that comes within two columns of it is a
 * column break. Measured on the capture: with an inner width of 48 the rows
 * that continue onto the next came back 46-47 wide (the wrap leaves a column
 * or two of slack) while every last row of a run stopped at 39 or less, so the
 * two are told apart with room to spare.
 */
function inner(line: string, width: number): Row | undefined {
  const start = line.indexOf('│');
  if (start < 0) return undefined;
  const end = line.lastIndexOf('│');
  if (end <= start) return undefined;
  const raw = line.slice(start + 1, end);
  return { text: raw.trim(), full: displayWidth(raw.trimEnd()) >= width - 2 };
}

export function readHermesClarify(lines: string[]): PaneQuestion | undefined {
  const open = lastIndex(lines, (l) => OPEN.test(l));
  if (open < 0) return undefined;
  let close = lines.length;
  for (let i = open + 1; i < lines.length; i++) {
    if (CLOSE.test(lines[i])) {
      close = i;
      break;
    }
  }
  const width = Math.max(0, displayWidth(lines[open]) - 2);
  const body = lines
    .slice(open + 1, close)
    .map((l) => inner(l, width))
    .filter((r): r is Row => r !== undefined);

  const activeAt = body.findIndex((r) => ACTIVE.test(r.text));
  if (activeAt < 0) return undefined;
  // The clarify panel's own evidence, past the box every modal shares.
  if (!body.some((r) => CURSOR_CHOICE.test(r.text))) return undefined;

  let question = body[activeAt].text.replace(ACTIVE, '$1').trim();
  let full = body[activeAt].full;
  const options: PickerOption[] = [];
  let multiSelect = false;
  let expect = 1;

  for (let i = activeAt + 1; i < body.length; i++) {
    const row = body[i];
    if (SETTLED.test(row.text)) break;
    const boxed = row.text.match(CHOICE_BOX);
    const plain = boxed ? null : row.text.match(CHOICE);
    const number = boxed ? Number(boxed[2]) : plain ? Number(plain[1]) : Number.NaN;
    // A number that is not the one the list is up to is a wrapped
    // continuation that happens to begin with a digit, not a new choice.
    if (number === expect) {
      if (boxed) multiSelect = true;
      options.push({ label: (boxed ? boxed[3] : plain?.[2] ?? '').trim(), detail: '' });
      expect++;
      full = row.full;
      continue;
    }
    const last = options[options.length - 1];
    if (last) last.label = full ? last.label + row.text : joinWrapped(last.label, row.text);
    else question = full ? question + row.text : joinWrapped(question, row.text);
    full = row.full;
  }

  if (options.length === 0) return undefined;
  // Hermes draws `Other (type your answer)` after the last choice, so the last
  // numbered row is the one that opens a field.
  options[options.length - 1].freeText = true;
  // A multi-select is finished with Enter; a single pick locks on its digit.
  return { question, options, multiSelect, ...(multiSelect ? { choiceSend: '\r' } : {}) };
}
