import type { PickerOption } from './shared';
import {
  bareLabel,
  blankCursor,
  CURSOR,
  dropSidePanel,
  isFreeText,
  isFurniture,
  joinWrapped,
  lastIndex,
  RULE,
  truncateDetail,
} from './shared';
/**
 * Reading Claude Code's question picker off the pane it is drawn on.
 *
 * The reader this replaces looked for a shape rather than for a screen: a run
 * of lines beginning `1.`, `2.`, `3.` somewhere near the bottom. Every agent
 * numbers things, and so does every agent's *output* - so it found menus in a
 * `grep` listing (`71` / `const INFO_TTL_MS = 5 * 60_000;`, offered to a wearer
 * on 2026-08-12) and in Claude's own prose, which lists options in sentences
 * all the time and had four of them on screen the same afternoon with nothing
 * being asked at all.
 *
 * Claude's picker draws its own frame, and the frame is what this reads:
 *
 * ```
 * ────────────────────────────────────────────────
 *  ☐ 認証情報                                        <- a chip per question
 *
 * ルータ管理画面（admin）のパスワードをどう渡しますか？   <- the question
 *
 *  1. vaultに自分で保存（推奨）    ┌──────────────┐    <- options, and a preview
 *  2. チャットで直接教える         │ No preview   │       panel sharing their rows
 * ❯3. ルータ操作は中止             └──────────────┘
 *                                  Notes: press n to add notes
 * ────────────────────────────────────────────────
 *   Chat about this
 * Enter to select · ↑/↓ to navigate · Esc to cancel   <- the footer
 * ```
 *
 * Nothing that is not between a chip and that footer is an option, which is
 * the whole of the improvement: prose cannot forge either, and a listing has
 * neither. Three separate patches this file replaces - a side-panel stripper, a
 * tab-furniture filter, a full-width question mark - fall out of reading the
 * frame instead of the rows.
 *
 * Where the record can be read it still wins (`agent-question.ts`): it carries
 * the descriptions in full rather than as the screen truncated them. This is
 * what answers when it cannot, which since Claude Code 2.1.227 is every
 * question that has not been answered yet.
 */

export interface ClaudePicker {
  /** The question as the pane wrapped it, rejoined. */
  question?: string;
  options: PickerOption[];
  /** Rows carry a checkbox: answering means space-then-enter, not one digit. */
  multiSelect: boolean;
  /**
   * Which option the pane's own cursor sits on, as an index into `options`.
   *
   * A digit answers a row without moving this - measured on Claude Code 2.1.228,
   * `3` ticks the third box and leaves the cursor on the first - so for almost
   * everything the two never need to agree and this goes unused.
   *
   * The exception is the row that takes text. On a multi-select `Type something`
   * is not a checkbox that opens a field once submitted: it *is* the field, and
   * it is filled by typing while the pane's cursor is on it. Ticking it with its
   * digit and submitting was measured returning an empty answer - the question
   * came back "answered" with nothing in it. So that row has to be reached the
   * way a keyboard reaches it, and a walk needs a measured starting point.
   */
  choiceCursor?: number;
  /**
   * What finishes a multi-select: the walk to the pane's own `Submit` button
   * and the Enter that presses it.
   *
   * The button is drawn under the rows, is not numbered, and is not an option -
   * it is dropped from the list as furniture. The pane's cursor stops on it
   * though, so it is a row for the purpose of walking even while it is not one
   * for the purpose of choosing, and the two counts are kept apart for that
   * reason.
   */
  choiceSend?: string;
  /**
   * The keys each row answers to, set only beside a preview panel.
   *
   * There a digit moves the pane's cursor to its row and answers nothing -
   * measured on Claude Code with a question whose options carry `preview`:
   * `2` put the cursor on the second row and the picker stayed open. So each
   * row is reached by walking the cursor from where it was measured, and
   * Enter takes it. The walk rather than the digit followed by Enter, so a
   * picker that did answer on the digit could not be handed a stray Enter.
   */
  choiceKeys?: string[];
}

/**
 * The footer the picker always draws, and nothing else does.
 *
 * Matched on the two fixed phrases rather than the whole line: the middle of it
 * changes with what the question offers (`n to add notes` appears only when
 * notes are enabled), and the tail is `Esc to cancel` or a variant.
 */
const FOOTER = /enter to select/i;

/**
 * The footer of the picker Claude Code 2.1.339 draws. A multi-select's offers
 * no Enter until the cursor reaches its `Submit` row, where it becomes
 * `enter to confirm`, and a narrow pane drops `↑/↓ to navigate` from all of
 * them. Read only under an `Ask` header, so the folder trust prompt's
 * `enter to confirm` is never taken for it.
 */
const ASK_FOOTER = /enter to (?:select|confirm)|space to toggle/i;

/**
 * The header that opens the picker since Claude Code 2.1.339, in place of the
 * chips: `Ask · 好きな色` for one question, `Ask  色 ✔   果物   Submit` for
 * several, the current one drawn reversed.
 */
const ASK = /^\s*Ask(?: · |\s{2,})\S/;

/**
 * A tab chip: one per question in the call, `☐` while nothing on it is picked
 * and `☒` once something is.
 *
 * Present for a single question too - a call with one question draws one chip -
 * so it is a reliable opening bracket. A permission prompt has none, which is
 * correct: that is a different screen and `extractPermissionRequest` owns it.
 *
 * The leading arrow is not optional decoration. A multi-select adds a `✔ Submit`
 * tab beside the question's own, and a strip with two tabs is drawn with the
 * keys that move between them:
 *
 * ```
 * ←  ☐ 機能選択  ✔ Submit  →
 * ```
 *
 * Anchored at the glyph alone, that line is not a chip, the block has no
 * opening bracket, and the reader answers "not this screen" for every
 * multi-select there has ever been - so no options reached the glasses and no
 * item was raised at all. Measured against Claude Code 2.1.228.
 *
 * `☒` is not decoration either, and its absence had the same effect one tick
 * later: the chip changes the moment anything on the question is picked, so the
 * reader saw the picker until the wearer's first tap and not afterwards. A
 * re-read that finds nothing leaves the item it already has, which is the one
 * built before any box was ticked - so every box came back empty, forever, and
 * the picker looked like it was refusing to hold a selection.
 */
const CHIP = /^\s*(?:[←→]\s+)?[☐☒☑✅✓✔]\s*\S/;

/** An option row: `1.` / `2)` / `[1]`, with the cursor glyph claude marks the
 *  current row with. Bounded by the frame, so it does not have to be careful. */
const OPTION = new RegExp(`^\\s*${CURSOR}?\\s*(?:\\d+[.)]|\\[\\d+\\])\\s*(.+)`);

/** A checkbox row of a multi-select, which claude numbers as well as boxes. */
const BOXED = new RegExp(`^\\s*${CURSOR}?\\s*(?:\\d+[.)]\\s*)?(\\[[ xX*✓✔]\\])\\s*(\\S.*)`);

/** The row the pane is sitting on. */
const CURSOR_ROW = new RegExp(`^\\s*${CURSOR}\\s`);









/** However wrapped, a question longer than this is not read off glasses. */
const MAX_QUESTION_LINES = 4;

/**
 * The screen the Submit tab of a multi-select opens.
 *
 * It is the one screen of the picker with **no footer** - it draws the answers
 * back, asks this, and offers two rows:
 *
 * ```
 * ←  ☒ 次の作業  ✔ Submit  →
 *
 * Review your answers
 *
 *  ● 次に進めたい作業をすべて選んでください
 *    → コード修正, テスト追加, ...
 *
 * Ready to submit your answers?
 *
 * ❯ 1. Submit answers
 *   2. Cancel
 * ```
 *
 * So the frame the rest of this file reads is not there, and the reader
 * answered "not this screen". Nothing then reached the glasses, which kept the
 * picker from before the Send - the wearer pressed Send, the pane moved on, and
 * the glasses showed the same list as though nothing had happened. Measured on
 * the device, 2026-08-12.
 *
 * Its rows are `Submit answers` and `Cancel`, which are furniture everywhere
 * else. Here they are the whole question, which is why this is read on its own
 * rather than by relaxing that filter.
 */
const REVIEW = /^\s*Ready to submit your answers\?/i;

/**
 * The same screen as Claude Code 2.1.330 draws it: the closing `Ready to
 * submit your answers?` is gone and the heading above the answers is all that
 * names it. A heading is words a transcript can also contain, so it only counts
 * when the rows under it are the screen's own two.
 */
const REVIEW_HEADING = /^\s*Review your answers\s*$/i;
const REVIEW_ROWS = /^Submit answers$/i;

/**
 * The picker on this pane, if one is on it.
 *
 * `undefined` means "not this screen" and is the answer for every pane that is
 * not showing a question - which is nearly all of them, nearly all the time,
 * and is the answer the reader this replaces would not give.
 */
export function readClaudePicker(lines: string[]): ClaudePicker | undefined {
  const review = lastIndex(lines, (l) => REVIEW.test(l));
  if (review >= 0) return readReview(lines, review);
  const heading = lastIndex(lines, (l) => REVIEW_HEADING.test(l));
  if (heading >= 0) {
    const drawn = readReview(lines, heading);
    if (drawn?.options.some((o) => REVIEW_ROWS.test(o.label))) return drawn;
  }
  const frame = askFrame(lines) ?? chipFrame(lines);
  if (!frame) return undefined;
  const { chip, footer } = frame;

  const block = lines.slice(chip + 1, footer);
  const options: PickerOption[] = [];
  let firstOptionAt = -1;
  let previewPanel = false;
  let labelColumn = 0;
  let cursorAt = -1;
  // Every row the pane's own cursor stops on, in the order it walks them. Not
  // the same list as the options: the Submit button is one of these and none
  // of those.
  let navRows = 0;
  let cursorRow = -1;
  let submitRow = -1;

  for (let i = 0; i < block.length; i++) {
    const line = block[i];
    if (RULE.test(line)) continue;
    const boxed = line.match(BOXED);
    const plain = boxed ? null : line.match(OPTION);
    if (boxed || plain) {
      const raw = boxed ? `${boxed[1]} ${boxed[2]}` : (plain?.[1] ?? '');
      const label = dropSidePanel(raw).trim();
      if (!label) continue;
      if (label !== raw.trim()) previewPanel = true;
      if (firstOptionAt < 0) firstOptionAt = i;
      // With the cursor blanked rather than stripped, so the marked row reports
      // the same column as the rows that have none - it is drawn at the left
      // edge and they are indented to clear it.
      const blanked = blankCursor(line);
      labelColumn = indentOf(blanked);
      if (blanked !== line) {
        cursorAt = options.length;
        cursorRow = navRows;
      }
      navRows++;
      options.push({ label, detail: '' });
      continue;
    }
    // Under an option and no further left than it: the description claude draws
    // for the row above. Anything to the left of the label is the frame's own
    // furniture (`Notes: press n to add notes` sits far to the right, but a
    // blank line ends the run before it can be reached).
    //
    // Level with the label counts. A single-pick list indents its descriptions
    // past the label text, but a multi-select puts them at the row's own left
    // edge, under the checkbox - so "strictly further right" dropped the
    // description of every row but the first.
    const last = options[options.length - 1];
    if (!last || firstOptionAt < 0) continue;
    if (!line.trim()) {
      labelColumn = Number.POSITIVE_INFINITY;
      continue;
    }
    // Measured with the cursor blanked, not stripped: the marker is drawn at
    // the left edge, so a row the pane happens to be sitting on measures as
    // further left than the rows around it and is thrown away as furniture.
    // Which is what happened to the Submit button the moment the walk reached
    // it - so the next read could not find the button it had just walked to.
    const bare = blankCursor(line);
    if (indentOf(bare) < labelColumn) continue;
    const text = dropSidePanel(bare).trim();
    // The button a multi-select is finished with sits under the last row, at the
    // indent a description has, and reads as one: `Type something — Submit`.
    if (!text || isFurniture(text)) {
      // Not an option, but the pane's cursor stops on it and it is what
      // finishes the answer - so it counts as a row for the walk even though
      // it is not one for the list.
      if (text && bareLabel(text) === 'Submit') {
        if (bare !== line) cursorRow = navRows;
        submitRow = navRows;
        navRows++;
      }
      continue;
    }
    last.detail = joinWrapped(last.detail, text);
  }

  // Kept with the row it came from, so dropping furniture moves the cursor with
  // it: the index has to point at the option the glasses will show, not at the
  // position it held on the pane.
  const kept = options
    .map((o, at) => ({ option: o, at }))
    .filter(({ option }) => !isFurniture(option.label));
  const answerable = kept.map(({ option }, i) =>
    isFreeText(option.label, { last: i === kept.length - 1 })
      ? { ...option, freeText: true }
      : option,
  );
  if (answerable.length === 0) {
    // The review screen of a call with several questions, as 2.1.339 draws it:
    // under the same header and footer, the answers given and then only the
    // two rows that finish it.
    return options.some((o) => REVIEW_ROWS.test(o.label)) ? readReview(lines, chip) : undefined;
  }

  for (const o of answerable) {
    o.detail = truncateDetail(o.detail);
  }

  const choiceCursor = kept.findIndex(({ at }) => at === cursorAt);
  const choiceSend = walkTo(submitRow, cursorRow);
  const multiSelect = answerable.some((o) => /^\[[ xX*✓✔]\]/.test(o.label));
  const choiceKeys =
    previewPanel && !multiSelect && choiceCursor >= 0
      ? answerable.map((_, i) => walkTo(i, choiceCursor) ?? '')
      : undefined;

  return {
    question: questionOf(block.slice(0, firstOptionAt < 0 ? block.length : firstOptionAt)),
    options: answerable,
    multiSelect,
    ...(choiceCursor >= 0 ? { choiceCursor } : {}),
    ...(choiceSend ? { choiceSend } : {}),
    ...(choiceKeys ? { choiceKeys } : {}),
  };
}

interface Frame {
  chip: number;
  footer: number;
}

function chipFrame(lines: string[]): Frame | undefined {
  const footer = lastIndex(lines, (l) => FOOTER.test(l));
  if (footer < 0) return undefined;
  const chip = lastIndex(lines.slice(0, footer), (l) => CHIP.test(l));
  return chip < 0 ? undefined : { chip, footer };
}

/** The 2.1.339 picker: the last `Ask` header, closed by a footer of its own. */
function askFrame(lines: string[]): Frame | undefined {
  const chip = lastIndex(lines, (l) => ASK.test(l));
  if (chip < 0) return undefined;
  const footer = lines.findIndex((l, i) => i > chip && ASK_FOOTER.test(l));
  return footer < 0 ? undefined : { chip, footer };
}

/**
 * The keys that put the pane's cursor on a row and press it.
 *
 * Nothing when either end is unknown: the app falls back to the Tab it has
 * always sent, which is no worse than a walk from a guessed position - and a
 * walk from a guessed position lands on an option and toggles it.
 */
function walkTo(row: number, from: number): string | undefined {
  if (row < 0 || from < 0) return undefined;
  const steps = row - from;
  return `${(steps >= 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(steps))}\r`;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * The review screen's own two rows, and which one the pane is sitting on.
 *
 * Everything above the question is what the wearer just picked, drawn back to
 * them - worth nothing on a panel that holds eight lines and has to hold the
 * rows that finish the answer.
 */
function readReview(lines: string[], at: number): ClaudePicker | undefined {
  const options: PickerOption[] = [];
  let choiceCursor = -1;
  for (let i = at + 1; i < lines.length; i++) {
    const m = lines[i].match(OPTION);
    if (!m) continue;
    if (CURSOR_ROW.test(lines[i])) choiceCursor = options.length;
    options.push({ label: dropSidePanel(m[1]).trim(), detail: '' });
  }
  if (options.length === 0) return undefined;
  return {
    question: 'Ready to submit your answers?',
    options,
    multiSelect: false,
    ...(choiceCursor >= 0 ? { choiceCursor } : {}),
  };
}

/**
 * The question, from the lines between the chip and the first option.
 *
 * Everything there is the question - the frame said so - which is why no
 * question mark is looked for. The reader this replaces searched for one, and
 * so answered `unknown` for `どう渡しますか？`: it listed the ASCII mark and not
 * the full-width one, and a Japanese question ends in the latter as often as
 * not.
 */
const QUESTION_BAR = /^\s*│\s?/;

function questionOf(before: string[]): string | undefined {
  // Claude Code 2.1.332 draws a bar down the question's left edge (`│ どう…`).
  // It is the frame, not the question, and read as text it reached the chat's
  // card and the glasses as part of the wording.
  const text = before
    // Taken off before the side panel is: indented, the bar reads as one.
    .map((l) => dropSidePanel(l.replace(QUESTION_BAR, '')).trim())
    .filter((l) => l.length > 0 && !RULE.test(l));
  if (text.length === 0) return undefined;
  return text.slice(-MAX_QUESTION_LINES).reduce(joinWrapped);
}






