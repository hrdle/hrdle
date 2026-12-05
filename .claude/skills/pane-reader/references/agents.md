# Each agent's reader

The reader is `pane-readers/<agent>.ts`, and its own header comment is the
record of the frame it reads - start there. This is the index, to compare a new
one against and to see what "answered by" means per agent.

| Agent | Reader | Frame | Answered by |
|---|---|---|---|
| claude | `claude.ts`, `claude-permission.ts` | solid rule, a chip (`☐`/`☒`), the `Enter to select` footer | digit; a multi-select's `Submit` button is walked to (`choiceSend`) |
| kimi | `kimi.ts` (record: `agent-question.ts`) | rule + indent (approval, trust screens) | digit, or an arrow walk where the pane's own cursor is the only way in |
| grok | `grok.ts` | radio | |
| opencode | `opencode.ts` | rows marked by colour - needs `--format ansi` (`NEEDS_PAINT`) | |
| pi | `pi.ts` | select | |
| hermes | `hermes.ts` | bordered box, `▸` question row, numbered `❯` choices | digit; a multi-select is finished with Enter |

`pane-readers/picker-keys.ts` is where the two exceptions live: which rows are a
text field rather than a choice (`fieldRowsOf`) and the walk to one
(`choiceKeysOf`). A reader that needs neither answers by digit and says nothing.

## Hermes, in full

Added most recently, and the worked example for a new one.

The panel is Hermes's own CLI (`hermes_cli/cli_tui_mixin.py`,
`_get_clarify_display_fragments`), drawn in the same box as every other Hermes
modal:

```
╭─ Hermes Agent needs your input ────────────────╮
│ 1 question                                     │
│ ▸ どの方式にしますか？                          │
│ ❯ 1. 案A                                       │
│   2. 案B                                       │
│     3. Other (type your answer)                │
╰────────────────────────────────────────────────╯
```

- `▸` marks the question the panel is on; `·` and `✓` are the ones a Tab has
  left (only the active question's choices are drawn).
- `❯` marks the row the pane's cursor is on. A numbered `❯` row is the evidence
  that this is the clarify panel and not another modal.
- A `[x]` / `[ ]` before the number makes it a multi-select; those are finished
  with Enter, carried as `choiceSend: '\r'`.
- `Other (type your answer)` is drawn after the last choice, so **the last
  numbered row is the one that opens a field** - the reader marks it `freeText`
  without matching its (translated) words.
- A single pick locks on its digit, so there is no `choiceSend` for it.

Hermes wraps by column, which is what the `full` row flag in `hermes.ts` exists
for; see the Wrapping section of `SKILL.md`.
