---
paths:
  - "backend/src/services/agent-*.ts"
  - "backend/src/services/{antigravity,claude,codex,grok,hermes,opencode,pi,sakana}*.ts"
  - "backend/src/services/{pane-question,pane-state,conversation-*,transcript-pages,session-list,session-history,session-metrics,slash-commands}.ts"
  - "backend/src/services/pane-readers/**"
  - "backend/src/services/rex/{program-status,rex-ids,rex-integrations,rex-turn-notify}.ts"
  - "frontend/src/utils/clarify.ts"
---

# Agents

## Handling one agent must not touch another

Anything an agent needs of its own - a question reader, a card in the
transcript, a branch in the composer - is kept off every other agent's path.
**Adding one must not change another agent's path**: a shared helper that has
to move is checked against the other agents' tests, and a branch is taken on
the agent's name (or the tool's name), never on the shape of what it wrote.

Shape is what breaks this. Claude Code's `AskUserQuestion` carries a
`questions` array just as Hermes's `clarify` does, so a transcript card that
read `questions` by shape drew Claude's question with every choice it offered
dropped. The tool's name is the evidence (`isClarifyCall` in
`frontend/src/utils/clarify.ts`); the shape is only what gets read once the
name has said the call is ours.

Adding an agent is one `AGENT_PROVIDERS` entry in `shared/types.ts` plus
implementations of the interfaces in `services/agent-providers.ts`. Listings and
routes iterate the provider maps; do not hardcode an agent in them.

A value an agent does not record (a token kind, a cost, a context window) stays
absent. Never report it as 0: a genuine 0 is what a free model costs.

## Question readers

A pane's question is read by an agent-specific reader and nothing else:
`pane-readers/<agent>.ts` for the screen, one branch in `readStructuredQuestion`
(`services/pane-question.ts`), one entry in `READERS`
(`pane-readers/index.ts`), and the shared `planAnswer`/`executeAnswer` for the
keys. **Adding one must not change another agent's path** - if a shared helper
has to move, the other agents' tests are the check. The reader is written
against a captured pane rather than a relaxed pattern, and it reads the panel's
shape rather than its (translated) wording. The full procedure is
`.claude/skills/pane-reader/`.

A guess handed to a program is relayed to a person as fact, so a screen without
a reader of its own answers `unsupported` or `none`. Keys go one keystroke per
write: several at once and Claude Code receives none of them.

## Status and conversation ids

- Which agent a pane runs, its state and its conversation id come from the
  agents' own reports: program status (OSC 7501), resume records (OSC 7577),
  and for Claude Code `~/.claude/sessions/<pid>.json`
- A workspace with two agent panes holds two conversations. Resolve by the
  pane's `agentSessionId`; by directory, the answer is whichever transcript was
  written last
- A program that reports a status without being in `AGENT_PROVIDERS` is
  `programStatus`, never `agentStatus`: what reads the latter assumes a
  transcript, a prompt and a question reader
- Rex keeps `done` and `error` after a program exits, so a record counts only
  while the process that made it is running in the pane

## What each agent does that its files do not say

- **Claude Code** does not write an open `AskUserQuestion` to its transcript
  until it is answered; the screen is the only source. It reports `done` twice,
  the second time with its summary 1 to 2 seconds later
- **Codex** (0.176 and later) reports its own conversation to Rex and removes
  `OSC7577_TOKEN` from its environment, so a hook cannot. It withholds the
  report for a launch `codex resume <id>` could not reproduce (`-c`, `-s`, `-a`,
  `--add-dir`, `--profile`, another `CODEX_HOME`, a full-access sandbox, or one
  that could write to the Codex executable, as a working directory of `~` can),
  and that pane has no conversation id at all. Its process is unreadable, cwd
  included, so its resume record's `cwd` stands in. It prints no list of its
  slash commands: `codex-commands.ts` keeps one by hand
- **Grok** needs a SessionStart hook to report its conversation
- **OpenCode**: only 2.x is supported. Its server is shared by every pane, so
  the integration is a TUI plugin. Never create `cli.json`: 2.x makes it by
  migrating `tui.json`. It reports `idle`, not `done`, when a turn ends. The
  `project` table's `global` row changes its `worktree` as directories are
  visited; `session.directory` is the only stable cwd
- **pi** repeats model ids across providers: key by provider and model
- **Hermes** changes its schema often: read rows with `SELECT *` and pick them
  apart in code. Never trust `hermes config set`: on 0.23, setting an empty list
  over a non-empty one writes a file that no longer parses. Rex refuses its
  resume command (`program_differs`), so a Hermes pane is not resumed when Rex
  restarts. It reports `processing` while it asks a question mid-turn
- **Sakana Code** reports itself by full path, and reports nothing until its
  directory-trust prompt is answered. Its `token_usage` totals run from the
  start of the process. It takes no pasted image and reads none outside the
  project, so images are copied into `<project>/.sakana/hrdle-images/`
- **Antigravity CLI** leaves its last report and resume record behind after it
  exits. After `/rewind` its transcript reuses earlier `step_index` values. Its
  rating prompt takes the input box's place and swallows a prompt. `SessionStart`
  alone misses a resumed or forked conversation, and a subagent's hook names its
  own id beside `rootConversationId`
- Codex, Sakana Code and Antigravity CLI end a failed turn with `error`, which
  reads as `done` for those three only

## Transcripts

They run to tens of megabytes and are re-read on every sessions push. Read a
bounded slice (`utils/file-slice.ts`, `utils/jsonl-tail.ts`) or read on from the
last offset, never the whole file. A page of a conversation never starts between
a tool call and its result. Images leave as files, not as base64 on the socket.
