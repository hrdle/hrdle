// Reading Hermes's clarify panel.
//
// The fixture is a live pane captured on 2026-12-05 from a Hermes CLI session
// (herdr 0.9.5) whose clarify panel was open, 50 columns wide. Its wrap is what
// the reader has to survive: Hermes breaks by column, not by word, so
// `QuestionCard` arrives as `Que` / `stionCard` and the panel's own slack puts
// a space on the end of a row that continues.

import { describe, expect, test } from 'bun:test';
import { readHermesClarify } from '../hermes';

const CLARIFY = [
  '╭─ Hermes Agent needs your input ────────────────╮',
  '│ 1 question                                     │',
  '│ ▸ Hermes の clarify                            │',
  '│   は1画面に最大5問をまとめて出します（Tab      │',
  '│   で移動、回答ごとに次の未回答へ自動で進みます │',
  '│   ）。hrdle の QuestionCard                    │',
  '│   は1問前提です。どう扱いますか？              │',
  '│ ❯ 1.                                           │',
  '│       アクティブな1問だけ出し、回答ごとに次の  │',
  '│       質問へ進む（既存UIのまま・推奨）         │',
  '│       (Recommended)                            │',
  '│ 2.                                             │',
  '│       1枚のカードに複数質問をまとめて表示（Que │',
  '│       stionCard を拡張）                       │',
  '│ 3. 複数質問のときは回答不可、単一質問のみ対応  │',
  '│     4. Other (type your answer)                │',
  '╰────────────────────────────────────────────────╯',
];

describe('the clarify panel', () => {
  const p = readHermesClarify(CLARIFY);

  test('the question is read whole, rejoined across the wrap', () => {
    expect(p?.question).toBe(
      'Hermes の clarify は1画面に最大5問をまとめて出します（Tab で移動、回答ごとに次の未回答へ自動で進みます）。hrdle の QuestionCard は1問前提です。どう扱いますか？',
    );
  });

  test('the numbered rows are the choices, in the order they are drawn', () => {
    expect(p?.options.map((o) => o.label)).toEqual([
      'アクティブな1問だけ出し、回答ごとに次の質問へ進む（既存UIのまま・推奨）(Recommended)',
      // A word the column broke is rejoined with nothing between the halves.
      '1枚のカードに複数質問をまとめて表示（QuestionCard を拡張）',
      '複数質問のときは回答不可、単一質問のみ対応',
      'Other (type your answer)',
    ]);
  });

  test('the last row opens a field rather than answering', () => {
    expect(p?.options.at(-1)).toMatchObject({ label: 'Other (type your answer)', freeText: true });
  });

  test('a single pick answers by digit, so there is no Enter to send', () => {
    expect(p?.multiSelect).toBe(false);
    expect(p?.choiceSend).toBeUndefined();
  });
});

// The multi-select draws a box in front of each number and is finished with
// Enter, which the reader has to carry as `choiceSend`.
const MULTI = [
  '╭─ Hermes Agent needs your input ────────────────╮',
  '│ 1 question                                     │',
  '│ ▸ どの機能を入れますか？                       │',
  '│ ❯ [x] 1. 表示                                   │',
  '│   [ ] 2. 回答                                   │',
  '│     [ ] 3. Other (type your answer)             │',
  '╰────────────────────────────────────────────────╯',
];

describe('a multi-select', () => {
  const p = readHermesClarify(MULTI);

  test('the boxes make it a multi-select', () => {
    expect(p?.multiSelect).toBe(true);
  });

  test('the choices are the labels with the box taken off', () => {
    expect(p?.options.map((o) => o.label)).toEqual([
      '表示',
      '回答',
      'Other (type your answer)',
    ]);
  });

  test('it is finished with Enter', () => {
    expect(p?.choiceSend).toBe('\r');
  });
});

describe('what is not the clarify panel', () => {
  test('an approval prompt is a box with numbered rows but no cursor glyph', () => {
    expect(
      readHermesClarify([
        '╭─ ⚠️  Dangerous Command ────────────────────────╮',
        '│ rm -rf /tmp/x                                   │',
        '│                                                 │',
        '│ ▸ 1. Allow once                                 │',
        '│   2. Deny                                       │',
        '╰────────────────────────────────────────────────╯',
      ]),
    ).toBeUndefined();
  });

  test('a pane with no panel on it has no question', () => {
    expect(readHermesClarify(['$ ls', 'file.txt  other.txt'])).toBeUndefined();
  });

  test('a box with no active question row has no question', () => {
    expect(
      readHermesClarify([
        '╭─ Something ────────────────────────────────────╮',
        '│ ❯ 1. one                                        │',
        '╰────────────────────────────────────────────────╯',
      ]),
    ).toBeUndefined();
  });
});
