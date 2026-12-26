# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Codex and other coding agents should use this file as the single source of repository guidance; `AGENTS.md` only points here and to `.claude/rules/`.

## Project Overview

Hrdle is a web-based terminal session manager for coding agents — Claude Code, Codex, Grok, OpenCode, pi, Hermes, Sakana Code and Antigravity CLI. It runs them in sessions on a Rex server and provides a web UI for remote access from tablets/mobile devices.

The product identity lives in `identity.json` — everything composed from it (service units, data directory, scratch paths, hook command, storage keys) follows without a call site changing.

## Language and Style Rules

**Write in English, no emoji.** These are hard rules, not preferences.

English is required for:

- Code comments (including JSDoc/TSDoc and inline notes)
- Log and console output: `console.log` / `console.warn` / `console.error`, backend logger calls, CLI stdout and stderr
- Test names (`describe` / `it` / `test` titles)
- `CHANGELOG.md`
- Commit messages, PR titles and PR bodies
- UI strings written directly in components (strings that do not go through i18n)

Japanese stays only where it is data, not prose written by us:

- `frontend/src/i18n/locales/ja.json` and the `ja` table in `backend/src/i18n/index.ts` — these *are* the Japanese product surface. Add new user-facing text as an i18n key with both locales rather than hardcoding either language
- Test fixtures whose Japanese is the thing under test (CJK line wrapping, full-width punctuation, the G2 display formatter)

No emoji in comments, log output, CLI output, `CHANGELOG.md` or commit messages. Status is carried by the words themselves (`error:`, `warning:`, `done`), not by a glyph. One exception, functional rather than decorative:

- `glasses/src/metrics.ts` — the emoji-to-G2-symbol substitution table; the emoji are input data the firmware cannot render

## Code Comments

**A comment carries non-obvious WHY and nothing else.** Write only what cannot be
recovered from the code itself: a hidden constraint, the reason a workaround is
there, behavior that will surprise whoever reads it next.

Do not write:

- **WHAT** — what the code plainly does (`// get the user id`), or a paraphrase
  of a function or variable name
- **Change history** — "added X", "the old implementation did Y", "renamed from
  Z". `git log` is where that lives, and it stays correct without anyone
  maintaining it
- **Task or issue references** — `(#538)`, `(UZU-1234)`. The tracker is where
  that lives

**Length is not confidence.** A passage you are unsure of does not become surer
for being explained at more length, and the padding reads as certainty to the
next person. Say "this part is unverified" in the PR description or in the reply
to whoever asked, where someone deciding whether to trust it will actually look.

Docs and `README.md` follow the same rule: a snapshot of the current
specification. Not issue references, not how it came to be, not migration
history.

## Migration Code Expires After a Week

Code that exists only to carry an old shape forward — a legacy storage key, a
previous file format, a renamed command's alias, a config the setup used to
write somewhere else — **lives for one week and is then deleted**. A week is
long enough for every install and every browser to have come through; past that
the compatibility path is dead weight that still has to be read, tested and
reasoned about by everyone who touches the code around it.

So a migration is written to be removed:

- Keep it in as few places as possible, and prefer one function with one caller
  over a fallback threaded through every read
- Deleting it must be a deletion, not an untangling
- When it goes, its tests and its config keys go with it

Judge the week from when the migration landed, not from when the old shape was
last seen in the wild.

The herdr migration code is kept for a month after 0.4.0 instead of a week:
`hrdle update --auto` never crosses a release line, so an install on 0.3 reaches
it only when someone updates by hand.

**The mechanism is not the migration.** `migrateDataFileName` in
`utils/storage.ts` carries a data file across a rename of the thing that owns
it, and it stays — it is a utility like `atomicWriteFile`, and renaming a
service is a thing that keeps happening. What expires is each *call*: one line
plus one `LEGACY_*` constant, carrying its own delete-by date at the call site.

## Commands

```bash
# Development (starts both backend and frontend)
bun run dev

# Individual services
bun run dev:backend   # Backend only (port 3457)
bun run dev:frontend  # Frontend only (port 5174)

# Testing and linting
bun run test          # Run all tests
bun run test:e2e      # E2E tests (frontend only; the server is stubbed)
bun run lint          # Lint all packages

# Build
bun run build         # Build all packages
bun run build:binary  # Build single executable

# Stop dev servers
bun run stop
```

`bun run test` does not check types; run `bun run typecheck` as well before a
push. Linting is [Biome](https://biomejs.dev/) 2.x (`biome.json`); a11y rules are
warnings.

The CLI documents itself: `hrdle --help`. The installed server listens on 5924.

## Architecture

```
backend/     # Hono API server (Bun runtime)
frontend/    # React SPA (Vite + Tailwind v4)
shared/      # Shared types and Zod schemas (types.ts)
glasses/     # EVEN G2 smart glasses app (EvenHub SDK, built to out.ehpk)
android/     # Companion app for the phone (Kotlin, Gradle; not a bun workspace)
```

```
Browser <--WebSocket (/ws/mux) + REST--> hrdle <--Unix socket--> Rex server <--PTY--> agent
```

- Sessions live in the Rex server, so restarting hrdle never ends them. A hrdle
  session is a Rex session, a window is a tab, a block is a pane
- **A session's id is Rex's `session:<uuid>`, never its label**, which people and
  agents rewrite mid-task
- **Handling one agent must not change another's path.** Branch on the agent's or
  the tool's name, never on the shape of what it wrote
- The tablet and the phone are the two screens; a PC gets the tablet's
- Several servers federate over Tailscale (`/api/peers`). A peer may run an older
  version, and its absent field is unknown, not false
- Setup wizard: [hrdle/hrdle-setup](https://github.com/hrdle/hrdle-setup). What
  the main is told: [hrdle/space-template](https://github.com/hrdle/space-template).
  Neither is in this repository

## Where the Details Are

`.claude/rules/*.md` hold what each area needs. Claude Code loads one when a file
under its `paths` is read. **Any other agent has to open the one for its area
itself, before changing anything there.**

| File | Area |
|---|---|
| `agents.md` | Each agent's quirks, question readers, transcripts |
| `rex-and-sessions.md` | Rex, sessions, block moves, API conventions |
| `terminal.md` | Cell frames, xterm.js fallback, pane sizes |
| `frontend.md` | Screens, UI parts, i18n, keyboard shortcuts |
| `chat.md` | Transcript view, composer, dictation |
| `keyboard.md` | Hrdle's own on-screen keyboard |
| `files.md` | File viewer and editor |
| `main-spaces-viewers.md` | The main, spaces, viewers |
| `glasses.md` | Glasses app, simulator, Even AI, widget, setup wizard |
| `lan.md` | The companion app and the LAN it reaches |
| `speech-to-text.md` | Transcription and vocabulary |
| `notifications.md` | How a finished turn reaches a device |
| `service-and-update.md` | CLI, service, updates, herdr migration |
| `product.md` | How to describe Hrdle, the icon |

## Keeping This File Small

This file is loaded whole into every session. **Do not describe a component, a
service, a route or a hook here**, and do not add an entry because a feature was
added. The code is where that is read, and a comment at the top of the file is
where its reason belongs.

- A reason that belongs to one file: a comment in that file
- A constraint that spans files, or how an outside program behaves: a line or two
  in the rule for its area
- What every task needs, whatever it touches: here

When the behavior a line describes goes away, the line goes with it.

## Debugging

Frontend `console.*` calls are sent to the server and written to
`/tmp/hrdle-browser.log`, for phones and tablets without DevTools.

### Rex Server State

If all terminals show "Connecting..." / "Session exited", or the server will not
start (`error: the Rex server is not reachable`), check the Rex server first:

```bash
rex --autostart=false server status   # running? version, API revision, socket
systemctl --user status rex.socket rex.service   # Linux, after `rex server install`
journalctl --user -u rex.service      # its log there (`rex server logs` is for `rex server start`)
```

hrdle never starts a Rex server: it connects to `$REX_SOCKET`, else
`$XDG_RUNTIME_DIR/rex/server.sock`. Sessions live in the Rex server - restarting
hrdle never kills them; Rex saves them and, when it restarts, starts each agent
again from its trusted resume record.

**Pass `--autostart=false` to the `rex` CLI when checking from an agent's
shell.** By default the CLI starts a local server when it finds none, and a
server started that way starts with the environment of the shell that ran it (see the transcript section below for what that costs).

### Never test against the user's Rex server

The default Rex server is the one the user is working in. Their sessions are on
it, and one of them is usually the session doing the testing. A test that
creates sessions on it puts them in the user's list, and one that closes or
destroys the wrong id closes the user's work.

`rex server run` takes `--listen`, `--state-dir` and `--config`, and hrdle takes
`REX_SOCKET`, so a server of its own for a test should look like this - **but
this is not verified end to end**, so check what the test's hrdle lists before
trusting it:

```bash
rex --autostart=false server run --listen unix://<dir>/rex.sock --state-dir <dir>/state --config <dir>/init.lua &
(cd backend && REX_SOCKET=<dir>/rex.sock HRDLE_DATA_DIR=<dir>/data bun run src/index.ts -p 3457)
rex --autostart=false -S unix://<dir>/rex.sock server stop
```

Where the test does run on the user's server, keep to sessions it created, name
them so they are told apart (`t-...`), and destroy them when done. A session
closed through `DELETE /api/sessions/:id` stays in the list as `lost` (so it can
be resumed); deleting it a second time removes it.

**The dev server shares hrdle's own data directory** with an installed one
unless `HRDLE_DATA_DIR` says otherwise, so `SessionMetadataService` hands it the
user's remembered sessions and they appear in `GET /api/sessions` as `lost`.
Harmless to read, but do not mistake them for the test's own, and do not write
session metadata from a test run.

### An agent started under an agent's environment loses its transcript

Claude Code sets `CLAUDE_CODE_CHILD_SESSION=1` on its children. Panes are
children of the Rex server, so the marker reaches an agent in a pane only when
the Rex server itself was started from an agent's shell - which is what a bare
`rex` command does when no server is running:

```
me (Claude Code)  CLAUDE_CODE_CHILD_SESSION=1
      | `rex ...` with no server running starts one from here
rex server -> pane -> claude
                       \- judged a "child session" -> transcript saving OFF
```

The pane says `Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION
marker`, and nothing else does. The conversation works normally, so the damage
surfaces only when a restart tries to restore it and
`claude --resume <id>` answers `No conversation found with session ID`.

The same holds for any variable an agent's shell carries (`HERDR_PANE_ID`
included). Run Rex as the user service (`rex server install`), whose
environment is clean, and pass `--autostart=false` everywhere else.

### One worktree per task

Each task gets its own `git worktree`, cut from `origin/main` when the task
starts and removed once its PR is merged. There are no long-lived working
copies: one kept between tasks drifts behind `main` while nobody is looking,
and two agents sent into the same one overwrite each other's work. The main
checkout stays on `main`.

```bash
git fetch origin
git worktree add ../hrdle-wt/<topic> -b <type>/<topic> origin/main
cd ../hrdle-wt/<topic> && bun install

# once the PR is merged, from the main checkout
git worktree remove ../hrdle-wt/<topic>
git branch -d <type>/<topic>
```

**Run `bun install` first.** Worktrees share one `.git` but not
`node_modules`; without it `hono` fails to resolve and a pile of backend tests
fail in a way indistinguishable from real damage.

### Tests must take the data directory from `IDENTITY`

Tests that escape their writes to a temp directory do it by setting the data
directory env var, and a literal there (`process.env.HRDLE_DATA_DIR = tempDir`)
silently stops matching if the identity changes — the line then sets nothing and
the test writes into the **real** data directory. That shows up as
contamination, not as failure, so a green suite hides it. Go through
`IDENTITY.dataDirEnv`.
