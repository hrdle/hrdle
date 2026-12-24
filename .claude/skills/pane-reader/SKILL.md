---
name: pane-reader
description: How to add an agent's on-screen question to Hrdle - the question card in the chat, answered from the phone or the glasses. Triggers on "add <agent> support", "the question card does not appear in the chat", "answer the question from the chat", "the pane is waiting on a question", "the glasses do not show the prompt", "<agent> の質問に答えたい", "質問カードが出ない".
---

# Adding an agent's question reader

## What this is

Hrdle relays the question a pane is waiting on as data
(`GET /api/sessions/:id/panes/:paneId/question`) and answers it by sending
keys to the pane (`POST .../answer`). The chat's `QuestionCard` and the glasses
both read that one object. Nothing about it is generic: each agent draws its
prompt in furniture of its own, so each gets a reader, and **an agent with no
reader answers `unsupported` rather than a shape-matched guess** - a guess
handed to a program is relayed to a person as fact.

## The shape of the change

- `backend/src/services/pane-readers/<agent>.ts` - the reader. It reads the
  pane's lines and returns a `PaneQuestion`: `question`, `options`,
  `multiSelect`, and - only where the pane does not answer by the option's own
  number - `choiceSend`, `choiceKeys`, `choiceCursor`.
- `backend/src/services/pane-readers/index.ts` - one entry in `READERS`.
- `backend/src/services/pane-question.ts` - one branch in
  `readStructuredQuestion`, returning `fromPicker(picker, '<agent>')` for a
  screen reader. That is the whole of the wiring.

The keys are not the reader's business: `planAnswer` / `executeAnswer` turn the
chosen indices into keystrokes, one per write. A reader says *how the pane is
answered*, never which digit.

**Adding an agent must not touch another's path.** If a shared helper has to
change - it did once, `fromPicker` was hard-coded to `'claude'` - the other
agents' tests are the check that it did not change their behaviour.

## Capture the pane first

A reader is written against a captured pane, not against a pattern relaxed
until it matches. `pane-readers/index.ts` says why, and the cost of the other
way is written into `claude.ts`'s header (a `grep` listing offered to a wearer
as a menu). The capture has to be taken while the prompt is on screen:

```bash
# if you are in the pane that will show the prompt, arm the capture first,
# then make the prompt appear (a clarify call, a permission prompt, ...)
sleep 5; herdr pane read <PANE_ID> --source visible --format text --lines 120 > /tmp/cap.txt
```

`--source visible` is the live screen; `recent` adds scrollback and
`--format ansi` keeps the escape sequences - needed when the pane marks its
cursor by colour rather than a glyph, as OpenCode does. Reading a pane you are
not in works the same way.

Then read the capture and decide the shape. A throwaway `bun` script that
imports the reader and prints its output for the captured lines is the fastest
loop - write it before the tests, so the expected values come from the reader's
real output and not from what you assumed:

```ts
import { readAgentPrompt } from '/abs/path/backend/src/services/pane-readers/<agent>.ts';
const lines = (await Bun.file('/tmp/cap.txt').text()).split('\n');
console.log(JSON.stringify(readAgentPrompt(lines), null, 2));
```

## Read the shape, not the words

Every string the panel draws may be translated - `needs your input`,
`1 question`, `Other (type your answer)` are all catalog values - so a reader
that matches them breaks the first time the language changes. Read the
furniture: the box, the cursor glyph, the numbering, the checkbox.

When several modals share one box, find the evidence that is **this** panel's
alone. Hermes draws its approval prompt, model picker and command palette in the
same border; what makes the clarify panel itself is a numbered row under a `❯`
(the approval prompt marks its rows `▸` and numbers nothing, the picker numbers
nothing).

## Wrapping

A terminal breaks Latin text at a space and Japanese at the column, and
`joinWrapped` (`pane-readers/shared.ts`) puts the space back or not by the
character the break landed after. That is not enough when the pane breaks by
column through a long token: the capture behind `hermes.ts` had `QuestionCard`
arrive as `Que` / `stionCard`, and `joinWrapped` would have written a space into
the middle of the word. So: a row that reaches the panel's inner edge continues
a word and joins with nothing; a row that stops short was broken at a space and
gets the space back. Measure the edge in display columns (a wide character is
two) and check the threshold against the capture - it is not exactly the edge.

## Test against the capture

- One file per agent under `pane-readers/__tests__/`, holding the capture as a
  lines array (see `kimi.test.ts`).
- Cover the question rejoined across the wrap, the choices in order, the
  free-text row, single vs multi, and that a *different* modal of the same agent
  comes back `undefined`.
- Add a case to `services/__tests__/pane-question.test.ts` for the branch:
  `agent`, `source`, `keys.keys`, and one `planAnswer`.

## Verify

```bash
bun test backend/src/services/pane-readers/__tests__/<agent>.test.ts
bun run typecheck && bun run test && bun run lint
```

End to end, against a real pane, use the dev server - **the installed Hrdle is
a built binary and does not carry your change**:

```bash
bun run dev:backend     # https on 127.0.0.1:3457, no password
# with the prompt on screen in the pane (the pane id is `%1`, so `%` is `%25`):
curl -sk "https://127.0.0.1:3457/api/sessions/<workspace>/panes/%251/question" | jq
```

## Also update

- `.claude/rules/agents.md` - only if the agent does something its reader does not
  already explain.
- `CHANGELOG.md` - under `## [Unreleased]`.
- Nothing on the glasses side: `glasses-relay.ts` reads whatever agent
  `hasPaneReader` reports, so a new reader reaches the G2 without a change
  there.

## References

- `references/agents.md` - each agent's frame, marker and answer key, to
  compare a new one against.
