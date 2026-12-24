# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Codex and other coding agents should use this file as the single source of repository guidance; `AGENTS.md` only points here.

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

## Architecture

### Monorepo Structure

```
backend/     # Hono API server (Bun runtime)
frontend/    # React SPA (Vite + Tailwind v4)
shared/      # Shared types and Zod schemas (types.ts)
glasses/     # EVEN G2 smart glasses app (EvenHub SDK, built to out.ehpk)
```

### Backend Services

- **RexClient** (`services/rex/rex-client.ts`) - The control connection to the Rex server: `rex.control.v1` JSON over a WebSocket on the server's Unix socket (`$REX_SOCKET`, else `$XDG_RUNTIME_DIR/rex/server.sock`). `ws` is a dependency only because Bun's own WebSocket cannot dial a Unix socket. One connection for the whole process, reopened when it drops, bootstrapped with `event_scope: 'all'` so block events (an agent's status, a block closing) reach `onEvent` listeners. Block methods are called as `block.method`
- **RexBackend** (`services/backend/rex.ts`, behind `TerminalBackend` in `services/backend/types.ts`; `backend` in `services/backend/index.ts` is always it) - A hrdle session is a Rex session, a tab is a window, a pane is a terminal block. Which agent runs in a pane, its state and its conversation id come from the agents' own reports: program status (OSC 7501), resume records (OSC 7577), and for Claude Code the file it keeps per process (`~/.claude/sessions/<pid>.json`, `rex-ids.ts`). An agent is started by typing its command into the block's shell (`initial_input`), so quitting the agent leaves the shell; the command is prefixed with `command` because a shell alias of the same name (pnpm's `pi`) would otherwise run instead, and Codex gets `--no-daemon` (see RexIntegrations). A prompt is a bracketed paste then Enter, refused while the agent reports `blocked`. A new pane is ready once its agent first reports a state (`waitForAgent`). A pane's directory is its foreground process's cwd; Codex makes its process unreadable (by Rex and through `/proc` alike), so its own resume record's `cwd` stands in (`panePath`), then another pane of the session. Reorder and rename write straight through to Rex (`session.move`, `session.set_label`), so hrdle stores neither
- **RexTransport** (`services/backend/rex-transport.ts`, types in `services/backend/transport-types.ts`) - The control session's transport: one block's live output over a data connection (`rex.data.terminal.v1`), input and size over the control connection. The snapshot that opens a data connection and the output after it keep the block's `TerminalMirror`, which answers `readScreen`, `read` and `getPane` while it is ready; `format` reads answer them otherwise (before the snapshot has arrived, for a block nobody streams, and `recent_unwrapped`). Structural events (`block_created`, `window_closed`, `active_window_changed`, `session_view_changed`, ...) re-read the session
- **TerminalMirror** (`services/terminal-mirror/`) - A copy of each streamed block's terminal, kept with Ghostty's libghostty-vt built to WebAssembly (`ghostty-vt.wasm`, embedded in the binary; `scripts/build-ghostty-vt.sh` rebuilds it, `NOTICE.md` carries its licenses). Rex keeps its screens with the same library, so the snapshot a data connection opens with, fed the same output, is Rex's screen: reading it costs no call to Rex, where a `format` read sends the whole scrollback each time. Rex marks a resize in the output as an APC (`ESC _ rex1;<token>;{"type":"resize",...}`), whose token is the last 8 bytes of the connection's WELCOME; one without it was written by the program and is only output. History is restored newest first to `MIRROR_HISTORY_ROWS` (the page scrolls back `READ_CAP` rows) and kept under 4 MiB, dropped a page at a time. A snapshot that cannot be read leaves the block on `format` reads
- **CellPush** (`routes/mux/cell-push.ts`, `services/terminal-mirror/cells.ts`, the format in `shared/cellwire.ts`) - For a page that asked for cells (`subscribe { cells: true }`), a block's screen goes out as binary frames of the cells that changed rather than as `viewport` text: a slot number (`cells-slot` names its block first) and a frame of styles, a scroll count and runs of cells, with a keyframe on the first send, a resize, a scroll offset and a reconnect. The live screen is read from the mirror's render state, which knows which rows changed; a scrolled offset and a block with no mirror are captured as text and parsed back into cells (`viewport-cells.ts`). At most one frame per 16ms and two unacknowledged per block: the page acknowledges on its animation frame (`cells-ack`), so a hidden page or a slow phone is sent the latest screen when it catches up rather than every one in between. Cell frames are the only messages compressed (`perMessageDeflate`, `<BINARY>_WS_DEFLATE=0` turns it off): Bun compresses only what `send` is asked to, and the JSON on the same socket stays as it was
- **ControlSession** (`services/control-session.ts`) - One instance per session for the terminal WebSocket. Owns the pane split tree, tracks the focused pane, holds one stream per pane (WS subscribe / first input only - read-only REST never opens one), scans frames for cursor position and alt-screen state, client lifecycle with 30s grace period. **Renders a single tab**: it filters to the active window, follows tab switches, and never merges tabs into one flat chain. `selectTab`/`createTab`/`closeTab` drive the tab set. Also `captureViewport`: viewport composition from the block's screen read (the visible rows at offset 0, a slice of the scrollback above them otherwise)
- **PaneLayout** (`services/pane-layout.ts`) - Hrdle-owned split tree: split/close/zoom/ratio adjust, rendered to tmux-convention `TmuxLayoutNode` rects for the frontend. Each client's screen is a different size from the server's own window, so the geometry the panes are sized to is decided here and shipped as cells. Zoom is this tree's, not Rex's `session.zoom_block`: the phone's one-pane-at-a-time view is a zoom here. **Which block sits where is Rex's**: when a session's arrangement changes there - a move here, or one made in Rex or from another device - the tree is taken over from Rex's (`adopt`), keeping the split ratios it already had for the splits that are still there
- **BlockMoves** (`services/block-moves.ts`) - Moving a block or a window, within a session, to another one or to a new one, and taking a move back for 60 seconds. Rex moves a block only within its session and carries only whole windows across, so a block that shares its window is first given one of its own: a placeholder block is made in a new window and the two trade places. The agent's process, its block id and its scrollback come through untouched, which is why everything kept per block (the draft, the chat or terminal view, the status clock) is keyed by the block and not by its session. Moves run one at a time; every step pushes its inverse, and a step that fails runs them back. **A session whose last block leaves is not closed but left out of the list** until the undo runs out, because closing it would take its id, label, theme and vocabulary with it. The placeholders in flight and the emptied sessions are journaled to `<dataDir>/block-moves.json`, and the next start finishes what a crash left. Nothing moves out of the main or into it, checked here whatever the page offers. `wasClosed` keeps a session closed for being empty from coming back as `lost`
- **LayoutGate** (`services/layout-gate.ts`) - Holds `ControlSession` back from reading a session while a move is between its steps, so a half-made arrangement reaches no screen
- **Session addressing** (`services/session-address.ts`) - **A session's id is Rex's session id (`session:<uuid>`), never its label**: the label is text a person edits, and the workspace-naming convention has every agent rewrite it twice per task, so addressing by it makes a session's address change mid-conversation - spoken replies 404 against a name that has just been rewritten, and the next thing said goes to a different session. A label is still *accepted* (`findSessionByAddress`), but an ambiguous one resolves to nothing rather than to whichever session sorts first, and the delivery paths say so instead of answering 404
- **LaunchdUpdateJob** (`services/launchd-update-job.ts`) - On macOS, the server registers the daily update job with launchd again a minute after it starts, waiting while that job runs (booting a job out kills it, and it may be the update that restarted this server). launchd keeps a code requirement for each job's program from when it was registered; `hrdle update` replaces the program and re-registers only the server's job, so the update job's next run was refused (`Unable to get updated LWCR`, exit 78) without a line in `update.log`, and auto update stopped
- **AgentIntegrations** (`services/agent-integrations.ts`, `services/rex/rex-integrations.ts`) - What makes each agent report which conversation a pane holds, for the agents that do not do it themselves (Claude Code, pi and Sakana Code do). Codex from 0.176 reports its own conversation to Rex and removes `OSC7577_TOKEN` from its environment, so its hooks cannot; it withholds the report for a launch `codex resume <id>` could not reproduce (`-c`, `-s`, `-a`, `--add-dir`, `--profile`, a `CODEX_HOME` other than `~/.codex`, a full-access sandbox, or a sandbox that could write to the Codex executable, as a working directory of `~` can), and such a pane has no conversation id at all. So nothing is installed for Codex: an older one is asked to update. Grok gets a SessionStart hook (`~/.grok/hooks/hrdle-rex.json`) running `rex-resume-hook.sh` from the data directory, which writes the agent's resume command to its own terminal as OSC 7577 with a MAC from `OSC7577_TOKEN`; the script climbs the process tree to the terminal. OpenCode gets a TUI plugin (`~/.config/opencode/hrdle-rex-resume/`, listed in `cli.json`) because its server is shared by every pane and only the TUI knows its terminal; `cli.json` is never created here, since OpenCode 2.x makes it by migrating `tui.json`. OpenCode 1.x reports no state to Rex, so it is asked to update rather than given a plugin. Antigravity CLI gets a plugin of its own (`~/.gemini/config/plugins/hrdle-rex/`) whose `SessionStart` and `PreInvocation` hooks run the same script: `SessionStart` alone runs only at the first prompt of a new conversation and misses one resumed or forked. The id is `rootConversationId`, because a subagent's hook names its own beside it. Rex only re-runs a resume command a trust rule names, so a marked block in `~/.config/rex/init.lua` adds the rules for Grok, Sakana Code and Antigravity CLI and keeps Codex's `--no-daemon`, followed by `server.config_reload`. Codex's rule also sets `detect`, because a resumed Codex reports itself only once it is next spoken to, and a second restart before that would lose it; Antigravity's does for the same reason. Sakana Code reports itself by full path (`~/.sakana/cli/current/sakana`), so its rule names that path rather than the command. Hermes reports its own resume command, but Rex refuses it (`program_differs`: the reporting process is Python, the command a launcher script), so a Hermes pane is not resumed when Rex restarts. Missing pieces are listed on the dashboard and installed by `POST /api/integrations/install` (the dashboard button, local server only) or `hrdle setup`
- **PaneState** (`services/pane-state.ts`) - `stripAnsi` / `detectPaneState` heuristics over a captured screen
- **ClaudeCodeService** (`services/claude-code.ts`) - Monitors Claude Code state from `.jsonl` files; active-session matching uses only the agent's own reported session id
- **RexVersion / RexUpdater** (`services/rex/rex-version.ts`, `services/rex/rex-update.ts`) - The Rex server's version on the dashboard, against the newest on its channel (`blob.superlogical.com/api/releases/rex/<channel>`, cached 6h), and the installed rex when it is newer than the running server, which keeps its version until it restarts. `POST /api/rex/apply-update` (the dashboard button, local server only) re-runs Rex's installer and restarts `rex.service`, or only restarts when the new rex is already installed; it answers 202 and `GET /api/rex/apply-status` reports the outcome. Only an install Rex's installer made for the account (`~/.local/bin/rex`) under its systemd user unit is updated here: a system package is updated by the system, and the Mac app updates itself. The restart ends every pane's program, so it is never automatic
- **RexReadiness** (`services/rex-readiness.ts`, `shared/rex.ts`) - Whether Rex is installed and its server set up, for `hrdle setup` (which runs `rex server install` where `rex` exists, and prints Rex's installer or the Mac app's download page rather than running a script from the internet) and for `hrdle update`, which does not cross into the Rex release line (`REX_REQUIRED_FROM`) on a machine without it. A server socket alone means ready. Without one, installed is `rex` on a login shell's PATH or where Rex's installer puts it (`~/.local/bin`, `/usr/local/bin`), or Rex.app on macOS, whose CLI sits inside the app and is not on PATH; `rex server install` is not supported there, and the app registers its server with launchd the first time it is opened
- **SessionHistoryService** (`services/session-history.ts`) - Reads past Claude Code session history and conversations
- **SessionMetadataService** (`services/session-metadata.ts`) - Persists session metadata (theme, STT vocabulary, last known sessions for recovery after reboot). Deliberately *not* session order or title — both live in Rex (order = session order, title = session label)
- **FileService** (`services/file-service.ts`) - File operations confined to a base directory by realpath. The file routes take the home directory as that base, or a live session's directory when the path lies outside home (`baseFor` in `routes/files.ts`) - the viewer reaches configs and other projects, never `/etc`. The read routes (`list`, `read`, `raw`, `download`) take `/tmp` as well, read only, because agents leave what they made for a person there and link it from the chat (Codex's `sandbox:/tmp/...`). A text file read whole carries its sha256 `hash`; a write sends it back and is refused (409 with `currentHash`) when the file changed in between, which is how an edit from the phone never silently undoes the agent's. Writes land on a symlink's target and keep the file's mode; delete takes a file or an *empty* directory only
- **FileChangeTracker** (`services/file-change-tracker.ts`) - Parses Claude Code `.jsonl` logs to track file changes
- **AnthropicUsageService** (`services/anthropic-usage.ts`) - Fetches usage limits from Anthropic API with 60s cache, 5min backoff on 429, in-flight request coalescing
- **AnthropicModels** (`services/anthropic-models.ts`) - Static metadata for Anthropic models (context size, pricing) used by cost/usage calculations
- **StatsService** (`services/stats-service.ts`) - Reads cached statistics from `~/.claude/stats-cache.json`
- **UsageHistoryService** (`services/usage-history.ts`) - Records usage snapshots to `/tmp/hrdle-usage-history.json` with 30s throttling
- **SystemMetricsService** (`services/system-metrics.ts`) - Collects CPU, memory, swap, and load metrics with history tracking (60 snapshots max), and disk usage for the dashboard. Swap and disk are read per platform: `/proc/meminfo` and GNU `df` on Linux, `sysctl vm.swapusage` and BSD `df -k` on macOS, where the disk is the Data volume because `/` is the sealed system volume
- **SessionMetricsService** (`services/session-metrics.ts`) - Per-session token / cost metrics aggregated from `.jsonl` logs. A transcript is read on from where the last read stopped, and only its lines that carry `usage` are parsed. A stretch over 1MB is read behind the caller, one file at a time, so the session list never waits for it: the usage is absent until it is known, never 0, and the next push carries it
- **CodexService** (`services/codex.ts`) - Codex CLI integration: spawns/attaches Codex sessions, watches state files
- **CodexConversationService** (`services/codex-conversation.ts`) - Reads Codex conversation transcripts and exposes them to the UI. A turn that ended in an error (a reached usage limit) shows it as an `Error: ...` turn, from `task_complete`'s `error`. The warnings Codex draws before a limit are not written to the rollout
- **TranscriptPages** (`services/transcript-pages.ts`, `services/conversation-part.ts`) - A thread agent's conversation read from its end, for the agents whose transcript is a JSONL file only ever appended to (Codex, Grok, pi, Sakana; each supplies a `TranscriptFormat`). The end that was sent is kept parsed (16 conversations or 64MB, least recently used first out, but never one asked for in the last minute: let go, it would be sent whole at its next poll), so asking again costs the lines written since; a cursor names the byte it starts at, so a restarted server reads on from there. The text at both ends of what was read is compared before reading on, since a file written over in place keeps its inode and can be longer than it was. A conversation opened more than 8MB behind what is held is read from its end instead. A page opens at the person's turn, or inside a long one, but never between a call and its answer (`calls`): Codex writes the images of a script's `view_image` calls only in the script's output. Agents whose rows change in place (OpenCode, Hermes, Antigravity) are read whole and answered with nothing when they are the same
- **CodexUsageService** (`services/codex-usage.ts`) - Tracks Codex token usage and rate-limit state
- **CodexHistoryService** (`services/codex-history.ts`) - Reads Codex rollout transcripts (`~/.codex/sessions`) and merges them into project history alongside Claude Code sessions. A thread's recap, in the session list and the history alike, is the `last_agent_message` of the rollout's latest `task_complete` (`readRolloutTail` in `codex.ts`); an interrupted turn has none, so the answer before it stays
- **AgentProviders** (`services/agent-providers.ts`) - Common `AgentThreadService` / `AgentHistoryProvider` interfaces for thread-based agents (Codex, Grok, ...). The session list and routes iterate provider maps (`threadServices` in `services/session-list.ts`, `agentHistoryProviders` in `routes/session-history.ts`) instead of hardcoding an agent; adding an agent = one `AGENT_PROVIDERS` registry entry in `shared/types.ts` + implementations of these interfaces
- **CachedSessionStore / StoreThreadService** (`services/agent-session-store.ts`) - The other half of the same four agents: each `*SessionStore` supplies only `scan()` and gets the 5-second cached `listSessions` / `findSession`, and each `*Service` supplies only `describe()` - the usage and recap read from its own records, given every wanted session at once so OpenCode can answer in one query - while the base matches ids and fills in the listing fields. Transcripts are read through `readFileTailSync` / `readFileHeadSync` (`utils/file-slice.ts`), a bounded slice of a file that can be many megabytes and is re-read on every sessions push
- **ListedHistoryProvider** (`services/agent-history-listing.ts`) - The history listing every agent whose sessions can be listed at once shares (Grok, OpenCode, pi): projects grouped by directory, a project's sessions, and search over directory, title and first prompt. Each agent's `*-history.ts` supplies only `listSessions` and `getConversation`. Project names shorten the home directory through `homeShortPath` (`utils/home-path.ts`), which knows macOS's `/Users/` as well as `/home/`
- **AgentUsage** (`services/agent-usage.ts`) - The dashboard's consumption summary for every agent without rate-limit windows (Grok, OpenCode, pi, Hermes, Sakana Code, Antigravity CLI): each agent reads its own store into `UsageTurn`s, and `aggregateUsage` turns those into the 24h/7d windows, per-model totals and session count of one `AgentUsageSummary` shape; `CachedUsage` is the 30s cache that never rejects. Rendered by one `AgentUsageCard`. A token kind or cost an agent does not record stays absent rather than 0
- **GrokService / GrokSessionStore** (`services/grok.ts`) - Grok Build (xAI) integration: scans `~/.grok/sessions/<URL-encoded cwd>/<uuid>/` (`summary.json` metadata, `prompt_history.jsonl` first prompts, `updates.jsonl` `turn_completed` token usage), resolves the latest thread per working directory
- **GrokHistoryService** (`services/grok-history.ts`) - Grok session history + conversation reader: parses `chat_history.jsonl` (user records with `prompt_index`, assistant `tool_calls`, `tool_result`) into Claude-shaped conversation turns
- **GrokUsageService** (`services/grok-usage.ts`) - Aggregates Grok token consumption (24h/7d windows, per-model, plan badge) from `turn_completed` records for the dashboard's Grok tab. xAI exposes no rate-limit windows locally, so totals are all it can show
- **OpenCodeService / OpenCodeSessionStore** (`services/opencode.ts`) - OpenCode (sst/opencode) integration, and the **only provider that reads a database instead of files**: sessions, messages and their parts are rows in `~/.local/share/opencode/opencode.db` (WAL) — there is no `storage/` tree. **Only OpenCode 2 is supported**: `session_v2` / `session_message` / `session_part` are read, and nothing else. 2.x copies every 1.x session across on its first start and leaves the old tables behind unwritten; 1.x itself reports nothing to Rex, so its store reads as empty and the integrations ask for an update. A message's role is its `type` (`system`, `synthetic`, `compaction` and `idle` rows are bookkeeping), user text is on the message, and an assistant message's parts are `session_part` rows when 2.x wrote it but inline in `data.content` when it was copied from 1.x. Opened readonly per query, following the `codex.ts` precedent. The `project` table's `global` row is a trap: a catch-all whose `worktree` mutates as other directories are visited, so `session.directory` is the only stable cwd. Subagent sessions carry a `parent_id` and are excluded — they are turns of their parent, not sessions anyone opened
- **OpenCodeHistoryService** (`services/opencode-history.ts`) - OpenCode session history + conversation reader. A `tool` part holds the call **and** its result in one row (`state.input` / `state.output`; in 2.x `name` / `id` and `state.content`, with an error as `{ message }` rather than a string), which the parser splits back across an assistant/user turn boundary because that is the shape `ConversationViewer` pairs by `toolUseId`; `reasoning`, `step-start` and `step-finish` parts are dropped
- **OpenCodeUsageService** (`services/opencode-usage.ts`) - Aggregates OpenCode token consumption (24h/7d windows, per-model) from assistant message rows for the dashboard's OpenCode tab. Like Grok it has no rate-limit windows to show, but unlike it **the cost is not our estimate**: OpenCode computes and stores a per-turn `cost`, so the figure is its own. Absent (never zeroed) when no turn in the window carried one; a genuine 0 is what free models report
- **PiService / PiSessionStore** (`services/pi.ts`) - pi (the terminal coding agent) integration: scans `~/.pi/agent/sessions/<cwd with / as ->/<timestamp>_<uuid>.jsonl`, one file per session whose first line is a `session` record (id, cwd) and whose later lines are `message` records or settings changes. Reads only the head (id, cwd, first prompt) and the tail (latest answer as the recap, the last assistant `usage` as the context) of each file, because a transcript can carry images. **Needs nothing installed in pi**: the file is what pi writes for itself. pi reports its own resume command to Rex, which is where a pane's id comes from. The context percent is measured against the window in `~/.pi/agent/models-store.json`, the catalog pi keeps for itself (`PiModelsStore`, keyed by provider *and* model id, since ids repeat across providers); a model with no window there gets no percent rather than a guessed one, and after a `compaction` record the context is unknown until the next answer, which is how pi's own footer treats it
- **PiHistoryService** (`services/pi-history.ts`) - pi session history + conversation reader. A tool's result is its own message with `role: "toolResult"` and the call's id, which is already the shape `ConversationViewer` pairs by `toolUseId`; `thinking` blocks ride on the assistant turn; `custom`, `custom_message` and settings records are not conversation. Records form a tree through `parentId` and are read in file order
- **PiUsageService** (`services/pi-usage.ts`) - Aggregates pi token consumption (24h/7d windows, per-model) from the `usage` every assistant message carries, for the dashboard's pi tab. Like OpenCode, the cost is pi's own per-turn figure, absent (never zeroed) when no turn in the window carried one
- **HermesService / HermesSessionStore** (`services/hermes.ts`) - Hermes Agent (Nous Research) integration. A session begun with `/new` inside a running TUI has no `sessions.cwd`; its directory is taken from the gateway's policy row, for the `local` platform only. Everything is in SQLite: `state.db` under `$HERMES_HOME` (default `~/.hermes`), plus one per named profile at `profiles/<name>/state.db`, and a session remembers which one it came from. The schema moves fast and its own docs call the column list abridged, so rows are read with `SELECT *` and picked apart in code: a dropped column costs a field, not the listing. Subagent, cron and kanban sessions, and sessions with no `cwd` (gateway chats), are not listed. Totals and cost are per session (Hermes's reported cost, else its estimate); there is no per-request context, so no context percent
- **HermesUsageService** (`services/hermes-usage.ts`) - Hermes token consumption for the dashboard's Hermes tab, from `session_model_usage`: one row per session, model and task with its request count, totals and cost, but no per-request record, so a row counts wholly at its `last_seen`. Every task counts (title generation, approval and background review are billed calls), turns are model requests, and a subagent counts as its parent session. The cost is Hermes's own: reported, else its estimate
- **HermesCommands** (`services/hermes-commands.ts`) - The chat palette for a Hermes pane: what Hermes's TUI completes for `/` (`slash_completions`), minus aliases and the commands Hermes itself keeps off a composer because they draw a terminal screen (`command_catalog`'s `desktop`). Hermes has no CLI that prints this, so its own interpreter is run with the bootstrap `hermes --print-runtime-command` prints and a few lines in place of the module; anything unexpected is an empty palette. `GET .../commands` answers by the pane's agent, and Claude Code's built-ins and `.claude` commands are offered to Claude panes only
- **CodexCommands** (`services/codex-commands.ts`) - The chat palette for a Codex pane. Codex prints no list of its slash commands and its app server has no method for one, so the built-ins are a list kept here, as Codex 0.177.4's `/` popup shows them, minus the screens the chat cannot drive (`/diff`, a pane beside the conversation; `/experimental`, toggled with space) and `/recap`, which answers only in a terminal cell. Its pickers and overlays (`/model`, `/permissions`, `/review`, `/status`) are read by `services/codex-panel.ts`: the key line offering `esc back`/`close`/`cancel` ends one, and it starts after the first two-blank-line gap below the last history bullet. `GET .../panel` picks the reader by the pane's agent, and the chat's `PanelCard` drives it with the same arrows, Enter and Esc `~/.codex/prompts` is no longer read by Codex; what a person adds is a skill, mentioned as `$name`, so skills come from `codex app-server`'s `skills/list` for the pane's directory and carry `sigil: '$'`, which the palette opens on
- **HermesPassthrough** (`services/hermes-passthrough.ts`) - Takes back the `HERDR_PANE_ID` / `HERDR_TAB_ID` / `HERDR_WORKSPACE_ID` entries an earlier setup put in every Hermes profile's `terminal.client_env_passthrough`, exactly those and nothing else, from a ledger in the data directory (`hrdle uninstall`, `hrdle cleanup-herdr`). Written through `hermes config set`, never by editing the YAML, **but never trusted**: on Hermes 0.23, `set` of an empty list over a non-empty one writes a file that no longer parses, and Hermes then runs on its defaults. So an empty list is written with `config unset`, and every write is read back and the file restored byte for byte when it does not say what was asked
- **HermesHistoryService** (`services/hermes-history.ts`) - Hermes conversations: rows are OpenAI chat messages (`assistant.tool_calls` JSON, `tool` rows with `tool_call_id`). Compaction archives rows and re-inserts live copies with the same `message_uid`, so rows are read in id order and a uid is shown once; the summary compaction injects (`_compressed_summary`) is dropped. `display_kind` is honoured: `hidden` rows are not shown, a message sent mid-turn (`steer`) loses the wrapper Hermes delivers it in, and any other user row the gateway wrote (a background process finishing, a delegation returning) is a one-line notice from its `display_text`. A turn begun by such a row is not notified
- **SakanaService / SakanaSessionStore** (`services/sakana.ts`) - Sakana Code (Sakana AI) integration. Sessions are listed from `~/.sakana/sessions.db`, because each transcript lives in the directory it ran in (`<project>/.sakana/sessions/<id>.jsonl`); the table's `title` is the first prompt and `name` the title. The context and its window come from the transcript's latest `token_usage`, written only when a turn ends, so the tail read widens through a long turn. The recap is the last answer without a tool call beside it, and without the annotations Sakana has the model append for itself (`<!--pragma[@std/session-title] ...-->`). **Needs nothing installed in Sakana**: it reports its state (app `sakana-code`) and its resume command to Rex by itself
- **SakanaHistoryService** (`services/sakana-history.ts`) - Sakana conversations: OpenAI chat messages (`assistant.tool_calls`, `tool` rows with `tool_call_id`), `compaction` (shown as a summary) and `turn_failed` (shown as the error). An image a tool showed the model is recorded as a user turn with a hash and no bytes, so it is read from the path the call named while the file still has that hash, and kept in the images directory from then on
- **SakanaImages** (`services/sakana-images.ts`) - Images attached to a prompt for Sakana Code. Its terminal takes no pasted image and its policy refuses to read one outside the project, so `RexBackend.prompt` copies each into `<project>/.sakana/hrdle-images/` (ignored by git, pruned after a week) and names the copies ahead of the text; the history turns those paths back into pictures
- **SakanaUsageService** (`services/sakana-usage.ts`) - Sakana token consumption for the dashboard's Sakana tab, from each turn's `token_usage`. The totals run from the start of the process, so a turn is the difference from the one before, and a total that went down is a resumed session counting from zero. No cost or limit is recorded; `/usage` in the chat shows the plan
- **SakanaScreen** (`services/sakana-screen.ts`) - What only Sakana's screen says: the progress line, the permission mode (the footer's last field) and the panels drawn in place of the input box (`/model`, `/effort`, `/status`, `/usage`). Shift+Tab goes between read-only and workspace-write; full access exists only in a session started with it and is not returned to, so it is shown and never offered
- **SakanaCommands** (`services/sakana-commands.ts`) - The chat palette for a Sakana pane: the built-ins its `/` popup shows, minus those that need the terminal, and the skills it reads (`~/.agents/skills`, and `.agents/skills` and `.sakana/skills` in its own directory)
- **AntigravityService / AntigravitySessionStore** (`services/antigravity.ts`) - Antigravity CLI (Google, `agy`, Gemini CLI's successor) integration, measured on 1.5.31. Everything is under `~/.gemini/antigravity-cli`: `conversation_summaries.db` lists the conversations (a row with a parent is a subagent's and is not listed), and `brain/<id>/.system_generated/logs/transcript.jsonl` is the transcript. It reports its state to Rex by itself, and **its last report and resume record stay after it exits**, so `RexBackend` calls a pane Antigravity only while the process that made the report runs, and takes the conversation id only from that process's record. The context is the last answer's prompt against the 512k tokens where it compacts, for Gemini models only; after a compaction it is unknown until the next answer
- **AntigravityTranscript** (`services/antigravity-transcript.ts`) - The transcript only grows: after `/rewind` the next prompt reuses an earlier `step_index`, and everything from there on was taken back (`readSteps`). A result names no call; it is the step after the response by the call's place in it. A turn that failed leaves only a gap, and why is read from the conversation's own database (`conversations/<id>.db`, protobuf)
- **AntigravityHistoryService** (`services/antigravity-history.ts`) - Antigravity conversations. Arguments take the names the viewer's cards read (`CommandLine` is `command`, `Target` / `Replacement` the diff's two sides), and `ask_question` is rewritten into the shape of Hermes's `clarify`, so the viewer's question card draws it. Pictures are copied from the conversation's directory into the images directory. Its answers link files as `file:///path#L10-L20`, which the chat opens in the file viewer (`utils/antigravity-file-links.ts`, for that agent only)
- **AntigravityScreen** (`services/antigravity-screen.ts`) - What only Antigravity's screen says: the progress line, the mode (the first field on the footer's right, or the empty input box's placeholder where a narrow footer drops it) and the panels drawn under the input box (`/model`, `/config`, `/context`). The rating it now and then asks for takes the input box's place and swallows a prompt, so `RexBackend.prompt` skips it first. `--dangerously-skip-permissions` leaves no mark on the screen and reads as manual
- **AntigravityUsageService** (`services/antigravity-usage.ts`) - Antigravity token consumption for the dashboard's Antigravity tab, from the usage on each response, those a rewind took back included. Subagents are left out, and no cost or limit is recorded; `/usage` in the chat shows the quota
- **AntigravityCommands** (`services/antigravity-commands.ts`) - The chat palette for an Antigravity pane: the built-ins of its `/` popup that the chat can carry through, and the skills it reads (`.agents/skills` from the pane's directory up to its repository's root, `~/.gemini/config/skills`, `~/.agents/skills`, `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`)
- **SttUsageService** (`services/stt-usage.ts`) - speech-to-text consumption by the glasses, **recorded rather than aggregated**: Groq has no usage endpoint and reports remaining quota only in `x-ratelimit-*` headers on a transcription response, so a request not written down as it happened is unrecoverable. `routes/glasses.ts` records on the way past (before the status is acted on - a 429 still spends quota - and without awaiting it), into `<dataDir>/stt-usage.json`. Tracks requests (capped per day) and audio seconds (capped per hour, and what the API is priced on) separately, because the two ceilings empty on different clocks. Cost is an estimate at the list price per hour of audio, never a billed figure. Named for the job rather than for Groq now that speech can be sent anywhere, but **only the billed target actually reaches the tally**: the record calls sit under `target.billed`, so a wearer using a custom endpoint exclusively sees an empty card
- **PaneQuestion** (`services/pane-question.ts`) - The question a pane waits on as data another program can relay and answer, behind `GET/POST /api/sessions/:id/blocks/:blockId/question|answer`. **Only screens with a reader of their own**: Claude's picker read by its frame - the `☐` chips, or from Claude Code 2.1.339 the `Ask ·` header, down to the footer (Claude Code does not write an open `AskUserQuestion` to its transcript until it is answered, so the screen is the only source), and Hermes's clarify panel read off its CLI screen (`pane-readers/hermes.ts`) - its open question reaches no transcript either, and the reader reads the panel's shape rather than its catalog wording, which is translated. Codex's approval prompt is read off its screen too (`pane-readers/codex.ts`): what tells it from the pickers drawn in the same place is that every row ends in the key that answers it (`(y)`, `(p)`, `(esc)`), and it is answered by those keys; the Esc row declines and takes optional text, sent as a prompt after it. Served as `kind: 'permission'` with what it would run as `detail`. Claude's permission prompt is read by its frame too (`pane-readers/claude-permission.ts`: the solid rule above, `Do you want ...?` right above row 1, `esc to cancel` ending the last line, whichever case and position the version draws it in; wrapped rows rejoined by the pane's width) and served as `kind: 'permission'` with the tool's `title` and `detail`. Its id covers the detail, because two Bash prompts ask the same question with the same rows. Its `No` row takes optional `text`, sent by walking to it and pressing Tab (`Tab to amend`). Sakana Code asks one thing, before it starts: whether to trust a directory with an `AGENTS.md` or skills (`pane-readers/sakana.ts`, answered with `y` or `n` and Enter). It reports no state to Rex until then, so `RexBackend` reads the screen of a `sakana` process that has not reported and calls the pane `blocked` while the prompt is up. Antigravity CLI's dialogs are read by `pane-readers/antigravity.ts`: a heading over a rule, the numbered rows, and a line of keys. An approval and the folder trust prompt (no heading, no numbers, answered with a walk) are `kind: 'permission'`, its `ask_question` a question. `Tab` on the plain `No` row takes words, except on the prompt for reading a file, and while someone is writing them at the terminal the read is `none`, because that field takes every key; a question's own text field left open is closed with Esc before the answer. Other agents' prompts answer `unsupported`/`none` rather than a shape-matched guess, because a guess handed to a program is relayed to a person as fact. The keys (digits, the walk to a multi-select's text field, the Submit walk re-measured after the field) are planned here, one keystroke per write. The glasses still carry their own copy of that knowledge
- **GlassesWidget** (`services/glasses-widget.ts`) - The G2 dashboard widget's lines, served at `GET /api/glasses/widget` (`?lang=ja|en`, else the server's locale). The widget is declarative: the Even app fetches the JSON every 60s or more and drops each string into a text container, with no expressions and no measuring, so grouping (`shared/board-groups.ts`, the board's own), truncation and the 512-byte cap are decided here. The card leads with what is waiting on the wearer, the expanded view with every group; then one empty line, then the main's reply in the lines left. The card ends with Claude's usage windows (the expanded view's `usage`) on its last row when they could be read, taken out of the reply's lines rather than the layout's, so it needs no ehpk. The card's rows are measured with the panel's own advances (`splitLines` from `glasses/src/metrics.ts`, the breaker the widget emulator uses), because a unit estimate has to err short and the row it wastes shows as a gap above the usage line. **The app does not fetch this URL directly**: the packer takes `data.endpoint` as one absolute URL for every install, so it is the relay (`IDENTITY.relayUrl`, [hrdle/hrdle-relay](https://github.com/hrdle/hrdle-relay)), which answers `302` to the server named in `u` - the address the setup screen stored in the app's host store, read by the Even app as widget config (`glasses/widget/`, emitted by `glasses/vite.config.ts`). The phone follows the redirect from inside the tailnet; the relay stores nothing. The language goes the same way, written to the host store by `startGlassesMode`. The app sends no `Authorization`, so a password-protected server answers it 401
- **EvenAgent** (`services/even-agent.ts`, `routes/even-agent.ts`) - Even AI's custom agent, answered by the main: `POST /api/even-agent[/v1]/chat/completions` (and the base URL itself), OpenAI chat shape, JSON or SSE as asked. The Even app calls from the phone, so a tailnet address works; before saving it GETs the URL as typed and treats anything but a 2xx as "could not connect", so `GET /api/even-agent[/v1][/models]` answers a model list (401 for a wrong token). Every prompt it sends the main starts with `EVEN_AI_MARKER` (`[Even AI]`, `shared/types.ts`), which tells the main's Claude the words were spoken on the glasses, and `ConversationViewer` draws that turn and the main's last words after it (what went back, drawn as Markdown like any reply; only the copy returned to Even is stripped to plain text, by `replyPlainText`, which keeps its line breaks and a numbered list's numbers, and is not shortened: the lens was measured showing 5,700 characters / 14KB whole) as one card in the G2's look (`EvenAiCard`, `.even-ai-card`: the card carries `data-palette="phosphor"`, so it is lit with the Phosphor theme's tokens whatever the theme, Mono excepted; its heading has the time only when the transcript dated the utterance), hiding the reply's text rows while keeping its tool calls. The card is chosen by the marker alone (`utils/even-ai.ts`). The latest user message goes to the main's Claude pane through `promptPane`, and the answer is the main's first reply written after it, once the pane stops working - or a "still working" line at 280s, under the ~300s the Even app waits. Bun's `idleTimeout` (120s, and at most 255) would close the request first, so a space (JSON) or an SSE comment goes out every 20s while it waits. The app can send one utterance twice milliseconds apart; the second shares the first's wait. Its own bearer token in `<dataDir>/even-agent.json` (0600, made on first use, deleting the file revokes it), not the server password, so the route is outside the password middleware. The settings screen (`settings/GlassesPage.tsx`) shows the URL and the token to copy and can make a new token, through `GET /api/even-agent/config` and `POST /api/even-agent/token/rotate`, which are behind the password; with the main off it shows neither, since nothing would answer. **The token is a prompt to Claude Code as the owner**, so the endpoint is for the tailnet only: never expose this port through Tailscale Funnel or a tunnel to reach it from Even's cloud - that publishes the whole API, `/config` included, on a server with no password. One ask is in flight at a time (a second is told the main is busy), a request whose client has gone stops polling, a reply is taken only if it is stamped after the prompt, the body is capped at 64KB and the utterance at 2000 characters, and the token file is reissued only when it is missing, never on a failed read. The protocol is read off the app rather than documented, so each request's shape (model, stream, roles, keys - never the words) is logged
- **GlassesDevice** (`services/glasses-device.ts`) - The G2's battery for the dashboard card. Only the glasses app can read it (`onDeviceStatusChanged`), so it sends `glasses-device` over `/ws/mux` on each change and the reading lives as long as that socket: a level left after the app was killed would be one nobody is measuring. The SDK fills an absent field with its zero, so the app sends no level of 0 and `charging` only as `true`. Whether the card shows at all is the app having ever connected here from a device, kept in `<dataDir>/glasses-device.json` with the last reading, which the card shows (dated, fainter as it ages) when no app is reporting. The same file keeps a week of readings for the card's graph, one per change, with a break whenever the last reporting socket goes, so an unmeasured stretch is a gap rather than a level held flat. Overlaid on the cached dashboard payload like the system metrics, because it changes the moment the app goes
- **PhoneLocation** (`services/phone-location.ts`, `routes/location.ts`, the app's side in `glasses/src/location-reporter.ts`) - The phone's position, for the main to read with `hrdle location`. Only the glasses app runs on the phone and talks to this server, so it is the reporter, and **only when asked**: `GET /api/location` sends `location-request` to the glasses on a device (never the simulator, whose desk would answer for the phone) and waits up to 20s for the app to take one fix with `getAppLocation` and `PUT` it; two reads at once share one request. Switched on by `shareLocation` in the glasses settings (off by default), and the PUT is refused while it is off. The answer says whether the phone replied (`request`: `answered`, `no-app`, `timeout`, `not-asked`); without a reply it carries the last fix, if any. One fix is held in memory, no history and no file; switching sharing off forgets it. Past 30 minutes it is reported as stale. Nothing logs a coordinate or sends one elsewhere
- **SttRequestResolver** (`services/stt-request.ts`) - The one place that decides what a transcription carries: `resolveSttRequest({ sessionId, lang })` returns the model, the language, the vocabulary prompt, each value's source and how the prompt was composed. `routes/glasses.ts` calls it once for `/stt` and serves it verbatim from `/stt-preview`, so the settings screen, the simulator and the terminal all read the object the transcription itself uses. Composition stays in `stt-prompt.ts`; the key stays out of the return value, because it is write-only
- **LocalStt** (`services/local-stt/`) - Speech to text on this machine: [speech.cpp](https://github.com/nyosegawa/speech.cpp)'s `speech worker` with the Haas Japanese model (Q4_K), the third target of `sttTargets()`. Nothing of it ships with hrdle: `install.ts` downloads both on request from the settings screen into `<dataDir>/local-stt/`, checked against the digests pinned in `catalog.ts`, which lists a platform once the engine has been run on it (linux-x64). A release that pins another engine or model replaces an install at start (`upgrade`), in the background and off the settings screen: the old one transcribes until the new one is in place, and a failure leaves it there for the next start to try again. A server run from source does this only with a data directory of its own. `worker.ts` is a child process on JSON lines rather than the engine's HTTP server, because it exits when its stdin closes and so cannot outlive hrdle under `KillMode=process`, and it opens no port. Started by the first utterance (half a second), stopped after 15 idle minutes, started again after a crash. Recordings over 30s are cut at a pause (`audio.ts`): the model hears a request whole, at a cost that grows with the square of its length. It takes keywords with **readings** instead of a prompt (`keywords.ts`), which each utterance carries. A name read like an ordinary word is written into ordinary phrases too (`ハードルが高い` as `Hrdleが高い`), so the phrases in `ORDINARY_PHRASES` are put back afterwards; a person or animal called by such a name is not, which is why a name like that belongs to the workspace that says it and never to a shared list
- **ConversationImages** (`services/conversation-images.ts`) - Images a tool returned, taken out of a conversation before it goes over `/ws/mux` and written to the images directory under a content-hash name; the message carries `filename` instead of base64. A transcript keeps every screenshot an agent read, and base64 in a page of the chat would be megabytes a phone on mobile data has to receive before it draws anything. A peer's images are read through `GET /api/images/peer/:peerId/:filename`. The REST history keeps the bytes
- **MediaTicket** (`services/media-ticket.ts`) - How `<video>`, `<audio>` and `<img>` read a file on a server with a password: an element sends no token, and fetching the file into a blob would download all of it before the first frame. `POST /api/files/ticket` (behind the login) signs one raw URL, this server's or a peer's, for six hours; `fileAuthMiddleware` takes the ticket in place of the token for that file on `/files/raw` and nothing else. What may be read is still `readBaseFor`'s to say
- **ConversationWatcher** (`services/conversation-watcher.ts`) - Watches a Claude Code `.jsonl` and emits conversation updates to subscribed WebSocket clients. **A subscribe is sent the end of the conversation, not the whole**: about 150 messages read back from the end of the file (`readLinesBackward` in `utils/jsonl-tail.ts`) and started at a turn, so no tool result opens a page without its call. The rest is read a page at a time as the reader scrolls up (`load-older-conversation`, by the byte offset the page above begins at). A long session's transcript is tens of megabytes and four thousand messages: sent whole it was 4.7MB, four seconds on fast 4G before the chat drew anything. Lines written after the subscribe are read from where the last read stopped
- **ProgramStatus** (`services/rex/program-status.ts`) - The state of a program that reports OSC 7501 without being an agent in `AGENT_PROVIDERS`. It is `programStatus` on the pane, never `agentStatus`, and `agent` stays absent: everything that reads those two goes on to assume a transcript, a prompt or a question reader. The session list turns it into `indicatorState`, `unseen` and `statusSince`, with the program's own name as `program`, and a session takes it only when it has no agent; the chat stays off. Over a program's several records, `blocked` outranks `working`, and otherwise the one without an id speaks. **Rex keeps `done` and `error` after the program exits**, so a record counts only while its `owner.pid` is the foreground process or one it was started from. One owned by the pane's own shell is left out, because the shell outlives every command
- **RexTurnNotify** (`services/rex/rex-turn-notify.ts`) - Notifications from the agents' own status reports, with nothing installed in any agent: a pane going to `done` is posted to `/api/notify` in-process as a `Stop`, one going to `blocked` as the `PostToolUse`/`AskUserQuestion` that marks a question, with the agent's one-line `msg` as the text. OpenCode reports `idle`, not `done`, when a turn ends, so for OpenCode alone `idle` after `working` counts as `done`; every other agent reports `done`, and `idle` only for a turn the person stopped, which is not notified. Codex, Sakana Code and Antigravity CLI end a failed turn with `error`, which `stateOfStatus` (`rex-ids.ts`) reads as `done`, for those agents only. Codex reports no `msg`, so its `Stop` takes the answer from the rollout's latest `task_complete` (`readCodexTurnEnd`), or the error the turn ended in, and only when that is under two minutes old. A report is held a second for the summary that follows it as a second record, and one followed within that second by another state is not notified. A question replaced by one with other words, with no other state between them, is notified again; the same words again are not. Events sent while the connection to Rex was down are not sent again, so once it is back each block already seen is read once and a change is notified as if reported; a block not seen before is left alone, since what it stood on is unknown. A program that is not one of our agents is notified under its own name (`kimi-code: ...`), for its root record only: `done` and `error` even when it has already exited, `blocked` while it stands, and never `idle`, which the specification gives to work the person stopped
- **NotifyHookCleanup** (`services/rex/notify-hook-cleanup.ts`) - Migration code, deleted a month after the Rex release: on start, the installed binary takes its own `notify` hooks out of `~/.claude/settings.json`, `~/.codex/hooks.json` and `~/.kimi-code/config.toml` (copied to `<dataDir>/notify-hooks-backup/` first), because a hook still posting a `Stop` would notify each turn twice. A server run from source does nothing, so a dev server cannot take hooks away from an installed one
- **UnitHerdrCleanup** (`services/rex/unit-herdr-cleanup.ts`) - Migration code, deleted with NotifyHookCleanup: on Linux the installed binary takes `herdr.service` out of its own systemd unit's dependencies (copied to `<dataDir>/unit-backup/` first) and reloads systemd. The setup before Rex wrote `Wants=herdr.service`, which `hrdle update` does not rewrite, so each restart of hrdle started herdr again and herdr resumed every agent it had saved, beside the same conversations on Rex
- **MigrateRex / CleanupHerdr** (`commands/migrate-rex.ts`, `commands/cleanup-herdr.ts`, `commands/herdr-paths.ts`) - Migration code, deleted a month after the Rex release with its CLI verbs. `migrate-rex` makes each workspace in herdr's own saved state (`session.json`) again as a Rex session - label, order, tabs, splits, each pane's directory - starts each agent on its own conversation, and carries the session's theme and speech vocabulary to the new id (`copySessionMetadata`); `--apply` is refused while herdr is running. A workspace already on Rex is skipped: a session has its label, one of its conversations is open in a block, or (herdr stopped) one was written to after herdr last saved, which is a workspace moved and closed since `cleanup-herdr` lists what the herdr setup left (herdr's agent integrations, its supervised server, Hermes's `HERDR_*` passthrough entries) and takes them back only with `--apply`, keeping herdr itself and its state so it can be started again. The dashboard lists the same steps on each machine's card (`herdrLeftovers`, cached ten minutes) with the command to copy rather than a button
- **PaneStatusClock** (`services/pane-status-since.ts`) - When each pane entered the status it is in, for the board's age column. Rex reports a status, not when this server should date it from, so this is the server noting when it saw a change - from Rex's events (`startPaneStatusClock`, through `backend.onPanesChanged`, always on, because the session list is only built while a client is connected and would date an overnight finish from the next page load) and from each list build. **A pane's first sighting has no time**: it was already in that state when the server started. A finished pane borrows its transcript's last write; one still working shows nothing until it next changes
- **SeenState** (`services/seen-state.ts`, `routes/mux/viewing.ts`, the page's side in `frontend/src/utils/viewing.ts`) - Which finished panes a person has looked at, for every device at once, in `<dataDir>/seen-state.json`. Rex has no such thing: it keeps `done` until the program reports something else, focusing or typing changes nothing, and the specification leaves it to whoever shows the state. A mark names the finish by the time Rex stamped on it (`finishedAt` on the pane), so it outlives a restart of this server and the next finish is unseen again. Claude Code reports `done` twice, the second time with its summary 1 to 2 seconds later, so a later stamp within a minute is the same finish unless the block was seen working in between. **Only the page knows what is on screen**, so it sends `viewing` with its blocks: the ones drawn for a second, with nothing over them (the list, the file viewer, a space), on a visible page somebody has touched in the last five minutes. A monitor that is off and a laptop waking with its lid shut both keep a page "visible", and the next touch counts at once. A driven browser (`navigator.webdriver`) sends nothing, and neither the simulator nor a page whose heartbeat is late counts. The glasses count when a session is picked with the ring, and only where it has one agent, because that message names no pane. A peer's panes are the peer's to remember: the page showing them is connected to it. `blocked` is untouched by all of this, and so are notifications
- **ClaudeBackgroundReader** (`services/claude-footer.ts`) - Background work as Claude Code's own footer counts it (`auto mode on · 1 shell`), read from the pane's screen because that line is the only place the count is published. Only what sits under the input box's bottom rule is footer - the same words above it are conversation. Read off the list's critical path: 22 panes took 110ms, so a build takes the last answer and starts the next read without waiting
- **ClaudeMode** (`services/claude-mode.ts`) - Claude Code's permission mode from the same footer (`manual mode on`, `accept edits on`, `plan mode on`, `auto mode on`, `bypass permissions on`), and `cycleToMode`, which presses Shift+Tab until the footer agrees rather than counting presses - the cycle's length depends on how the session was started
- **SlashCommands** (`services/slash-commands.ts`) - The person's own commands (`.claude/commands/**.md`, `a/b.md` is `/a:b`) and skills (`.claude/skills/*/SKILL.md`, minus `user-invocable: false`) for the chat's palette; a project's definition shadows the user's. Plugins come from Claude Code's own `plugins/installed_plugins.json`, enabled by `enabledPlugins` in the user's then the project's settings, and are named `/plugin:name` as Claude Code names them; a `project`/`local` install counts only in its own project directory
- **MainSettings / MainWorkspace** (`services/main-settings.ts`, `services/main-workspace.ts`, `services/main-folder.ts`) - The main: one folder (default `~/main`) whose session is kept first in Rex's order and shown as "Main". A server setting in `<dataDir>/main.json`, **on by default** where Claude Code is installed (no file yet means on) and switched off from the settings screen; `HRDLE_MAIN=0` hides it altogether. A one-time tutorial step on the main's card (`mainCard` in `Onboarding.tsx`, its own storage key) says where to turn it off, because the main arrives with an update for people who finished the rest of the tour long ago. **The main is the folder, not a workspace id**: the workspace is found by its cwd (the stored id is only a hint), created when missing, and started with `claude --continue` when the folder has a conversation. Switching on and server start also start Claude Code in a found workspace with no agent; the list build only repairs presence and order, in the background. Off leaves the workspace and the folder as they are. `CLAUDE.md` in the folder is written once and is the person's; `.claude/rules/*`, `.claude/skills/new-space` and `.claude/skills/new-viewer` are hrdle's and rewritten when they differ. The template's sample spaces go into `spaces/<name>/` once each (recorded in `.<binary>/samples.json`): a deleted sample stays deleted and an existing space of that name is left alone. A start with no conversation to continue is the main's first, and it is sent the template's `greeting` once Claude Code accepts input (waiting out the folder trust question); the chat leaves that prompt out, so the person opens onto the reply. **Their text is not in this repository**: it lives in [hrdle/space-template](https://github.com/hrdle/space-template) (`IDENTITY.templateRepo`), and `services/main-template/template.ts` takes the newest tag whose `runtime` equals `TEMPLATE_RUNTIME`, at start and daily, cached in the data directory, falling back to the copy bundled under `services/main-template/bundle/`. So changing how the main behaves is a tag there; refresh the bundle with `bun scripts/vendor-space-template.ts <checkout>`, and set `<BINARY>_SPACE_TEMPLATE_DIR` to a checkout to work on it against a dev server. Raise the runtime on both sides only when the contract with a space's code changes. The folder must lie strictly inside home, because `.claude/rules` in home itself would apply to every session. The main links the workspaces it mentions as `/?workspace=<id>` (`utils/workspace-link.ts`): in the chat such a link is that session's chip, with the lamp of its group on the board (`WorkspaceLinkChip`, from the session list of the server whose chat it is; none for a session the list does not hold), a tap opens that workspace in place, and the same URL opened from outside opens the app at it. Its card in the list leads with its latest reply (`services/main-reply.ts`, a fenced block dropped whole) and counts the other workspaces waiting on the person or working, in the color the long-press menu sets as a surface rather than a stripe
- **SpaceHost** (`services/spaces/`) - Spaces: small web apps the main writes into `spaces/<name>/` of its folder (`app.ts` default-exporting a Hono app, `schema.sql`, `index.html`, `space.json`). Each runs in **its own process**, started on its first request, reached over a Unix socket and restarted when one of its `.ts`/`.js`/`.sql`/`.json` files changes, so agent-written code never runs inside hrdle. The process is the runner in `space-runner-source.ts`, written to the data directory and run with hrdle's own executable (`BUN_BE_BUN=1` makes the compiled binary act as bun); it hands the app a D1-shaped `env.DB` over `data.db`, so a space is written against Cloudflare's API. It gets a minimal environment (no keys), and exits when its stdin closes, because systemd's `KillMode=process` would otherwise leave it running after hrdle stops. Packages come from Bun's auto-install, which a `node_modules` folder turns off. The template and the `new-space` skill come from the template repository, written into the main's folder by `main-folder.ts`
- **Viewers** (`services/viewers/`, `routes/viewer-frame.ts`) - Viewers: static pages the main writes into `viewers/<name>/` of its folder (`index.html` plus what it loads, and `viewer.json` with `title`, `description`, `extensions`, `mimeTypes`) that draw a file the person opens, **read-only and with no server side**. The file never reaches the viewer through the network: the app frames the page and posts the file to it (`viewer:file` with `text` or `bytes` and the theme's colours; a viewer may post `viewer:ready` to ask again), so a peer's file opens in a viewer of this server, as its bytes are already in the page. The frame is two documents served from the app's port under `/api/viewer-frame/<token>/<name>/`, outside the password middleware because a frame sends no token: the URL carries an HMAC grant for one viewer and the app's origin, good for 12 hours. Both carry `sandbox allow-scripts` in their CSP, so they are opaque origins even opened on their own; the viewer's CSP allows no connection and loads only from its own folder, `blob:` and `data:`; the wrapper exists for its `frame-src`, which stops a sandboxed frame navigating itself to a URL carrying the file. **This guards against accidents, not against a viewer written to leak**: a viewer is the main's code and trusted as a space is (the main reads every file with its own shell, and a space reaches the network freely). It stops a renderer following an image URL in the file or a library loading from a CDN. Measured in Chromium and not stopped: WebRTC, `<link rel=prerender>` (whose URL can carry the file's text, so a file's own script, in a viewer that draws it with `innerHTML`, can send that file; the app gives each file a frame of its own, so not the ones opened before or after it), and `postMessage` to other frames on the page (a space, a chat card). So a file that may hold a secret (`utils/sensitive-files.ts`: `.env*`, keys and their backups, `~/.ssh/`, shell rc and history files, agent settings and the like) opens built-in whatever was chosen for its type. **If viewers ever come from anyone but the main, revisit this premise first.** `frontend/tests/e2e/responsive/external-viewer.spec.ts` serves these exact headers on the full Chromium build (the headless shell has no NoStatePrefetch) and counts what reaches a real listener, against a control page that reaches it every way
- **AuthService** (`services/auth.ts`) - Password-based authentication with session tokens
- **PeerRegistry** (`services/peer-registry.ts`) - Persists peer server metadata to `peers.json` (with mutation locking), records per-peer success/failure state
- **PeerAuth** (`services/peer-auth.ts`) - Proxy login to peer servers (`POST /api/auth/login`), stores JWT tokens for subsequent API/WS calls, marks peers `unauthorized` on 401
- **PeerDiscovery** (`services/peer-discovery.ts`) - Scans the Tailscale tailnet (`tailscale status --json`) and probes each peer's `/health` in parallel to find running Hrdle instances. The probe port comes from `IDENTITY.defaultPort`. A literal there stops matching the moment the identity changes, and the failure is silent: a tailnet full of installs discovers nothing
- **Discovery** (`services/discovery.ts`) - One plaintext endpoint, `GET /whoami`, on `port + 1`, answering with the server's Tailscale FQDN, product name and version and nothing else. It exists so a phone can be told `91.210.90` instead of `https://beelink-arch.tail4459c9.ts.net:5924` — **plaintext is the requirement, not a shortcut**: the certificate is issued for the FQDN, so reaching the machine by IP or short hostname fails TLS, and `fetch` has no way past a certificate error the way a browser's warning page does. One unverified request buys the name; everything after it is ordinary verified HTTPS, and a tailnet caller's packets are inside WireGuard regardless. Only callers on a private or CGNAT address get an answer. `100.` is the only part of a Tailscale address that can be dropped — the second octet onwards is allocated per node, not per tailnet
- **PeerUrl** (`services/peer-url.ts`) - SSRF guard for peer URLs: only allows Tailscale hosts (`*.ts.net`, CGNAT `100.64.0.0/10`, ULA `fd7a:115c:a1e0::/48`)

### Key API Routes

The API follows Rex's hierarchy, session > window > block, with ids in the URL: create is POST, change is PATCH or PUT, remove is DELETE, and a verb stays in the path only for what is not a resource (`input`, `keys`, `prompt`, `answer`, `split`, `resume`). `/api/sessions` is `routes/sessions.ts` (sessions and their prompt) with `routes/blocks.ts` (`/:id/windows/*`, `/:id/blocks/*`) mounted inside it; a request for a peer's session id (`peer:<peerId>:<id>`) is forwarded whole by one middleware there, whatever follows the id. An agent's own conversations are `routes/conversations.ts`, mounted at `/api`. The list itself is built in `services/session-list.ts` (`buildSessionsList`, and the indicator mapping), shared by `GET /api/sessions` and the WebSocket push. It is built one at a time: whoever asks during a build shares the one after it (`utils/one-at-a-time.ts`), so an answer is never older than the change that was made before asking.

`GET /health` answers `{ status, version, api: 2 }`. `api` is the API's generation, read by the glasses to choose their dialect: absent means a server that still says panes and tabs.

**Sessions** (`/api/sessions`):
- `GET /` - List all sessions with agent state and their blocks (`blocks`, and `windows` / `activeWindowId` when there is more than one window)
- `POST /` - Create a session (`{ name?, workingDir?, agent?, initialPrompt?, wait? }`). With `workingDir`, the session opens there and the agent's command is typed into its shell; it accepts input once it first reports a state of its own, and a `blocked` first report (a folder trust question) means the prompt is not typed over it. `wait: true` answers only once it is ready and `initialPrompt` has gone in, reporting `agentReady` / `agentError` in the 201 - the session exists either way. `agent` is `claude` when absent; `shell` opens a shell and starts nothing in it, answers `wait` at once with no `agentReady`, and is refused (400) beside an `initialPrompt`, which would run as a command. It is a value of `agent` and not an `AGENT_PROVIDERS` entry, so a server that predates it answers 400 rather than starting Claude. The name is a label: free text, not unique, never the id
- `GET /:id` - Get session details
- `PATCH /:id` - Change it: `{ title?, theme?, index? }`. `title` renames its Rex label (not unique; the id does not change, and an empty title is refused); `index` moves it in the display order, which is Rex's session order - hrdle stores none of its own, and the main stays first
- `DELETE /:id` - Close session
- `POST /:id/resume` - Resume the agent's conversation in this session
- `POST /:id/prompt` - Send a prompt (`{ text, images?, blockId? }`) to the session's agent: the block named, else the focused agent block, else the first; 409 when there is no agent. The same code as the block's own prompt
- `PUT /:id/stt-prompt` - Set the words this session's speech is made of (leads its STT vocabulary bias)

**Windows** (`/api/sessions/:id/windows`):
- `POST /` - Create a window and switch to it (201)
- `PATCH /:windowId` - `{ active: true }` switches to it
- `DELETE /:windowId` - Close a window and all its blocks
- `POST /:windowId/move` - Reorder it, or move it whole to another session (`{ to: { sessionId?, newSession?, beforeWindowId? } }`)
- `POST /api/sessions/:id/moves/:moveId/undo` - Take a move of a block or a window back

**Blocks** (`/api/sessions/:id/blocks/:blockId`):
- `PATCH /` - `{ focused: true }` focuses it
- `DELETE /` - Close it (409 for the session's last block)
- `POST /split` - Split it (`{ direction: 'h'|'v' }`, 201)
- `POST /move` - Move it (`{ to }`: `sessionId` or `newSession: { name }`, then a place in it: `blockId` with `side` `left|right|top|bottom|swap`, `windowId` with an edge `side` for the whole width or height, or neither for a window of its own, before `beforeWindowId`). Answers `{ moveId, undoMs, sessionId, windowId, blockIds, shown, emptied }`. Refused with a `code`: `main`, `same_place`, `superseded` (409), `block_gone`, `destination_gone` (404), `expired` (410), `failed` (500, with everything put back). Blocks move within one server only
- `POST /input` - Raw input bytes (`{ data }`), without a WebSocket subscription
- `GET /viewport` - Capture its viewport
- `GET /question` - The question the block is waiting on, whole and structured: `{ status: 'question', question: { questionId, agent, source, kind?, title?, detail?, question, multiSelect, options: [{ index, label, description?, checked?, freeText?, textOptional? }] } }` (`kind: 'permission'` for a Claude permission prompt), or `none` / `not-blocked` / `unsupported` / `ambiguous`
- `POST /answer` - Answer it: `{ questionId, choices: number[], text? }`. Re-read before sending; a `questionId` that no longer matches is a 409 carrying the current read. Responds with `next`, what the block asks after (the call's next tab, the review screen, or nothing)
- `POST /prompt` - Submit a prompt (`{ text, images }`) to the block's agent as a bracketed paste and Enter; images are bracketed-pasted first
- `POST /keys` - Press control keys (`{ keys: ['esc'] }`, a closed set: `esc`, the arrows, `enter`, and `x` alone, refused with 409 unless the background tasks panel offers `x to stop`) - the chat view's stop button and panel keys
- `GET /panel` - A panel Claude Code draws over its input box (`/usage`, `/model`, `/config`), or in its place (`/tasks`), or a picker Codex or Sakana Code draws in place of its input box (`/model`, `/permissions`, `/status`), or a panel Antigravity CLI draws under its own, as text (`{ panel: { lines } | null }`); these write nothing to the transcript
- `GET /mode` / `PUT /mode` (`{ mode }`) - Claude Code's, Sakana Code's or Antigravity CLI's permission mode, read off its footer; PUT presses Shift+Tab and re-reads after each press until the footer shows the target
- `GET /suggestion` - The next prompt Claude Code suggests in its empty input box (`{ suggestion }`), told from typed text by its faint attribute, so the screen is read with ANSI
- `GET /progress` - The line Claude Code draws above its input box while a turn runs (`{ progress: { glyph, label, detail? } | null }`, e.g. `Waddling…` / `5s · ↓ 390 tokens`). The finished form (`Sautéed for 32s · done`) has no ellipsis and reads as null. On a Codex pane, Codex's own line (`• Working (8s • esc to interrupt) · 1 background terminal running`, `services/codex-progress.ts`), told from history by the `esc to interrupt` closing its parentheses
- `GET /commands` - The palette for the block's agent: for Claude, the person's own slash commands and skills (`~/.claude`, the project's `.claude` from the block's directory, and enabled plugins); Hermes's, Codex's, Sakana Code's and Antigravity CLI's own lists for theirs

**Conversations** - an agent's own conversation, past or live; "session" is the thing the person works in:
- `GET /api/conversations/search/stream` - Search every project's conversations (`?q`, `limit`), streamed as they are found (SSE)
- `GET /api/conversations/:conversationId` - Its messages (`?agent=` for a thread agent's reader, `projectDirName`, `last`; with `agent`, `?page=1` is its end, `?since=<cursor>` what changed since and `?before=<older>&cursor=` the page above, as `ConversationPart`), and for Codex the directory it ran in (`cwd`), which the chat resolves its relative file links against. A peer's id is forwarded to the peer
- `POST /api/conversations/:conversationId/resume` - Resume it in a new session (`{ projectPath, agent? }`), or answer with the session it is already open in (`alreadyOpen`). Responds `{ sessionId, name, conversationId, agent }`
- `GET /api/projects` - Projects with conversations, every agent's merged by directory
- `GET /api/projects/:dirName/conversations` - One project's conversations

**Files** (`/api/files`):
- `GET /list` - Directory listing
- `GET /read` - File content (with size limits, images/media return metadata only)
- `GET /raw` - Stream file inline for `<img>`/`<video>`/`<audio>` (Range request / 206 supported)
- `POST /ticket` - A ticket for a media element's URL (`{ url }`, a raw URL here or on a peer; see MediaTicket)
- `GET /download` - Download file as attachment (streamed via `Bun.file()`)
- `POST /upload` - Upload file(s) via multipart/form-data (streamed via `Bun.write()`)
- `POST /write` - Save a text file (`{ path, content, expectedHash }`; `expectedHash: null` creates a file that must not exist). 409 `{ currentHash }` when it changed since it was read
- `POST /rename` - Rename or move (`{ from, to }`; 409 if `to` exists)
- `POST /delete` - Delete a file or an empty directory (`{ path }`; 409 when not empty)
- `GET /browse` - Browse directory tree
- `GET /changes?dir=&sessionId=` - Files a Claude conversation changed, from its `.jsonl`
- `GET /git-changes?dir=` - Git-tracked changed files (`git status --porcelain`)
- `GET /git-diff?dir=&path=&staged=` - Unified diff for one file (`git diff`)

The three that take `dir` answer only for a live session's directory or one below it, compared by realpath: otherwise a client could point `git` at any repository on the host.
- `POST /mkdir` - Create directory

**Peers** (`/api/peers`) — multi-server federation over Tailscale:
- `GET /` - List registered peers
- `GET /discover` - Discover Hrdle instances on the Tailscale tailnet
- `POST /` - Register a peer / `DELETE /:id` - Remove a peer
- `POST /:id/verify` - Re-verify connectivity and auth for a peer
- `PUT /order` - Set peer display order
- `GET /projects` - Aggregate projects across peers (each carries the peer's id, nickname and color; a peer's own answer does not know what this server calls it)
- `/:peerId/<path>` (any method) - `/api/<path>` on that peer, with its token and its `Range` and conditional headers, streamed, and the peer's status passed through. Only the areas a peer serves are forwarded (`sessions`, `conversations`, `projects`, `files`, `images`, `dashboard`, `agents`, `main`). The local peer (`local`) is answered through this server's own API. A peer's main and its spaces go this way too, so a space opened from a peer's chat is framed from the peer's own spaces port

**Terminal WebSocket** (`/ws/mux`):
- `routes/terminal-mux.ts` is the open/message/close handlers and the per-session control dispatch; everything they share lives in `routes/mux/`: the open connections and `MuxData` (`connections.ts`), the glasses focus election (`client-focus.ts`), the sessions push (`sessions-push.ts`), unsolicited viewports (`viewport-push.ts`), the blocks on someone's screen (`viewing.ts`), conversation subscriptions (`conversation.ts`) and the glasses screen mirror (`glasses-screen.ts`)
- Multiplexed WebSocket — single connection serves all sessions
- Client subscribes/unsubscribes per session via JSON messages
- Client messages (`MuxClientMessage`): `subscribe`, `unsubscribe`, `subscribe-conversation`, `unsubscribe-conversation`, `load-older-conversation`, `viewing` (the blocks a person can see on the page now), then per-session (`ControlClientMessage`): `input`, `resize`, `split`, `close-block`, `select-block`, `adjust-block`, `equalize-blocks`, `zoom-block`, `request-viewport`, `ping`, `client-info`, and `cells-ack` for cell frames. A block is named by `blockId`; windows are created, switched and closed over HTTP. A message of a type the server does not know is dropped without an answer
- Server messages (`MuxServerMessage`): `subscribed`, `unsubscribed`, `sessions-updated`, `conversation-subscribed`, `conversation-unsubscribed`, `initial-conversation` (with `olderCursor` when more precedes it), `older-conversation`, `conversation-update`, then per-session (`ControlServerMessage`): `layout`, `viewport`, `cells-slot`, `ready`, `pong`, `error`, `hook-event`; cell frames are binary messages. `session-exited` carries `movedTo` when the session is empty because its last block was moved, and the page goes there
- Server periodically pushes `sessions-updated` (5s interval) with full session list

**Other**:
- `GET /api/agents/availability` - Which agents this machine can start: each one's command looked up as a file on the PATH of an interactive login shell, the shell a pane opens with (the service's own PATH is shorter, and `command -v` would count an alias). `GET /api/peers/:peerId/agents/availability` asks a peer; one that cannot say is read as unknown, never as missing
- `GET /api/main` / `PUT /api/main` (`{ enabled, folder? }`) - The main setting (`{ available: false }` on a server that does not offer it). Turning it on prepares the folder and the workspace before answering, with `workspaceId` and `enabledAt`; a device opens the main on its first load after `enabledAt` changes
- `GET /api/main/spaces` - The main's spaces as the person arranged them (`{ spaces, hidden }`, each `{ name, title, description?, updatedAt }`). The order and what was taken off the list live in the main's folder (`.<binary>/spaces.json`, `space-menu.ts`), with the spaces rather than in the data directory; a space never placed goes on top. `PUT /spaces/order` (`{ names }`) and `PUT /spaces/:name/hidden` (`{ hidden }`) change it. Taking a space off the list keeps it served and reachable from "past spaces"; only deleting its folder removes it. A space's `screenshot.png`, which the main saves after changing how it looks, is its picture: beside it in the list and as a card under each link to it in the chat (`SpacePreviewCard`), served by `GET /spaces/:name/screenshot`
- `GET /api/main/viewers` - The main's viewers (`{ viewers }`, each `{ name, title, description?, extensions, mimeTypes }`); `GET /api/main/viewers/:name/open?origin=` answers the frame URL (`{ url }`) for the app at that origin
- `/spaces/<name>/*` - A space's pages and API, forwarded to its process with the prefix removed. **Served from a port of its own, two above the app's** (`:5926` beside `:5924`; `+1` is discovery's), so a space is another origin: it cannot read the app's storage or token, and its own `fetch` is same-origin, which is what lets a login cookie ride on it. Framed at the app's origin under an opaque sandbox, measured in Chrome, a page load carried the cookie and the space's `fetch` never did, whatever its SameSite, so a password could not be put in front of the API. On a server with a password the app asks `GET /api/main/spaces/:name/open` for a one-minute, single-use ticket URL, and the spaces port trades the ticket for an HttpOnly cookie (`services/spaces/space-auth.ts`); a request without one is refused, except from this machine's own addresses, which is how the main's `curl` after a change still works. `/spaces/...` on the app's port, where every link the main writes points, answers this machine and redirects everyone else to the spaces port. **A space belongs to the server whose main wrote it.** The main writes links root-relative (`/spaces/<name>/`, `/?workspace=<id>`), so in a peer's chat they mean the peer: `ConversationViewer` moves them onto the peer's origin and the click opens the peer's space or workspace, and the spaces list beside a peer's main is that peer's (`spacesApiPath` in `utils/spaces.ts`). The list (`SpacesMenu`) is reached from the main's chat alone: on a phone its header's corner slides it in from the left, on a wider screen it sits open beside the chat until put away (remembered per browser). A space opened from it, or from a `/spaces/` link in the chat, takes the whole screen (`SpacesOverlay`) in an iframe sandboxed with `allow-same-origin` (its origin is the spaces port's, not the app's), its `color-scheme` set to the app's theme, and back returns to where it was opened from
- `GET /api/keyboard/dictionary?rev=` - The own keyboard's word list, gzipped as it is embedded (`mozc-words.txt.gz`, made by `scripts/build-kana-dictionary.ts` from a pinned Mozc commit; its licenses are in `mozc-words.NOTICE.md`), cached for good by revision
- `GET /licenses` - The licenses of what is embedded in the binary (the word list's and libghostty-vt's `NOTICE.md`), as text, without a login; Settings links to it. A new embedded work adds its notice in `routes/licenses.ts`
- `POST /api/keyboard/combos` (`{ combo, program }`) / `GET` - How often each combination with Ctrl or Shift (`C-c`, `S-Tab`, `C-S-Left`) is used on the own keyboard, by the program in the pane, over the last 90 days (`KeyComboStore`, `<dataDir>/keyboard-combos.json`), for choosing which deserve a button. Names of combinations only, never text
- `GET /api/keyboard/learned` / `DELETE` - The words picked on the own keyboard, for every device; `DELETE` forgets them all. `POST /learned/changes` (`{ id, kind: 'use'|'forget', reading, word, chosen? }`) makes one change and `DELETE /learned/changes/:id` takes it back, unless the reading was used again since. `LearnedWordStore` keeps up to 2,000 in `<dataDir>/keyboard-learned.json` (0600). **No word or reading goes into a log or a URL**, since they are pieces of what the person wrote. Always the server the page came from, for a peer's session too. The rules (when a word leads, what is worth learning) are `shared/learned-words.ts`, run by both ends
- `GET /api/dashboard` - Dashboard data (usage limits, statistics, cost estimates, system metrics, usage history, missing agent integrations, what the herdr setup left behind)
- `POST /api/integrations/install` - Install the missing agent integrations (the dashboard button, local server only)
- `POST /api/images` - Upload a pasted image (multipart `image`); the stored file is served by `GET /api/images/:filename` without a token
- `POST /api/glasses/stt` - Transcribe audio from the glasses or, with `source=chat`, from the chat's mic button, at the target `stt-provider.ts` picks
- `GET /api/glasses/stt-preview?session=&lang=` - What a transcription from that session would carry (model, language, prompt, each value's source, how the prompt was composed, and `route`, the transcribers it tries in order). The same object `/stt` resolves; never the API key
- `GET /api/glasses/settings` / `PUT /api/glasses/settings` - The voice-input settings the glasses app's own screens and Settings edit (key write-only). `sttEndpoint.order` is the arrangement, set up or not; `route` is who hears an utterance, by label
- `GET /api/location` / `PUT /api/location` - The phone's position: GET asks the glasses app for a fix and waits up to 20s (`?cached` does not ask), answering `{ sharing, request, location: { latitude, longitude, accuracy?, capturedAt, receivedAt, ageSeconds, stale } | null }`; the app's PUT is the reply, 409 while sharing is off
- `GET /api/glasses/local-stt` - The engine this server can run itself: whether it is supported and installed, the version that transcribes now (what an install would bring when there is none), its sizes, the progress of an install and why the last one failed. `POST .../local-stt/install` starts one (202), `DELETE .../local-stt` removes it or stops one under way, and clears it as the destination
- `POST /api/notify` - Receive a hook-shaped event; on Rex the server posts its own (RexTurnNotify) in-process
- `POST /api/auth/login` - Login
- `GET /api/auth/required` - Whether password auth is enabled
- `POST /api/auth/logout` - Logout. The token is a stateless JWT, so this revokes nothing: it expires the spaces cookie and clears the browser's HTTP cache, and the page does the rest (`frontend/src/utils/logout.ts`: everything stored goes except the settings listed in `KEPT_SETTINGS`, so a new preference has to be added there to survive a logout). `POST /_logout` on the spaces port clears the cookie and what the spaces stored in that browser
- `GET /api/auth/me` - Get current user
- `POST /api/logs` - Frontend log submission / `GET /api/logs` - Read logs / `DELETE /api/logs` - Clear logs

### Frontend Components

**Shared parts** (`components/ui/`). Built on the tokens in `index.css`: `rounded-chip|control|card|sheet`, `shadow-float|sheet`, `text-caption|body|chat|title|heading`, and `h-tap` / `min-h-tap` / `w-tap`, which is 44 real pixels at any UI scale below 1 and grows above it. Anything a finger presses is at least `tap` on both sides.
- **Button** - `primary` is the lit key (`--key` face, `--key-text` words), at most one per view; `secondary`; `danger`, red words and never a red face (in Mono and Phosphor the body's colour with a heavier edge); `quiet` for Cancel. **IconButton** - 44 square whatever the glyph, `label` required
- **Sheet** - the one overlay frame: from below on a phone, in the middle elsewhere. Focus kept inside, Escape and the backdrop close it, focus returns to the opener (not to a text field on a touch screen, which would reopen the keyboard). Only the top overlay takes keys, so a Dialog over a Sheet closes alone. `title` draws the heading with a close button; without it the content must offer Cancel. `[data-autofocus]` picks the first stop; `aboveKeyboard` raises it over the floating keyboard for what a terminal opens
- **Dialog** - a confirmation only, for what cannot be undone: the question, what will happen, the verb (never "OK"). Anything that can be undone is done at once and offered back on a **Toast** (`showToast()` in `utils/toast.ts`; the `Toaster` sits above every Sheet, and its buttons are in a Sheet's focus loop; every toast stands in a `ToastSpot`, which moves it clear of Hrdle's keyboard (the box the keyboard reports in `keyboard/on-screen.ts`), the header and the field being typed into (`data-keep-clear`), and of a toast that was up before it)
- **Switch**, **Segmented**, **MenuItem** (a sheet's menu row), **ErrorBanner** (a failure: a lit lamp dot and words, no red box), **Spinner** (loading that is not an agent: `Lamp`'s sweep in grey; not a live region, so the waiting region carries `aria-busy` or a lasting `role="status"`)

**Layout**:
- **DesktopLayout.tsx** - The layout, for both screens. `variant` (`tablet` / `mobile`) is what differs; the control session, the pane tree and the keyboard shortcuts are shared. **There is no desktop layout**: a PC gets the tablet one, its keyboard included (`checkDeviceType` in `utils/device-type.ts`). On a PC the terminal is already on screen in Rex, and what Hrdle is for is not opening one. The phone's differences are the ones a phone actually has: a header of its own at the top saying where it is (back, the session's lamp and name, chat or terminal, and a menu - `BlockMenu` - holding files, reload, the dashboard and moving a pane), with typing left at the bottom under the thumb; the header stays on screen with the soft keyboard up because `#root` follows the visual viewport (`--vh` and `--vv-top` in `main.tsx`), not because of where it sits. One pane at a time chosen from a tab bar under the header, a full-screen dashboard rather than a side panel, and no remembered pane tree - its tree is whichever session the app says is active. **One pane at a time is a server zoom, not a narrowed render**: the resize this client sends is the whole window's, so a split would divide it again and the PTY would be half the screen. On a tablet the header carries the selected pane's controls (`PaneControls`), and the files and the dashboard sit beside the panes, which shrink for them: at least 320px stays for the panes, and where the three do not fit the panel opened last stays. While a pane is zoomed the header acts on it rather than on the selection, since zoom is the server's and another device can change it. Closing a pane, from the menu or `Ctrl+Shift+X`, asks first
- **PaneContainer.tsx** - Tree-based pane renderer with `ControlModeContext`. On a tablet each pane is its terminal under an 18px strip (`pane/PaneRail.tsx`: lamp, name, directory, size in cells), lit when selected; a press that moves on the strip moves the block. The main's panes cannot be moved. A divider is a 1px line with a 24px grip that follows the finger and snaps to a third, a half and two thirds; the sizes shown while it is held, and the ratios sent once on release, come from `utils/pane-cells.ts`, which rounds cells the way the server's `computeRects` does, so the release gives what the drag showed. Whether a pane shows the terminal or the chat is kept by its block id, so it goes where the block goes. A pane opens on what was last chosen there (chat or terminal, per block in this browser); one never switched opens on this device's setting (`utils/first-view.ts`, the terminal unless set), a pane without an agent on its terminal, the main on its chat. A phone's back gesture chooses nothing: from a chat the pane opens on it goes to the session list, from one switched to it goes back to the terminal. An agent that starts where the terminal has been typed into, or has the focus the person gave it, leaves the terminal up until the pane is opened again
- **pane/PaneControls.tsx** - The selected pane's controls, once, in the tablet's header: Chat / Terminal, split along the pane's longer side, zoom, and a menu (split either way, move, open in the Claude app, reload, close)
- **move/WindowTabs.tsx** - The windows of the session on screen, in the tablet's header, which it makes no taller. A press switches, `+` creates, and a drag reorders a window or takes it to another session; a finger has to hold it for 350ms first, because a quick swipe scrolls the row. The main shows its windows without `+` or drag
- **move/MoveStage.tsx** (`services/move-drag.ts`) - What a drag looks like: the stage shrinks **by a CSS transform only**, so no terminal is resized by somebody looking for a place, and the rail of sessions opens beside it. A banner says in words what letting go would do. Half of a block is beside it, its middle swaps, the window's own edges are the whole width or height. Resting 700ms on a tab or a session shows that one's windows as a picture, without leaving the session on screen. Esc, a second finger and a pointer taken away cancel. `MoveDrag` is plain state outside React, and what a place means and whether it is allowed are the pure functions of `utils/block-move.ts`, which the sheet uses too
- **move/MoveSheet.tsx** / **move/BlockMenu.tsx** / **move/MoveUi.tsx** - The same moves without a drag: a dialog, or a sheet from the bottom on a phone, which picks the session, the window and the place, and whose button names the result. On a phone it is reached from the block menu (`BlockMenu`, opened by the header's menu button or by holding a block's tab) and from the pane's menu in the session list. `MoveUi` is mounted once by `App.tsx` and draws the toast with "undo" and, where the block went out of sight, "go there". `services/block-moves.ts` sends the moves and the undo: a move that empties the session on screen takes the page along, and undoing it brings the page back
- **SessionModal.tsx** - Session picker modal (Ctrl+B) with pane count badges and expandable pane list

**Terminal**:
- **Terminal.tsx** - The terminal a pane shows: `CellTerm`, or xterm.js with WebGL rendering where cells cannot be drawn, **`scrollback: 0`** (server-side scrollback). `ControlModeConfig` for pane size sync (`proposeDimensions()` instead of `fit()`, `setExactSize()` from the layout) and viewport delivery (`registerOnViewport`, `scrollBy`, `scrollToLive`). Each new viewport is converted to a VT escape sequence (`viewport-render.ts`) and `term.write()`-ed to refresh the screen. Supports font size adjustment, desktop text selection with auto-copy, touch selection mode for mobile/tablet
- **CellTerm** (`cellwire/`) - The terminal drawn from cell frames, on every device. There is no setting: `renderer.ts` falls back to xterm.js for the page, and logs why, where WebGL2 is missing or in software, where the server does not answer `subscribed { cells: true }` (an older peer, or a build whose VT module does not load), or once drawing has failed (`failCells`: a terminal that throws, a context lost three times in a minute or not given again, a whole frame that cannot be read twice running). Only a failure is told to the person. The next load tries cells again, except on a device where two loads in a row failed on one version, which starts on xterm.js for a day (`failures.ts` keeps the version and the times, nothing else). `?renderer=cells|xterm` holds one load to either. A mouse selects as on xterm.js: a second press takes the word, a third the row, Shift+click reaches, and a right click puts the text field under the pointer so that the browser's own menu offers Copy. It has xterm.js's shape where the rest of the page reaches into it (`proposeDimensions` through FitAddon, `_core` cell size, `options`, `onData`, selection) so `Terminal.tsx` does not branch beyond creating it. Drawn with WebGL2 alone (`gl.ts`), after a self-test draws a glyph and reads it back; a page where that fails, or where WebGL2 would run in software, asks for no cells and shows xterm.js. WebGPU was measured beside it and won nowhere, on a desktop or a tablet, while working in fewer browsers (`scripts/bench-terminal/results/COMPARE-webgl.md`). One context serves the page, since a page may hold only 16: each pane is drawn into the corner of a canvas kept off the page and copied to its own 2D canvas. On an Android tablet cells costs the GPU process more than xterm.js because it draws every frame the server sends (up to 60 a second per pane) where xterm.js is fed about 9 viewports a second; held to xterm.js's rate it costs the same or less. What xterm.js did besides drawing is redone here and kept to its numbers: cell size measured as it does (an `OffscreenCanvas` `measureText`, rounded per device pixel), keys encoded as it sends them (`keys.ts`), box drawing and block elements drawn rather than taken from the font (`box.ts`), and in the light theme the same colour adaptation and minimum contrast (`theme.ts`, a port of its `ensureContrastRatio`). Glyphs are kept in one atlas per font size for every pane; a glyph drawn while its piece of a unicode-range web font was still downloading is drawn again in place when it arrives, since clearing the atlas for each of M PLUS 1 Code's dozens of pieces redrew every pane. `registry.ts` holds each block's `CellGrid` (`shared/cell-grid.ts`) and still hands the page a text frame, at most every 200ms, for what reads rows rather than draws them (the link chip, the scroll position)
- **pane-term.ts** / **TerminalBoundary.tsx** - A pane is drawn by `cellwire/cell-term.ts`, or by xterm.js as its fallback. `PaneTerm` is the union of the two, so a call only one of them answers does not compile; narrow with `instanceof CellTerm`, never a cast. The boundary keeps a terminal that throws from unmounting the page: the page goes from cells to xterm.js with a toast, and a pane neither can draw says so and offers a retry. What sits inside or beside a terminal without drawing it (the chat, the phone's input bar, the tablet's keyboard) has a `PartBoundary` of its own, which says that part could not be shown and leaves the terminal and its renderer alone
- **SelectionOverlay.tsx** - Touch-selection overlay rendered above the terminal: draggable start/end handles, copy/cancel controls, computed from xterm `_core` cell metrics
- **PaneViewportStore** (`utils/pane-viewport-store.ts`) - What each pane last showed, its scroll offset and the frames it has been sent, between `useMultiplexedTerminal` and the Terminals. A reply for an offset already scrolled past is held but not painted; a scroll paints a held frame or a stitched one (`viewport-pseudo.ts`) until the server answers. Plain state, so the scroll rules are tested without a DOM; `DesktopLayout` owns one and does the requesting
- **viewport-render.ts** (`utils/viewport-render.ts`) - Converts a `PaneViewport` into a VT sequence (`\x1b[?25l` + per-row `\x1b[r;1H\x1b[2K<line>` + cursor restore) that xterm.js can apply with a single `term.write()`
- **terminal-links.ts** (`utils/terminal-links.ts`) - URLs visible in a viewport, rejoined across the rows they were wrapped over, shown as a copy/open chip in the corner of the pane. **A pane's own copy key cannot reach the browser's clipboard**, which is why this exists: `c to copy` on Claude Code's login screen writes `ESC ] 52 ; c ; <base64> ST` and nothing else once the host has no `DISPLAY`, and the server-side screen does not pass that sequence on to the browser. Rex keeps such a copy for about a minute behind a block's `clipboard_read` and `clipboard_written` event, which nothing here reads yet. Rejoining is a heuristic and has to be: `recent_unwrapped` returns the same pieces as `visible`, because Claude Code's TUI hard-wraps its own output and leaves no wrap flag to consult. So the only join made is at the boundary itself — a URL ending the last column of a row that is *full*, continued by the leading URL-character run below. Both halves matter, and so does stripping the `\r` every row arrives with: with it left on, a full 160-column row measures 161, stops looking full, and every wrapped URL silently truncates

**Session Management**:
- **WorkspaceList.tsx** - Full session list with tabs (Active/History/Dashboard), drag-to-reorder, the create-session modal (name, directory, agent, machine). Its parts are in `components/workspace-list/`: `SessionItem.tsx` (a session's card and its sortable wrapper), `PaneRows.tsx` (the rows of an open card), `MainCard.tsx`, `CreateSessionModal.tsx` (the new session sheet: a folder is chosen from recent conversations' folders, open sessions' folders and bookmarks - `PlacePicker.tsx`, whose one field filters them or takes a typed path, and which browses from the home directory - and starting there is one press, with the name, agent and machine kept from last time; `utils/new-session-places.ts` holds the rules), `SessionMenuDialog.tsx` and `PaneMenuDialog.tsx`. On a phone (the list as the whole screen) the header is `PhoneListHeader.tsx`: one line of 44px buttons - back, the tabs, search, the view switch (the filters on the history tab), create, and a menu holding the dashboard and Settings. Search opens over that line and leaving it empties the query. A header too narrow for all of it (under 360px, or a larger UI scale) moves the view switch, then create, into the menu. A wider screen keeps the header in `WorkspaceList.tsx`. **On a card, color says state and nothing else**, in the lamp's tones (`components/Lamp.tsx`); the exceptions are the session's own color and the peer's. A closed card is three lines at most: the name and the state, the latest words of the pane it speaks for (two lines only while that waits), and every pane as a dot and a name. Its body opens that pane, the one that most needs a person and then the last to speak (`pickLeadPane` in `utils/session-card.ts`); only the arrow opens the card, which then lists one row per pane. Where a window is split, the windows are framed and each row draws its pane's place (`BlockInfo.area`). On a phone (`onePaneAtATime`, passed by `App.tsx`, never read off the width) panes are a flat list, because that screen shows one at a time. A long press or right click is the session's menu on the card and the pane's on a row, which closes the pane or its whole window. What a pane says is `asking` while it waits (its agent's own report line), else the newer of its recap and `reply` (Claude's last message, read from the transcript), both plain text by the time they are shown (`shared/markdown-text.ts`)
- **WorkspaceBoard.tsx** - The same sessions regrouped by what each agent needs from a person - `needs you`, `done · unseen`, `working`, `idle` - one line per workspace, switched to from the list's header and remembered per browser (`workspace-board`). **"Unseen" is a `done` nobody has looked at** (`SeenState`): `indicatorState` is `completed` either way, and `unseen` on the pane and the session carries the difference through. A row opens the pane that put the workspace in its group and focuses it. Grouping lives in `shared/board-groups.ts`, which the glasses widget reads too. It finds a session; renaming, reordering and pane operations stay on the list
- **ConversationViewer.tsx** - The transcript, read-only, laid out after the Claude app: the user's turns as bubbles on the right, the agent's as a full-width column, on a warm neutral surface of its own (`--color-conv-*` in `index.css`), tinted with the session's color at half the terminal's strength (`useChatTint`; one color per session feeds the terminal, the chat, the list's stripe and the picker through `utils/session-colors.ts`). A tool call and its result render as **one** collapsed card - the transcript stores them a message apart (call on the assistant turn, result on the user turn after it), so `buildRows` pairs them by `toolUseId` and drops the result-only message, which otherwise appears as a "System" speaker saying the output of something two screens up. Consecutive turns from one speaker are labelled once. Code is syntax-highlighted through highlight.js (already in the bundle for the file viewer), but **not** with one of its themes - the `hljs-*` classes are re-coloured against the conversation palette under `.cv-code` in `index.css`, because every shipped theme is a different room's lighting and all the dark ones are cold. A fence names its own language; a tool result never does, so it borrows the language of the file the call named - and only when the output has line breaks, since a one-line result is a status message rather than a listing. A `clarify` call is the exception to the raw input and output: it shows as its question and numbered choices, and its result as the answer that came back, because a `questions` array printed as JSON is the one thing a reader cannot use (`utils/clarify.ts`)

**History** (`components/history/`). Shares the conversation's palette (`--color-conv-*`): browsing past sessions and reading one are the same act, and a cold list opening onto a warm transcript announced a seam that isn't there.
- **SessionHistoryV2.tsx** - Flat searchable history list with facet filtering
- **HistoryRowV2.tsx** - One row: the recap leads (or the prompt, dimmer, when there is no recap), then one muted line of `project · agent · branch · when`. Message count and duration are deliberately not on it - a list is for finding which conversation this was, and both were noise at that job
- **HistoryFacetSidebar.tsx** / **HistoryFacetDrawer.tsx** - Facet filters (desktop sidebar / mobile drawer)
- **HistoryActiveChips.tsx** - Active filter chips
- **VirtualizedHistoryList.tsx** - Virtualized scrolling for large histories

**Peers**:
- **PeerManager.tsx** - Peer server management (register, verify, discover, reorder, remove), the Settings screen's Servers page
- **dashboard/PeerServerCard.tsx** - Per-peer server info card with system metrics

**Chat** (`components/chat/`):
- **ChatView.tsx** - Conversation-style view of the current session, replacing the terminal area when "Chat" mode is selected. It replaces the terminal rather than sitting beside it, so its composer is the one place on screen to type into that pane. A prompt sent from it shows, dimmed, as the last turn until the transcript has it: a slash command is written only once it has run, and a prompt sent mid-turn only once it is dequeued
- **ReplyWords.tsx** - The words of a reply said while its chat is open, let out line by line (0.3s for a line, 1.5s at most). The Markdown is laid out whole at once and only what shows of it grows, by a clip path and a negative margin written straight to the page, so a table never takes another shape and all of it can be selected and read aloud from the start. A press shows the rest. `ConversationViewer` gives leave to one row at a time, for the last reply only and when the hooks say it came `live`; what a chat opens with, reads in above, or gets after a reconnect or a gap is shown at once, as is what comes while the reader is further up or the page is hidden, and everything with reduced motion
- **ChatComposer.tsx** - The chat's input, after the Claude app: text at full width, growing with the text as wrapped (not the count of newlines) up to 40% of the visible height and only while three lines of the conversation are left (`utils/composer-height.ts`; two lines of the text come first where both do not fit), with an expand control past three lines; under it `+` (images, sent history), the mode chip and send. While the pane works an empty composer's send becomes stop (Esc) and Claude Code's progress line (`.../progress`) sits above it; while it waits, `QuestionCard` shows the question or permission prompt from `.../question` and answers through `.../answer` (a permission's `No` with the composer's words declines with an instruction); `/` opens `SlashPalette`; after a turn, Claude Code's own suggested next prompt (`.../suggestion`) is offered as a chip above it, put in the composer by a tap or Tab. After a slash command it looks for such a panel and shows it in `PanelCard` with arrow, Enter and close (Esc) buttons, re-read while it is open. Background work Claude Code counts in its footer (`2 shells`) shows as a chip above it; a tap sends `/tasks`, and the task list's panel gains a stop button (`x`) while the selected row offers one. Its keyboard is the pane keyboard's slot where there is one (see TabletKeyboard). The unsent text and its attachments are kept per block in `services/chat-drafts.ts`, outside React, so they outlive the composer being mounted again in another session
- **VoiceBar.tsx** / **useVoiceInput.ts** - Dictation into the composer: the mic button records, a second tap stops, and the words go in at the caret without being sent. While it records, `VoiceWave.tsx` draws the microphone's level as light on a canvas (`utils/voice-wave.ts`), in colours of its own for each theme. The steps are plain state in `utils/voice-input.ts`; `utils/voice-recorder.ts` takes samples from an AudioWorklet rather than MediaRecorder, whose container differs per browser, and `utils/voice-audio.ts` makes them the 16kHz mono WAV the server takes. The microphone is let go of when the page is hidden (what was said so far is transcribed), when the composer changes pane or unmounts (discarded), and after two minutes. It posts to `/api/glasses/stt` with `source=chat`, which keeps the words out of the glasses recording. **The server the page came from transcribes, for a peer's session too**: speech settings belong to the person and a peer may have no engine; the peer session's own vocabulary is therefore not applied
- **AutoSendBar.tsx** / `utils/speech-end.ts` / `utils/auto-send.ts` - A dictation that ends and sends itself, off until chosen in the settings (`useVoiceAutoSend`, per device). `speech-end.ts` is a pure function over the recording's loudness: the line between voice and room is drawn from the recording itself (the quietest of the last four seconds, and the loudest sustained moment), so one rule holds for a whisper and for a train. Silence is counted only once someone has spoken; with nobody heard for 15 seconds the microphone is let go of and nothing is transcribed, because an engine given silence writes a sentence of its own. The words then stand in the draft for 1.5 seconds, and any touch, key, hidden page or change of pane stops them going. **Only the silence sends**: the stop button, the two-minute limit, a microphone taken away and a retried transcription write the words down and no more. Right before sending, `takes-prompt.ts` reads the pane's question and panel off its screen, and anything but a clear "waits on nothing" is a no, because an Enter on an approval approves it; a Hermes mid-turn is never sent to, since it reports `processing` while it asks. The bar outlasts the touch that stopped it by 600ms: the send button comes back in the same place, and the tap would land on it
- **ConversationStrip.tsx** / `utils/voice-likeness.ts` - Turn after turn from one tap (`continuous` in `useVoiceAutoSend`, off by default and offered only where a dictation sends itself). `VoiceInput` keeps the microphone open and goes back to waiting as soon as the prompt is in, without waiting for the reply. **No clock ends it**: stop, a hidden or covered chat, another pane, a microphone taken away, a touch while the words are on their way, a question, a failed send or two minutes of unbroken talk do, and each but stop says so under the composer. Nothing starts it again but a tap. What is heard while words are transcribed or sent is thrown away, and while nobody speaks only the last four seconds are kept. **A sound is checked for a voice before it is transcribed**, in a single dictation too, because an engine given a chime or a door writes one of the vocabulary's own words (`pull request`), which would go out as an instruction: a vowel repeats at the pitch of a voice, a chime repeats faster, and a knock does not repeat. A voice on the television passes. The strip says which of the four steps it is in. The wave is not drawn while waiting, and the screen is held awake throughout, because a screen that locks takes the microphone with it
- **HtmlCard.tsx** - A fenced block whose language is `card` drawn as HTML in a sandboxed frame (opaque origin, `utils/html-card.ts`), given the chat's palette as CSS variables and sized by the height its document reports. The main's rule tells it when to draw one
- **SentFiles.tsx** (`utils/sent-files.ts`, `utils/file-probe.ts`) - The files Claude Code's `SendUserFile` handed over, shown under the tool's card whether or not it is open: pictures drawn, video and sound behind a play button, anything else a row that opens the file viewer. Paths come from the tool's result, which names them absolutely; a relative one it does not name is resolved against the `cwd` the transcript's turn carries. **A failed upload is not flagged as an error**, only worded (`could NOT be delivered`), so the heading is read. A one-byte range request says whether the file is still there and how big it is, and nothing more is loaded before the tap. Frames have their size before the bytes arrive. Once started, a player's row stays rendered however far the list moves (`KeepMountedContext`, `withKept`), since a virtualized row taken out of the page stops and forgets its place, and the list does not follow new messages while a video plays in view (`watchingVideo`)
- **ModeChip.tsx** - Claude Code's, Sakana Code's or Antigravity CLI's permission mode, read from and changed through `.../mode`. Bypass and full access are shown, never offered
- **SlashPalette.tsx** - Built-in commands that work without a terminal (a fixed list here) plus the person's own commands and skills from `.../commands`

**Own keyboard's candidates** (`frontend/src/keyboard/`): the band is, in order, the conversion of what was typed, the terms read exactly so, up to three longer words (`Ahead`: learned ones, then one term, then the dictionary's from two kana on), the reading's other words, the rest of the brackets for かっこ, katakana and the kana. **Enter never commits a word that was not typed out**, because the first place is the reading's own unless a learned word for that very reading was picked twice in a row. The kana holds the first place until the conversion arrives, and no other place changes what it types when it does, since a finger may be on its way to it: an answer that is on the band already is there twice until a space. Space drops the longer words. Rules in `composer.ts`, lookup in `suggestions.ts`, the page's copy of the learned words in `learned-words.ts`.

**Terms** (`keyboard/terms.ts`) are words written otherwise than they are said, offered from their kana (`ぷるりく` is `PR`, `はーどる` is `Hrdle`): the vocabulary of the session typed into, then the spellings speech to text knows everywhere (`SPELLINGS` in `shared/stt-vocabulary.ts`), then a table of common development terms. There is no screen to add one: `hrdle stt-prompt "Hrdle=ハードル"` is where. A vocabulary word without a reading is used only when it is kana itself. The vocabulary is `sttPrompt` on the session in the list its server pushes (`sessionVocabulary`), a peer's too, read at each key: nothing is fetched, so a peer that is away or too old to send one only has no names of its own. **A term must not get in the way of an ordinary word**: it never takes the first place unless it was picked twice in a row, at most two are offered for a reading typed out, only one of the three longer words is a term and only from half its reading on, and a term whose reading the dictionary has as well (`はーどる`, `まーじ`) waits until it is typed out. A term the conversion model writes by itself (`API`, `CONVERTED`) is offered on the way only, or it would stand beside the conversion twice.

**Brackets** (`keyboard/pairs.ts`): `かっこ` offers `「」` and `（）` right after the conversion and the others behind the reading's ordinary words (`()` too, which the conversion usually is), `かぎかっこ` `「」` and `『』`. A pair picked on the band or taken by Enter goes in with the caret between its halves (`KeyTarget.insertPair`); one that a 。 or another key took with it is plain text, stopped on by space or not. In a pane that is the pair and then `ESC [ D`, as the arrows key sends it. `OpenPairs` remembers the pairs the caret is still in: the closing half typed there goes past the one that is there, a delete or an undo with nothing inside takes both halves, and a deleted word stops at the opening one. It forgets them once the field's text or caret is not as this keyboard left it, or a key that is not text goes to the pane, or the terminal is tapped or typed into itself; from then on they are ordinary characters. **In a pane the screen has the last word**: past the caret is touched only while the pane shows the pair around its cursor (`cursorText` in `components/pane-term.ts`), since an agent's question or somebody typing elsewhere changes the line without a key on this side. A screen that shows the line as one of the last keys left it behind is only late (a held delete is faster than the drawing), and what the keyboard remembers holds, for two seconds at most. Where the screen shows anything else, a delete is one character and a closing half typed is written.

**Keyboard / Input**:
- **keyboard/PaneKeyboard.tsx** - Hrdle's flick keyboard (`keyboard/SoftKeyboard.tsx`) typing straight into a pane, on the phone and the tablet alike, as a terminal's own IME does: committed text goes to the pane at once through `paneTarget` (`keyboard/key-target.ts`), and the word being composed is handed up for the pane's terminal to draw at its cursor (`PreeditOverlay.tsx`). A row of Ctrl, Esc, the arrows, Tab (flicked left, Shift+Tab) and Shift, and no key for a single Ctrl combination; Ctrl and Shift are latched for the next key, together or alone, and Shift+Enter is a new line. The chat's Esc, Tab and arrows have no row of their own (three keys across the whole width) but are in the band above (`sideKeys`), the arrows in its middle as in the row, gone while it shows candidates, and stay beside the candidates of a `/` word (`sideKeysStay`), whose palette the arrows go through. A press that lands on one just after candidates gave the place back is dropped: Esc stops the agent. The OS key hands the pane's own field to the system keyboard. Nothing on this side holds the pane's line, so `paneTarget` keeps what it sent since the last key that was not text as what lies before the caret
- **keyboard/ModelDownload.tsx** (engine in `keyboard/kana-kanji.ts`) - The page's own kana-kanji conversion, fetched and started as soon as the app is open on a touch screen (never on a PC). The wasm (10MB) and the model (21MB) are kept in Cache Storage: the model by its pinned revision, the wasm by its ETag, asked about on every load because the HTTP cache does not keep a file that size. One tab downloads at a time (Web Locks). A real download shows as a line along the top edge and a chip in the keyboard's band; the server converts meanwhile, and after a download that failed or stalled, which is said once in a toast and fetched again by itself after a minute, then twice as long each time up to 15 minutes, or when the connection is back. An engine that would not start, or that this browser would not keep, is remembered per app version and not fetched again until a reading is typed
- **keyboard/english-words.ts** (matching in `shared/english-words.ts`, counting in `backend/src/services/keyboard/english-words.ts`) - English words offered in the band from the first letter typed, as kana-kanji candidates are. `GET /api/keyboard/words` counts them on this server from `~/.claude/history.jsonl`: one count per prompt, each word in its commonest spelling, most used first. Left out: messages between agents (`[...]`, `<...>`), commands, a prompt over 400 characters or sent before in the same wording, URLs, paths, a Latin line of more than six words, the English opening ten prompts share (a program's preamble), anything like a key or hash, and a word in only one prompt. The list is the app's own server's even in a peer's pane. A pick adds no space, and goes back to kana when letters were reached from kana for that word
- **keyboard/key-queue.ts** - The order of what is typed around a commit. A key that commits a reading (a mark, a mode switch, a newline, the OS key, Enter) takes its first candidate, so one pressed before the conversion is back waits up to 800ms for it, and every key after it waits behind it; space among the candidates waits the same way and its key stays down meanwhile, but nothing waits for the further candidates a space asks for, which take several conversions; meanwhile the keys show the mode the next press will be typed in. A press outside the keyboard, a hardware key, a blur or the keyboard going away writes what waits at once, before the caret, the field or the pane can change. Enter pressed again while Enter waits is dropped, because it would send. The chat's send button goes through the same queue (`keysRef`, and `WAITS_FOR_KEYBOARD` on the button), so it sends the converted word, once. `committed` and `uncommitted` in `keyboard/composer.ts` are the one place a commit and its undoing are known, with the reading, the text and whether it was chosen by hand. Enter flicked left undoes the last commit only while `KeyTarget.mark()` says nothing has happened since: a field compares its text and caret, a pane counts what was sent (and takes back no text with a character of several code points, which programs delete by different counts), and a tap or a key outside the keyboard ends it. Backspace flicked left deletes the whole reading, a word of a field (`Intl.Segmenter`), or sends a pane `^W`, after which the caret is unknown
- **keyboard/FieldKeyboard.tsx** - Hrdle's flick keyboard for every other text field on a touch screen (search boxes, dialogs, sheets, settings), so the system keyboard never comes up: one instance in `App`, following the focus rather than each field asking. A field takes it unless it is a password (the system's password manager fills those), its input type has no caret to read (`number`, `email`), or it sits inside `data-own-keyboard` (a field with its own keyboard: the chat's composer, a terminal) or `data-system-keyboard`. `inputmode="none"` is set as the finger goes down, before the focus lands. It sits at the pane keyboard's spot and size, in the panes' slot itself for a field inside a pane (`keyboard/docked-host.ts`), and on a phone held upright under everything at full width. Where it sits beside the panes, only what is over it makes room, as a pane does for the terminal's: a layer over the screen (a dialog, a sheet, the tablet's session list) is padded clear of it only when the part holding the field would be under it (measured again as that part grows): above or below it by the keyboard's own edge, or beside it when the screen is too short for the part there (`layerRoom`). The files beside the panes (`data-kb-region`) hold the keyboard themselves and are padded, so the panes keep their size; moved there, the keyboard keeps its side and only its edge changes. Under everything at full width (a phone held upright) the whole app makes room: `#root` gives up the rows as the system keyboard takes them from `--vh` (`--kb-room-top` / `--kb-room-bottom`, `keyboard/field-room.ts`). Either way the caret (in a text area, measured from a copy of its text) is scrolled into what is left, and a dialog sized against the screen (`70vh`) is also capped by the room it has. The way back after the OS key stands where the keyboard stood. Which fields take it, and what Enter does, is `keyboard/field-choice.ts`: Enter with nothing being composed is the field's own Enter, else its form's submit, else a new line in a text area
- **keyboard/system-keyboard.ts** - Keeps Hrdle's keyboard and the system's from being up together, from `SoftKeyboard` itself, so wherever it is drawn. Chrome on Android closes the system's only as a field's `inputmode` becomes `none`, so one that comes up over such a field later stays. It is known by how much of the page `visualViewport` leaves out (a pinch, an address bar and a turning screen are not taken for one), and closed with `virtualKeyboard.hide()`. `virtualkeyboardpolicy="manual"`, which that call needs, is never left on: with it Chrome also stops closing the keyboard by itself. Over a field that uses the system's (a password), or when it does not close or is back after two closings, Hrdle's is hidden until it is gone
- **keyboard/put-away.ts / PutAwayHint.tsx** - One way to put Hrdle's keyboard away wherever it is up: a finger swiping the screen up or down (`useSwipeAway`, and the terminal's own touch handler on a phone); a tap outside a field still does too. Touches, not scroll events, because a reply scrolls the chat by itself. A swipe leaves it up when it starts on the keyboard, in the field, in `data-keeps-keyboard` (the composer, the path completions, the file editor's text) or on something whose `touch-action` says a finger drags it. It also does when the finger rested first (`HOLD_MS`) or text on the page is selected, since that finger is selecting. A tablet's terminal is the exception: its keyboard stays up while the panes are scrolled, and the header's button puts it away. The band's right end says which, until it has been done that way three times in this browser; candidates and the model's download take that place first. It is not shown where it would be wrong or unreadable: a field in `data-no-swipe-room` (the file editor's text, and the composer while it leaves almost none of the conversation), and a keyboard drawn smaller than the medium size. A word being composed is written into a field, and held by a pane's `paneTarget` for when the keyboard is back
- **InputBar.tsx** - The phone's place for `PaneKeyboard`, under the terminal, with image upload
- **TabletKeyboard.tsx** - The tablet's place for `PaneKeyboard`, and a phone's while it is held sideways (`usePhoneLandscape`), whose screen is too short for a keyboard under the terminal: in `keyboard/DockedSlot.tsx`, at the top or bottom edge where this device put it, at the size chosen in settings (`keyboard/placement.ts`), with the panes shrinking around it, and never so large that it covers the header. It steps aside when a hardware key is typed into a pane. The chat's own keyboard goes in the same slot while its field has the focus (`keyboard/docked-host.ts`), in place of the pane's, and the chat is drawn clear of it in the largest part beside it (`utils/keyboard-clearance.ts`). A pane showing its chat is left out of the keyboard's cover, since its terminal is not on screen and would otherwise send every pane above or below a keyboard in the middle; only the chat's inner element shrinks, because the pane's box is what the hidden terminal is measured by. On a phone held upright it stays under the field

**Files** (`components/files/`):
- **FileViewer.tsx** - Container with file browser and content viewer, Claude/Git change toggle, browser history navigation, file upload/download, video/audio playback. Beside a tablet's panes the column shows the list, then the file, one at a time with its bar at the top; a phone's list has a header at the top as a pane's does (back to the session, where this is) and the list's bar at the bottom; full screen and 768px or wider, the list sits beside the file. Leaving the editor with unsaved text - a segment, back, the system's back gesture - asks first, because leaving drops the draft
- **FileScreenBars.tsx** - The open file's header (folder, name, Open with, actions), the one choice of how it is shown (Preview / Source / Edit / Diff, only the ones the file has), the agent's mark on a file, and the list's bar
- **OpenWithMenu.tsx** - The built-in viewer for the file, and asking this server's main for another in its composer. Choosing a viewer that is not built in does not exist yet
- **FilesPopover.tsx** - The anchored panel the file screen's menus open in; it closes on a press outside, Escape, or the window losing focus to a framed page
- **FileBrowser.tsx** - Directory tree with a filter, name/recent sort, a dot on what the agent created or edited (from the changes list), and a breadcrumb bar whose every step navigates - up past the working directory too. A long press (or right-click) opens `FileActionsSheet`; the click the finger makes on lifting is swallowed, or it lands on the sheet's backdrop and closes it at once
- **FileEditor.tsx** - Editing a text file on a phone or tablet. A plain textarea, not a code-editor library, because it is the one surface every mobile IME composes into reliably; line numbers come from a copy of the text laid out behind it at the same width, so a wrapped line keeps its number. Keys a phone keyboard buries (Tab, brackets, undo) sit above that keyboard on a coarse pointer, inserted with `execCommand` so the native undo stack survives, with Save under them. Its header is the file screen's. The file is re-read every few seconds while open; a change on disk shows a banner with the diff, their version, or save over it
- **JumpSheet.tsx** - Go to any folder: a typed path with completion (`~` is the server's home, asked of `/browse`, not inferred from a path), this session's and the other sessions' directories, bookmarks and recent folders (`utils/file-places.ts`, per browser)
- **FileActionsSheet.tsx** - Per-entry actions: attach to chat (`@path`), edit, open folder, copy path, download, rename/move, bookmark, delete
- **CreateMenu.tsx** / **ViewerSettingsMenu.tsx** - New file, new folder and upload; text size and wrap (`Aa` beside the file's segments). `useViewerSettings` is one store for the page, so the toolbar and the viewer read the same values
- **FileContentView.tsx** - Routes file content to the right viewer (code/image/markdown/html/media)
- **ExternalViewer.tsx** / **OpenWithMenu.tsx** - Open with: the built-in viewer or one of the main's viewers that says it opens the file, remembered per file type and per browser (`utils/file-viewers.ts`). A chosen viewer is the file's Preview; Source, Edit and Diff stay Hrdle's
- **ChangesView.tsx** - Claude Code / Git change list with per-file diff navigation
- **CodeViewer.tsx** - Syntax highlighted code display
- **DiffViewer.tsx** - Side-by-side diff view for file changes
- **ImageViewer.tsx** - Image preview with zoom (uses `/files/raw` streaming for large images)
- **StlViewer.tsx** - 3D preview for `.stl`, drawn with about 200 lines of WebGL (`utils/stl-render.ts`, `utils/mat4.ts`) rather than a 3D library. Zoom / pan / reset, flat-shaded and lit two-sided so a mesh with inconsistent winding is not a set of black holes. Rotation is a matrix composed about the *screen's* axes, not a yaw and a pitch: Euler angles have poles, so an up-down drag either stops at one or flips the horizon passing it, and neither is what a model being turned over in the hand does. `mat4Orthonormalize` re-squares the basis each step, since the orientation is thousands of products deep by the end of a session. `utils/stl-parse.ts` reads both encodings, and **decides which from the byte length, not the opening keyword** - a binary STL is free to start with `solid` and exporters do it. A stored normal of zero (equally common) is replaced by the one the winding implies. The bytes arrive over `/files/raw`, like an image or a video: the whole mesh is needed, and an ASCII STL read through the 1MB text limit would come back as a plausible model with pieces missing
- **MarkdownViewer.tsx** - Markdown rendering
- **HtmlViewer.tsx** - HTML file rendering via iframe
- **PromptComposer.tsx** - Prompt text composition interface

**Dashboard** (`components/dashboard/`):
- **Dashboard.tsx** - Main dashboard container. The agents are a `Segmented` row; tabs that do not fit fold into `+N` (`fit-tabs.ts`, measured from the labels), the selected agent always kept in view
- **DashboardPanel.tsx** - Dashboard side panel wrapper (Ctrl+Shift+B). Taken hold of by its header, it goes to the left or the right of the panes as the docked keyboard moves (the same `GrabBar`); the handle is also a button for a hardware key or a screen reader. The side is kept per device (`utils/dashboard-side.ts`) and is a flex `order`, so nothing is mounted again. The panes' keyboard may sit over it on either side: `region.offset` in `DockedSlot` is how far left of the pane column its room starts
- **UsageLimits.tsx** - The 5h and 7d cycles in one card, one `UsageChart` each and one legend under both. Per-model limits are drawn as extra lines told apart by dash pattern, never by hue
- **UsageChart.tsx** / **usage-pace.ts** - One cycle. The headline is where the cycle's **average** pace lands: an amber `100% at 14:01` (7d: weekday and time) when it reaches the limit before reset, otherwise `76% at reset`; the recent pace (last 15m / 10h) sits beside it, `—` when the window holds no reading at least half its length old - readings are only written while a dashboard is open. Neither average nor headline before 5% of the cycle has gone, since utilization arrives in whole percents. A null `resetsAt` (Anthropic's answer while no cycle is running) and a reading whose cycle has since reset (Codex's figures are its last turn's) are one line each, not a chart. The line is `--key`, fading from the cycle's start to now; the 7d axis labels each local midnight with the day it begins
- **SegmentMeter.tsx** - A quantity as a row of slanted segments in `--key`; the segment the value ends in is lit by its share. Never a state colour
- **DailyUsageChart.tsx** - The latest day in Claude Code's stats file (headed by its date when that is not today, since the file lags) over seven days of messages, a day with no record as 0. No tokens: the file does not keep them per day
- **ModelUsageChart.tsx** - Each model's share of 30 days' tokens, one `SegmentMeter` row each
- **HourlyHeatmap.tsx** - Claude Code's all-time count by hour of day, as bars with the current hour lit
- **NetworkLatency.tsx** - WebSocket latency display
- **ServerInfo.tsx** - Server information and system details

**Other**:
- **NoticePrompt.tsx** - An announcement shipped with a release, shown at the top like the update prompt and held back while that prompt is up. A notice is an entry in `NOTICES` (`utils/notices.ts`: an id and the last day it shows) plus `notices.<id>.title` / `.body` in both locales; a test fails when either locale is missing. A dismissal is remembered per browser. `onlyIf` shows a notice only where the server says its condition holds (unknown counts as not). `until` keeps an install made after the event from being told it is coming; delete the entry in a later release
- **settings/SettingsScreen.tsx** - Settings, one screen for every device: pages in a column beside the page on a tablet, a list of pages (each with its current value and where it takes effect) then one page at a time on a phone. Opened from anywhere by `requestOpenSettings(page?)` (`utils/settings-open.ts`), which App answers by mounting it; asking again while it is open goes to the page asked for. Every group says whether it is this device's (the browser's storage) or this server's (every device that connects to it), because the two look the same on screen and behave differently. Its pages are `settings/*Page.tsx`; the Escape key goes to the topmost of it and its dialogs through `ui/Sheet`'s modal stack
- **settings/VoicePage.tsx** - Whether a dictation in the chat sends itself and after how long a silence (this device); the transcribers on this server, listed in the stored order and numbered by the ones an utterance reaches (`sttTried` in `hooks/useSttSettings.ts`, mirroring `services/stt-provider.ts`), rearranged with each row's up and down arrows; Groq's model, the custom server (URL, model, write-only key), installing or deleting the local engine, the stand-in switch and the vocabulary bias. Installing asks first, with the size, and the engine takes speech only at its place in the order. The glasses app's own settings screen edits the same settings
- **LoginForm.tsx** - Password authentication form
- **Onboarding.tsx** - Spotlight-style walkthrough for new users

### Frontend Hooks

- **useMultiplexedTerminal.ts** - The React side of `/ws/mux`: points the shared socket at a session, hands it the mounted layout's callbacks, and base64-encodes input. The socket itself is `services/mux-connection.ts` - one per page at module level, with auto-reconnect, the connect watchdog, keepalive pings and pong timeout, session and conversation (re)subscription, and message routing - tested against a fake WebSocket and clock. Returns `sendInput`, `resize`, `splitPane`, `closePane`, `selectPane`, `zoomPane`, `adjustPane`, `equalizePanes`, `requestViewport`, `sendClientInfo`
- **useWorkspaces.ts** - Active sessions state management
- **useSessionHistory.ts** - Session history browsing
- **useDashboard.ts** - Dashboard data fetching
- **useFileViewer.ts** - File viewing state
- **useAuth.ts** - Authentication state management
- **useTheme.ts** - The theme (Night / Day / Mono / Phosphor, `utils/theme.ts`) and the noise Mono and Phosphor draw, one store for the page. It stamps `data-palette` and `data-noise` on `<html>`; `data-theme` stays the light/dark scheme alone, so code that only asks whether the ground is pale keeps reading it. The colours are tokens in `index.css` keyed by `data-palette` (the lamps `--lamp`, `--lamp-amber`, `--key`, `--lamp-idle`, the wave's `--neon-*` / `--wave-*`), and the grain and noise layers are `ThemeEffects.tsx`, drawn into `<body>` so their blend reaches the page
- **useUiScale.ts** - Persists and applies the global UI scale factor
- **useNetworkLatency.ts** - WebSocket latency tracking
- **useLineSelection.ts** - Text line selection utilities
- **useFollowEnd.ts** - Keeps the chat at its end, or a reader further up at their place, while the keyboard, the field, the screen or the messages change size. Following is state, not worked out from the position: it ends only when the reader moves up (finger, wheel, key, scrollbar, find in page), opens a card that runs past the edge, or is watching a video. A reader's place is a paragraph on screen, held through each render and each position the list library writes, from the moment they move the list: what the position moves by without being written here is their scrolling, and the place goes along with it. **It is the only thing that makes up for what grows above the reader**: the browser's scroll anchoring (`overflow-anchor: none`) and the library's own adjustment (`shouldAdjustScrollPositionOnItemSizeChange`) are off, because two at once move the reader by the same height twice, and not every Safari has anchoring to rely on. On iOS, where writing the position ends a fling, it waits until the list stops; the rules are in `utils/chat-follow.ts`
- **useSelectionMode.ts** - Touch-selection state machine for `SelectionOverlay` (start/end cell, drag handles, copy-to-clipboard)
- **useConversationStream.ts** - Subscribes to `/ws/mux` conversation streams (`subscribe-conversation`) and exposes incremental conversation updates. The subscription carries the **pane's** `agentSessionId`, not just the workspace id: a workspace with two agent panes holds two conversations, and resolving by directory alone answers with whichever transcript was written last - a different agent from the one on screen
- **useAgentConversation.ts** - Unified conversation hook: Claude streams over the WebSocket, thread agents (Codex/Grok) poll over HTTP — chosen from the shared `AGENT_PROVIDERS` registry
- **useThreadConversation.ts** - Polling conversation loader for thread-based agents (`?agent=codex|grok`): the end first, then what changed, one request at a time, and the pages above as the reader scrolls. An answer without a cursor is an older peer's and is taken whole
- **usePeers.ts** - Peer list CRUD and state management (`/api/peers`)
- **usePeerConnection.ts** - Resolves connection info (HTTP/WS URLs, auth) for the active peer
- **usePeerSessionsWatcher.ts** - Persistent `/ws/mux` WebSocket per remote peer so `sessions-updated` pushes arrive without polling
- **usePeerServerMetrics.ts** - Fetches a peer's dashboard metrics for `PeerServerCard`
- **useHistoryActions.ts** - History operations (resume, delete, metadata updates)
- **useFlatHistoryItems.ts** - Flattens project-grouped history into a filterable list for History V2
- **useViewHistory.ts** - File viewer back/forward navigation history (browser/file/changes/diff view modes)
- **useViewerSettings.ts** - File viewer preferences (word wrap, font size) persisted to localStorage
- **useAuthBlobUrl.ts** - Fetches protected resources with auth headers and exposes them as blob URLs
- **usePinchZoom.ts** - Pinch-to-zoom gesture handling for touch devices
- **useScrollRatio.ts** - Tracks scroll position ratio of a scrollable element

### Keyboard Shortcuts (hardware keyboard)

**Every chord here is listed in `isAppShortcut` (`utils/terminal-filters.ts`),
and adding one to this table without adding it there does not give you a
shortcut.** xterm.js consumes a key it has a binding for and calls
`stopPropagation()`, so the window listener that runs the shortcut never sees
it — the pane gets the control byte instead. Whether xterm binds a chord also
depends on the pane's mode, so trying it once is not evidence: `Ctrl+Shift+Arrow`
reached the window from a Claude Code pane and was swallowed by a plain zsh one.

Which chord means which action is `matchDesktopShortcut`
(`utils/desktop-shortcuts.ts`); `DesktopLayout` only carries each one out. Its
test checks every chord it matches against `isAppShortcut`, so a chord added to
one and not the other fails there rather than silently in a zsh pane.

| Shortcut | Action |
|----------|--------|
| `Ctrl+B` | Open session modal |
| `Ctrl+Shift+B` | Toggle dashboard panel |
| `Ctrl+Shift+E` | Split pane vertically (new pane on the right) |
| `Ctrl+Shift+D` | Split pane horizontally (new pane below) |
| `Ctrl+Shift+X` | Close current pane |
| `Alt+Arrow` | Move focus between panes |
| `Alt+Shift+Arrow` | Move the current pane that way: swap with its neighbour, or with none there, to the edge. Left to the text while something is typed in a chat |
| `Alt+Shift+M` | Open the move sheet for the current pane |
| `Alt+Shift+Z` | Undo the last move |
| `Ctrl+Shift+Arrow` | Resize pane |
| `Ctrl+Shift+=` | Equalize pane sizes |
| `Ctrl/Cmd+1`..`9` | Switch session |
| `Ctrl/Cmd+=` or `+` | Increase font size |
| `Ctrl/Cmd+-` | Decrease font size |
| `Ctrl/Cmd+0` | Reset font size to the new-session size set in Settings (14px unless changed) |
| `Ctrl/Cmd+C` (with selection) | Copy selected text |
| `Ctrl/Cmd+V` | Paste from clipboard |

**`Ctrl+D`, `Ctrl+W` and `Ctrl+Arrow` belong to the pane**, and the app's
versions of those live on the Shift'd chords above. They are EOF, delete-word
and word motion in every shell, and the browser has no other way to send them —
taking them means a REPL cannot be exited from a phone. `Ctrl+D` used to split
a pane and instead exited the shell, closing the pane and, when it was the last
one, the whole workspace.

`Ctrl+Shift+W` is not available for anything: the browser keeps it for closing
its own window and a page cannot preventDefault it. Same for `Ctrl+W` and
`Ctrl+T`.

### Terminal Communication

```
Browser <--WebSocket (/ws/mux, JSON)--> Hono Server <--rex.control.v1 + per-block rex.data.terminal.v1 (Unix socket)--> Rex server <--PTY--> agent
```

The backend upgrades HTTP to WebSocket at `/ws/mux`. A single multiplexed connection manages multiple session subscriptions. Each subscription creates a `ControlSession` (one per Rex session) that reaches Rex through its `ControlTransport` and holds one stream per block for raw input, PTY sizing and output. Terminal I/O is multiplexed per-pane and per-session using `MuxClientMessage` / `MuxServerMessage` types in `shared/types.ts`.

The frontend is **render-only**: xterm.js has `scrollback: 0`, and history is held by Rex. A page is sent binary cell frames instead (CellPush, CellTerm) wherever it can draw them, and the rest of this section describes the text frames of the fallback. The server periodically and on-demand sends `PaneViewport` frames (a snapshot of `rows` lines at a given scrollback offset, plus cursor/mode metadata) which the client applies via `viewportToVTSequence()` + `term.write()`.

Key behaviors:
- **Session push**: Server pushes `sessions-updated` every 5s with full session list (replaces polling)
- **Layout**: Hrdle owns the split tree (`pane-layout.ts`) because each client's screen is a different size from the server's own window; pane PTYs are sized individually through the transport, and layout updates go to all connected clients
- **Size management**: Client sends container size, the split tree computes pane rects, xterm.js uses `setExactSize()` from layout. The boxes are drawn from the cells the layout gave, not the other way round (`utils/pane-boxes.ts`): a pane's strip and padding first, the rest by its share of the cells, so a grid always fits its box. A divider cannot be moved, by drag or by keyboard, to leave a pane less than `MIN_PANE_CELLS` (`shared/split-share.ts`). A layout's split carries the server's `share`, so the client predicts the cells of a window it has not sent yet by the server's own rounding (`treeAt`). `setClientSize` absorbs ±1-row mobile noise so viewports don't re-emit on minor resize
- **Viewport protocol**: Client sends `request-viewport { blockId, offset }`. Server replies (and live-mode subscribers also receive unsolicited pushes on frame arrival) with `viewport { blockId, cols, rows, lines, cursor, modes, historySize, offset, atTail }`. `offset=0` = live edge (the block's visible rows); `offset>0` = a slice of the scrollback N rows above, both from the block's `TerminalMirror` (or a `format` read where it has none)
- **Initial viewport**: Sent immediately on `subscribe` so mobile doesn't show a gray canvas while waiting for the first resize round-trip
- **Cursor / alt-screen**: Scanned from each pane's output stream (trailing CUP + `?25h/l`, `1049h/l` transitions; initial alt state guessed from a non-shell foreground process with zero host scrollback)
- **Lazy streams**: Read-only REST access (viewport snapshots, previews) is a plain read and never opens a stream; streams open on WS subscribe or first input
- **Scroll to live**: Tapping the terminal or showing the soft keyboard forces the client back to `offset=0`
- **Input**: Raw bytes (base64) over the pane's control stream — mouse SGR, bracketed paste, and escape sequences pass through intact; ordering guaranteed by the single stdin pipe

## CLI Commands

```bash
# Server
hrdle                    # Start server (port 5924)
hrdle -p 8080           # Custom port
hrdle -P password       # With password auth

# Management
hrdle setup -P pass     # Register systemd/launchd service
hrdle uninstall         # Remove service registration
hrdle update            # Update from GitHub Releases
hrdle update --check    # Check only (no update)
hrdle update --auto     # Auto-update mode (for timer); never crosses a release line
hrdle status            # Show service status
hrdle restart           # Restart the registered service

# Moving a machine from herdr (migration commands, deleted a month after the
# release that switches to Rex)
hrdle migrate-rex                   # Show how herdr's workspaces would be made on Rex
hrdle migrate-rex --apply           # Make them (refused while herdr is running)
hrdle cleanup-herdr                 # List what the herdr setup left on this machine
hrdle cleanup-herdr --apply         # Take it back; herdr itself and its state stay
hrdle notify                        # Does nothing: kept so a leftover hook does not fail

# Speech vocabulary for the session this runs in (session auto-resolved: the block
# it runs in, then /proc ancestry, then cwd - same as `hrdle glasses`; --session <id> to name one)
hrdle stt-prompt "音声認識、語彙バイアス"   # Add words this session is about
hrdle stt-prompt "Hrdle=ハードル"          # With how it is said, which the
                                           # local engine needs
hrdle stt-prompt --replace "音声認識"       # Replace the whole list
hrdle stt-prompt                           # Print what is set, and what is
                                           # actually sent (model, language,
                                           # prompt, how it was composed)
hrdle stt-prompt --clear                   # Back to the glossary alone
hrdle stt-prompt --no-glossary             # This workspace speaks none of this
                                           # product's words: drop the glossary
                                           # and take the whole budget
hrdle stt-prompt --glossary                # Take it again

# Where the phone is: asks the glasses app (open, location sharing on) for a fix
hrdle location
hrdle location --json

# Debugging (Bun inspector on the running service)
hrdle debug status      # Show inspector state
hrdle debug enable      # Enable inspector (port 9229)
hrdle debug disable     # Disable inspector
hrdle debug profile --seconds 30   # Enable for N seconds then auto-disable

# Help
hrdle --help
hrdle --version
```

A release line is the minor while the major is 0 (`0.3.x`), else the major.
`--auto` installs the newest release on the running line (`pickReleases` in
`commands/update.ts`, over the release list rather than `releases/latest`), so
a patch to the old line still reaches it after a new line is out; a release
that starts a new line waits for a manual `hrdle update`, and the dashboard's
version panel says so (`manualUpdate` on `HrdleUpdateStatus`). That is the
switch for a release that cannot be taken unattended. The release workflow
marks a release latest only when its tag is the highest, because `install.sh`
installs latest and a late patch to the old line would otherwise take it.

### CLI Options

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --port` | Port number | 5924 |
| `-H, --host` | Bind address | 0.0.0.0 |
| `-P, --password` | Auth password | none |

### Requirements

- Tailscale must be running (used for HTTPS certificates)
- Run `sudo tailscale set --operator=$USER` once to allow cert generation
- macOS: Install Tailscale via `brew install tailscale` (App Store version lacks CLI)
- A Rex server must be reachable on this machine: install Rex and run `rex server install` once (a socket-activated user service on Linux). hrdle does not start one itself and exits at start with `error: the Rex server is not reachable` when there is none. Rex saves its sessions and restarts each agent from its trusted resume record, so agent sessions survive server restarts
- For each agent to report which conversation a pane holds, install the agent integrations once: `hrdle setup` does it where Rex is installed, and the dashboard offers a button when one is missing

## Notifications

A response finished, or an agent waiting on a question, reaches the browser as
an OS notification. Nothing is installed in any agent for it: every agent,
and any other program that chooses to, reports its own state to Rex (OSC 7501), and `RexTurnNotify` turns a pane going
to `done` into a `Stop` and one going to `blocked` into the
`PostToolUse`/`AskUserQuestion` that marks a question, posted to `/api/notify`
in-process with the agent's own one-line summary as the text.

### How it works

```
Rex block status (done / blocked) -> RexTurnNotify -> POST /api/notify (in-process) -> WebSocket broadcast -> browser Notification API
                                                                                     \-> while the glasses are up: a relay info item -> the G2 screen
```

While the glasses app is present (a subscriber of `subscribe-glasses-relay`), a
notification goes to the G2 rather than the browser. `/api/notify` resolves the
session/pane from the event's `session_id` (the agent session id) or its `cwd`
(`resolveHookTarget`) and creates an `info` relay item with a 90-second TTL
(`postHookRelay`). `hook-event` carries `deliveredToGlasses: true` only when an
item actually landed, and the frontend skips `fireHookNotification` only when
that flag is set. With no glasses, an unresolvable session or a rate limit, the
flag stays down and the browser notification goes out as before (a duplicate
notification beats a lost one). Indicator updates always run regardless of the
flag.

While a pane is `blocked` and a waiting item exists, no event-derived info is
created (it would only say the same thing twice). Conversely, if the event
arrived first, the derived info (`source: 'auto'`) is removed once the waiting
item appears. An agent's own `hrdle glasses` note (`source: 'agent'`) is
unrelated and stays.

`/api/notify` still accepts a hook body posted from outside (unauthenticated,
normalizing Grok's camelCase shape in `normalizeHookBody`),
but nothing hrdle installs posts to it any more.

### Speech to text on the glasses

The G2's SDK only hands over raw PCM, so transcription happens on the server at
`POST /api/glasses/stt` (`routes/glasses.ts`) through Groq
`whisper-large-v3-turbo`. `GROQ_API_KEY` never leaves this host.

**One function resolves what is sent, and one endpoint reports it.**
`services/stt-request.ts`'s `resolveSttRequest({ sessionId, lang })` returns the
whole request - model, language, prompt, each value's source, and for the prompt
which group produced which term and where the budget cut - and
`GET /api/glasses/stt-preview?session=&lang=` serves exactly that object. The
route calls it once and packs the result into the `FormData`; it decides
nothing. Split across several functions with a precedence rule each, "what is
this session sending" can only be answered by reading all of them, and the
answer comes out confidently wrong. The Groq key is deliberately **not** in
there: it is write-only, and a preview carrying it would be the way it came back
out.

`services/stt-prompt.ts` composes the vocabulary-biasing `prompt`. Its order is
**the speaking session's own words, then the glossary**, filled up to what fits
Whisper's 224-token ceiling (190 characters) - and the session may take **no
more than half of it**, so the glossary is there whatever else is set.

**A new workspace takes a copy of the glossary and stops sharing it.** From
creation its vocabulary is one list it owns, so terms it will never say can be
deleted - which a shared layer cannot offer. Workspaces that already existed
keep taking the shared glossary at composition time; **one of them can decline
it wholesale** (`hrdle stt-prompt --no-glossary`, stored beside its theme), and
then its own words take the whole 190. The glossary is the words *this product* is made of, so a workspace about
cooking or bookkeeping cannot spend the half held for it: measured on the
health-and-cooking workspace, 18 of its own terms filled 90 of the 95 it was
allowed while 96 characters went to nineteen development terms that are never
spoken there. The half-budget reservation exists to stop one group filling the
line; a workspace sharing with nothing has no second group to protect, so the
reservation lifts with the glossary.

A term added to the glossary on new evidence therefore reaches **new**
workspaces only. That is the trade the copy is for: the curation loop is worth
less than a workspace being able to prune, and a workspace that wants the
current list can take it with `--replace`.

**A term may carry how it is said**: `Hrdle=ハードル`, or
`Tailscale=テイルスケール/テールスケール` for two ways. Whisper's prompt gets
the written form alone. The local engine needs the reading, since it listens for
the kana and writes the term in its place: without one `Hrdle` was written 0
times in 20, with one 20 in 20. The names in `SPELLINGS` (`shared/stt-vocabulary.ts`) bring their
readings from that table. Adding a term that is already there with a reading
gives it the reading, and where the local engine is installed `hrdle stt-prompt`
names the Latin terms added without one. The glossary is not sent to it: it
writes those words correctly by itself, and they cost the names accuracy.

**Writes add rather than replace** (`--replace` to swap the list). A vocabulary
is a list that grows, and a caller that meant to add one word and replaced the
list instead loses the rest with nothing in a transcription to show it. Nothing
is truncated to fit either: an add that would overflow 190 characters writes
nothing and says what it would have been, because a list cut down invisibly is
the failure this area keeps producing.
`HRDLE_STT_PROMPT=off` disables the bias entirely, and any other value replaces
the whole line (for A/B testing; the variable name is composed by `envVar()`
from `binaryName` in `identity.json`). A switch on the settings screen
(`sttBias`) disables it too, which is the same decision made by someone wearing
the glasses rather than someone with a shell.

There is no third group between the two, and adding one has no job to do: a word
that gets said belongs in the glossary, and a word about to be said is the
session's to write. A `glasses-settings.json` may still carry a free-text
vocabulary field of that shape - an `off` in it reads as the `sttBias` switch's
"disabled", and any other words in it are dropped.

The first group is per session: `?session=<workspace id>` on the STT
request names who is speaking, and `PUT /api/sessions/:id/stt-prompt` stores a
short phrase against that session in `SessionMetadataService`, beside its theme.
The glasses send it from `voiceTarget.sessionId`, which is the workspace the
reply is going to. **The agent in the session can write it itself** - `hrdle
stt-prompt "音声認識、ハルシネーション"` resolves which session it is running in
the same way `hrdle glasses` does (`commands/session-target.ts`) - which is the
point: what is about to be said is known in the session, and not anywhere else.

**Workspace names are not in the prompt, and do not put them back.** A label
looks like a coinage nothing else can supply (「2脚ロボ開発」), but it is not a
name: the naming convention appends a status suffix (`— 作業中`, `— 完了済`) and
agents write the reason for an interruption into parentheses, so a label is a
sentence written for a person reading a list. Thirteen of them spend 189 of the
190 characters, which leaves `タブ` as the only glossary term that fits while
`リリース`, `コミット`, `リベース` and `ペイン` - the words actually reported as
misheard - are all pushed out. The half-the-budget cap is what stops the
session's own group doing the same.

The key, the language, the model and that switch are settings, editable from the
glasses app's own web screens (the phone companion UI and the simulator) and
stored by `services/glasses-settings.ts` in `<dataDir>/glasses-settings.json`
(0600, since it can hold a key):

| | Precedence | Notes |
|---|---|---|
| Groq key | setting, then `GROQ_API_KEY` | Write-only through the API - `GET /api/glasses/settings` reports only whether one is set and where it came from. **Sent to Groq and to nothing else**: a custom endpoint has its own `sttEndpointKey`, because a key belongs to one destination and a URL somebody typed must not receive this one |
| Language | `?lang=` on the request, then the setting, then `ja` | `auto` sends no language at all and lets Whisper detect it. The glossary is Japanese, so a prompt of its own is what makes another language work properly |
| Order | setting (`sttOrder`, every transcriber once), else the custom endpoint first where one is set and Groq otherwise, then the local engine, then the other external one | One read, `sttOrderOf` in `glasses-settings.ts`, feeds `sttTargets()`. A transcriber that is not set up - Groq with no key, the custom endpoint with no URL, the local engine not installed - is passed over wherever it stands, and keeps its place for when it is; the first one left is the one Settings numbers first. The fallback switch (`sttFallback`, default on) is whether an utterance goes on down the order when that one fails (429, 5xx, 408, no answer); one that does not know the language is passed over only then. **With the fallback off and the local engine the one used, nothing falls back outward**, so speech kept on this machine fails here rather than leaving it - when the engine dies, when its files are gone (it was installed and not removed: `LocalSttInstall.kept`, written at start and on every read, reported as `localGone`), and in a language it does not know. "The one used" counts only what is set up ahead of it, as Settings numbers it. Removing it from Settings is the one way the next one takes over; one never installed is passed over. An utterance refused because the engine has gone answers 500 with `screen`, the lens's text in place of its stock failure (`SttFailure`), and Settings and the glasses panel say so while `localGone` holds. Each one that failed is passed over for a minute (`shouldSkipTarget`, per URL, the local engine included - a stuck worker is given up after 60s), unless every one is down. `sttProvider` in a PUT is a screen that chooses only the first (the glasses app up to v0.0.95, hrdle-setup): it moves that one to the front, and for the local engine switches the fallback off, because those screens show Haas first as speech that stays here; choosing another there turns back on only a fallback that did (`sttFallbackOffForLocal`). Both are in `firstOnlyScreen`, deleted once hrdle-setup and the ehpk send `sttOrder` |
| Model | setting, then `whisper-large-v3-turbo` | A closed set (`STT_MODELS` in `shared/types.ts`) - an unknown model is a 400 on every utterance and the wearer sees only "STT provider error" |
| Vocabulary bias | `HRDLE_STT_PROMPT=off` or the `sttBias` switch turns it off; `HRDLE_STT_PROMPT` set to anything else replaces the line; otherwise composed | The env var replaces and the switch disables, and nothing a screen saves does either: a field reachable from the device must not be able to silently disable everything else. The env var can switch the bias off but the screen cannot switch *that* back on, and says so |

**`GET /api/glasses/settings` reports what is stored, never what would be
sent.** It has no session, so it never could, and a field on it that looks like
the sent prompt only buys a per-session bug that does not exist.
`/stt-preview` is the endpoint that answers, and `hrdle stt-prompt` with no
arguments prints the same object in the terminal.

**Every transcription is written into the screen recording, with what produced
it.** `recordSttRequest` (`glasses-screen-recorder.ts`) appends an `stt` line -
model, language, the prompt as sent and where it came from, the session, the
audio length, the text, and the raw text when `stt-corrections` changed it -
just before the `[confirm]` frame that shows the result. This is the whole of
the measurement: the audio is not stored, so a model or a prompt can only be
judged by reading transcripts back, and until this a transcript did not say
which model wrote it. Comparing `whisper-large-v3` against turbo therefore
rested on remembering when the setting was last changed, which is not a
measurement. The line is off with the recording (`HRDLE_GLASSES_RECORD`), and
it is a fifth shape in `RecordedGlassesLine` - the replay player decides what
to paint by ruling the event shapes out, so a new one must be named in
`isFrame` or it gets painted as nonsense.

The settings screen ships in the ehpk, so **the phone companion UI only gains it
after `/glasses-upload`**. The simulator the server serves at `/glasses` updates
with the server itself.

Note that **silence and very short clips produce hallucinations** (a stock
sign-off phrase, typically). The prompt does not remove them, so a length and
volume floor is needed separately.

### Events

| Event | Notification |
|-------------|-------------|
| `Stop` (a pane went to `done`) | Response complete |
| `PostToolUse` (AskUserQuestion; a pane went to `blocked`) | Waiting for your input |
| `SubagentStop` | Subagent finished |
| `TaskCompleted` | Task complete |
| anything else | Hook: {event name} |

### Notes

- Allow notification permission in the browser on first visit
- Several WebSocket connections still produce one notification, thanks to the
  debounce
- The glasses only show notifications from the one Hrdle they are connected to,
  so `deliveredToGlasses` is set only by the server where the event happened. A
  peer's notification appears in the browser as before unless glasses are
  connected to that peer

## Internationalization (i18n)

Hrdle supports English and Japanese. Language is automatically detected.

### Frontend (Web UI)

Uses `react-i18next` with browser language detection:
- Translation files: `frontend/src/i18n/locales/{en,ja}.json`
- One name per thing: `frontend/src/i18n/terms.ts` is the term table (Needs you / Working / Done · unseen / Idle in both languages, ペイン / Pane for a Rex block, サーバー / Server for another install, Main). `terms.test.ts` fails when a name it replaced comes back in either locale, the server's table or the glasses app's, and when en and ja disagree on their keys. `untranslated.test.ts` counts words written into JSX outside `t()` per file, and a count may only go down
- Language switcher in UI (EN/JA button)
- Preference saved to `localStorage` (`hrdle-language`)

### Backend (CLI)

Uses custom i18n module with embedded translations:
- Module: `backend/src/i18n/index.ts`
- Language detected from environment variables: `LANG`, `LC_ALL`, `LC_MESSAGES`
- Japanese locale (`ja_*`) → Japanese, otherwise English

### Glasses app

`glasses/src/i18n.ts` — a lookup, a language and a way to change it, rather than
react-i18next (nothing there is React and the ehpk pays for every kilobyte).
Language comes from a saved choice, then `navigator.languages`, then English.

It carries only what could not move to hrdle-setup: the voice-input settings
panel, which the browser simulator also renders, and the errors from reading a QR
code, which happens on the device because the camera does. The tests assert both
tables carry the same keys — `t()` falls back to English, so a missing key does
not break a screen, it produces one sentence in the wrong language, which is
exactly the kind of thing nobody notices.

**What the G2 itself draws stays English.** Japanese is full-width, so the line
widths in `metrics.ts` and the seven-line clamp would all have to be re-reckoned;
that is its own piece of work rather than a translation.

## Type Sharing

Types are defined in `shared/types.ts` with Zod schemas for validation. Import from `../../../shared/types` in both backend and frontend.

Key types: `ControlClientMessage`, `ControlServerMessage` (per-session terminal I/O), `MuxClientMessage`, `MuxServerMessage` (multiplexed WebSocket protocol), `PaneViewport` / `PaneCursor` / `PaneModes` (viewport frames), `SessionResponse`, `BlockInfo`, `WindowInfo` (a session's windows; `SessionResponse.windows`/`activeWindowId`, only when >1 window), `TmuxLayoutNode`.

## What Hrdle is next to

Written down because it is easy to get wrong by assuming rather than looking.
Anyone about to describe this product
— a README, a store listing, the setup guide — should read this first.

The agents are not the competition. Claude Code, Codex, Grok, OpenCode and pi are the
things being run. The competition is:

| | What it is | Where it wins |
|---|---|---|
| **Even Terminal** (`@evenrealities/even-terminal`, "Terminal Mode") | Even Realities' own. Spawns **one** agent, renders it to the G2, turns R1 gestures into keystrokes. QR pairing, Tailscale recommended. macOS/Linux/Windows | One agent on your glasses. One `npm install -g`, no Rex. Made by the people who made the glasses. Its own readme: "a renderer + input bridge, not a runtime" |
| **cmux** (cmux.com) | Native macOS terminal for running agents in parallel: tabs, split panes, embedded browser, socket API — **and an iPhone app that mirrors the terminals** | Sitting at a Mac, watching several agents. Also does remote (SSH, attach to tmux) |
| **Rex on its own** | Everything Hrdle knows about sessions: panes, each agent's state, resume | At a computer, in Rex's own app. No extra layer to install |

So three things that read like differentiators are **not**:

- *"Sessions are yours to control"* — that is Rex's, and a Hrdle session **is**
  a Rex session
- *"See your agents on your glasses"* — Even ship that themselves
- *"Reach it from your phone"* — cmux has an iPhone app

What is left, and is true: **you need never open a computer again.** Not to watch
a session — to *start* one. `even-terminal` spawns its agent in the directory it
was launched from, so the work begins at that keyboard; cmux is a window onto the
Mac you are at. Both watch work begun at a desk. Hrdle starts it without one: a
new session from the phone (name, directory, agent, machine — the create modal in
`WorkspaceList.tsx`), spoken instructions, answers from the glasses. Several
sessions, across several machines.

Voice is the main input, not an extra. The ring wins only when the agent has
already narrowed the answer to two — which makes a Groq key part of setup rather
than an optional afterthought.

## Where the setup wizard lives

**Not in this repository.** It is [hrdle/hrdle-setup](https://github.com/hrdle/hrdle-setup),
served from Cloudflare Workers, and the glasses app frames it in an iframe.
Do not "fix the wording" in `glasses/src` — there is none there to fix.

**A push to that repository's `main` is the deploy** — Cloudflare builds and
publishes it, and there is nothing to run afterwards. Its `bun run deploy` is
the other path, for a change that must not be on `main` first, and it needs a
`CLOUDFLARE_API_TOKEN` the automatic build does not. Said here because the
change that reaches for it is usually one made *here*: a server response the
guide's mirrored settings panel reads, where the merge over there looks like
half a job and is not.

`phone-ui.ts` is a frame plus answers to three postMessage requests, and the
boundary is not a preference:

- **The store.** `startGlassesMode` reads the server address from the *host's*
  store when the app starts on the G2. Another origin's `localStorage` does not
  exist as far as the glasses are concerned
- **The camera.** The QR scan is `captureImageFromCamera`
- **Every request to the server.** The guide was going to call the API directly —
  the server does answer `Access-Control-Allow-Origin: *`. **Private Network
  Access stops it**: the guide is public-origin, a tailnet address is inside
  CGNAT space, and Chrome refuses that crossing whatever CORS says. Measured:
  from `hrdle-setup.*.workers.dev`, `api.github.com` returns 200 and a `.ts.net`
  host fails to reach the network at all

There is no offline copy of the guide, deliberately: the setup it describes ends
in reaching a server over a tailnet, so a phone with no internet cannot finish it
anyway, and a second copy of seven screens is a second copy to keep correct.

The two repositories' `i18n.ts` files carry the same keys and sentences on
purpose. Change one, change the other. `hrdle-setup/src/identity.ts` mirrors
`identity.json` for the same reason `install.sh` does — it cannot read the file.

## The icon

`frontend/public/favicon.svg` is the source of truth for its geometry, and its
own comment says what it is: *a scanner mid-sweep. 11 segments / lamp at 0.33
(left of center) / band folded by S*0.028*. A Knight Industries nose. The still
mark is one frame of something moving, which is why an animated version sweeps
rather than pulses.

Port those numbers; do not redraw it by eye. `src/brand.ts` in [hrdle/hrdle-setup](https://github.com/hrdle/hrdle-setup) computes
every lamp from that geometry and was checked against the source — all seven red
lamps and all three white cores agree to within 0.007 units of 512. Each lamp
carries its source opacity as an SVG presentation attribute so a stopped
animation falls back to the artwork as drawn rather than to something flat.

## Rules for agent-specific handling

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

## Rules for adding an agent's question reader

A pane's question is read by an agent-specific reader and nothing else:
`pane-readers/<agent>.ts` for the screen, one branch in `readStructuredQuestion`
(`services/pane-question.ts`), one entry in `READERS`
(`pane-readers/index.ts`), and the shared `planAnswer`/`executeAnswer` for the
keys. **Adding one must not change another agent's path** - if a shared helper
has to move, the other agents' tests are the check. The reader is written
against a captured pane rather than a relaxed pattern, and it reads the panel's
shape rather than its (translated) wording. The full procedure is
`.claude/skills/pane-reader/`.

## Rules for working on the glasses app (`glasses/`)

### What the phone app's WebView will not do

Measured on device, against an Android 16 phone with the app holding camera
permission at the OS level. The WebView is
**flutter_inappwebview** (it announces itself in `globalThis`), and it refuses
web content three ways:

| Asked for | What happens |
|---|---|
| `getUserMedia` | `NotAllowedError` while `permissions.query` still reads `prompt` — denied *without being asked*, which is what an unimplemented `onPermissionRequest` looks like |
| `<input type=file capture>` | `click()` returns, nothing opens, and 15s later the page has not even been backgrounded. No `change`, no `cancel`. `onShowFileChooser` unimplemented |
| `clipboard.readText()` | `NotAllowedError: Read permission denied` |

All three are the host app's unimplemented callbacks. Nothing on this side fixes
them, and `camera` in `app.json` does not help: it grants the SDK's
`captureImageFromCamera()`, not the WebView. Reinstalling the plugin changed
nothing, which is what ruled out "the permission was never granted".

So **the setup screen asks for a short address instead of scanning anything**
(`resolve-host.ts` → `services/discovery.ts`). What the WebView does do is
accept typing, so the job was making the typing short: nine characters rather
than forty-three.

**There is no QR scanner, and writing one back is not the fix.** Code with no
route to it costs more than the day the host might implement
`onPermissionRequest` is worth: modules, a jsQR dependency, blocks of translated
strings and — the expensive part — a story told across the app, the setup site
and the installer about a code that nothing can read. `hrdle address` prints two
lines of text instead of drawing anything (`hrdle qr` is accepted as an alias).

A decoder (BarcodeDetector first, then jsQR over the full frame, a centre crop
and native resolution — a 150px code in a 4000x3000 photo reads from the crop
and fails everything else) and `camera-probe.ts`, the screen that produced the
table above, are in the git history. If the platform ever changes, recover that
commit before re-testing any of this rather than starting the investigation
over.

### What `app.json` asks for

Two permissions, and the list is derived from the SDK calls rather than from
what the app looks like it might want:

| | Why |
|---|---|
| `network` | Every request to the server, and the guide iframe |
| `g2-microphone` | `audioControl(true, AudioInputSource.Glasses)` in `display.ts` |

**`camera` is not one of them, and declaring it buys nothing.** It grants the
SDK's `captureImageFromCamera()`, which **nothing in `glasses/src` calls** — web
content reaching for `getUserMedia` or `<input capture>` is reaching for web
APIs the manifest has no say over (the table above). Declaring it asks a user to
grant a camera that cannot then be opened. If the host ever implements
`onPermissionRequest` and a scanner is wired up again, it still will not be
needed; `captureImageFromCamera()` would be.

The valid names are fixed by the packer, not by us —
`["g2-microphone", "phone-microphone", "album", "location", "network", "camera"]`
in `evenhub-cli`'s schema, each with a `desc` of 1 to 300 characters. `desc` is
shown to the user when the permission is asked for, so it is prose for an
audience that is not us: same rule as the changelog.

### The simulator

**The simulator is part of the implementation, not a bonus. Fixing only the
device does not count as done.**

The browser simulator in `src/debug-ui.ts` goes through the same
`GlassesController` **and the same `updateDisplay()`** the device does: it
supplies a bridge that records containers rather than sending them to a host,
and the canvas paints what that bridge holds. So the rebuild-vs-upgrade
decision, the skip-if-unchanged record, which container id a string is addressed
to, and every container's geometry are decided once, in `display.ts`, for both.

A second implementation of where those strings go - the simulator laying the
screen out itself from `screenText()` - is what produces the divergences that
cost real debugging time: character widths off by one, paging repeating the
previous line on the device only, tofu on the device only, a recap missing in
the simulator only, a notice strip 36px from where the device drew it.

What is still **not** shared is the glyphs themselves: this window draws with a
browser font at the firmware's own advances, so a character the panel has no
glyph for can still appear here. `stripUnrenderable()` catches those it can
measure. So the order remains **check on the simulator, release, check on the
device**, and the simulator alone is never the finish line.

While implementing:

- When you add a platform capability, **implement it on both the device
  (`main.ts`) and the simulator (`debug-ui.ts`)**. The shared surface is
  `GlassesPlatform` in `controller.ts`. Doing one side is how you manufacture a
  symptom that only reproduces on the device
- Wording belongs in `screenText()` and layout in the `build*()` container
  definitions, both in `display.ts`. Written straight into a renderer, they
  appear on one side only - and a position recomputed in `debug-ui.ts` is a copy
  of one in `display.ts` that will drift without either side noticing
- To show a symbol, add a substitute to `SUBSTITUTES` in `metrics.ts` (preserving
  the meaning, as a check mark becomes a circle). Anything without one is dropped
  by `stripUnrenderable()`, which also runs in the simulator
- localStorage goes through `storage.ts` (keys derive from `storagePrefix` in
  `identity.json`, and older keys are consulted only when reading). The product
  name, port and repository come through `define` in `vite.config.ts` - no
  literals in `glasses/src`

The simulator:

```
https://<host>:5924/glasses          # served by production
https://<host>:5924/glasses?player   # screen-mirror recording replay player
https://<host>:5924/glasses?widget   # dashboard widget emulator (Card and Expanded)
bun run --filter glasses dev         # vite dev -> :8391
```

The widget emulator draws both views from `glasses/widget/layout.json` and the
manifest's `responseMap` / `bindings`, filled from the server's live endpoint, the
manifest sample, or JSON edited on the page, and reports each container's clipped
lines and bytes against the 512 cap. The official simulator cannot show a widget
at all. Its wrapping is the panel's (`splitLines`) at the widget's 28px line, a
reading of the documented rules rather than the Even app's renderer, so the
device still has the last word.

The replay player is its own page on purpose — its first version lived in the
simulator's side panel, a whole screen away from the panel it was driving. It
shares the simulator's canvas painter (`panel-paint.ts`), so a replayed frame
wraps and clamps exactly as the wearer saw it.

`?hub=<url>` points at another server and `?bg=<image URL>` replaces the
background. **The microphone is real** - it calls `getUserMedia` and hits
`/api/glasses/stt` (Groq) for real, so verifying speech recognition needs no
glasses. Typing into the "STT result" field short-circuits the transcription.

There are three ways to capture the screen and **they show different things**, so
pick deliberately rather than settling for one:

| How | What it tells you |
|---|---|
| **"Copy screen"** (framed text) | Wrapping, line count, clipped characters. Diffable, pasteable into an issue, cheap |
| **`agent-browser screenshot "#lens" <path>`** | Reflections, how it sits against the background, real legibility. **Text cannot answer this in principle** |
| **The "Save PNG" button** | **For submitting to the EVEN Hub store**. A transparent PNG with no background (576x288) |

The second exists because the G2 is a see-through display. Green text over a
bright wall or a screen becomes unreadable, and text-only capture can only ever
tell you it was drawn.

The third has a different purpose. **The EVEN Hub store listing brings its own
background**: choosing an Environment (Home / Office / Store / Cafe) composites
our drawing onto a photo of that room. A submitted image must therefore be the
drawing and nothing else, which rules out `screenshot "#lens"` - it bakes in the
simulator's background. `#g2-canvas` is already 576x288 with a transparent
background and lit pixels in green across 16 alpha levels, so the button saves
rather than converts. The file name carries the mode
(`hrdle-glasses-conversation-....png`).

To use the microphone headlessly, substitute `getUserMedia` (without it
`startMicCapture` fails and the screen jumps straight to "(nothing was
recognized)"):

```js
navigator.mediaDevices.getUserMedia = async () => {
  const ctx = new AudioContext(); const dest = ctx.createMediaStreamDestination();
  const osc = ctx.createOscillator(); osc.connect(dest); osc.start(); return dest.stream;
};
```

A change confined to the server (`backend/`) needs no ehpk rebuild - STT and
relay behavior live there. Building and uploading to EVEN Hub is the
`/glasses-upload` skill.

### Put the behavior on the server, not in the app

An app change costs a build and a store review, so **anything that could differ
between agents, or change when one of them redraws something, belongs on the
server and travels on the item**. The app is left with the parts only it can
know - what is on its screen, what the wearer just did, whether someone is
mid-utterance.

This has been paid for more than once. `present` moved the "does this deserve
the screen" rule out of the app after a question sat behind a banner for ten
minutes. `choiceKeys` moved "which key answers this row" out after grok turned
out to write its own, and now carries the arrow walk that reaches claude's
multi-select text field. `choiceFieldRows` says which rows are a field rather
than letting the app infer it from a label's shape. And `present` earned its
keep a second time: a wearer opening the app was handed fifteen questions in
twenty-five seconds, because the app takes the queue one at a time and each
dismissal reveals the next - demoting a *backlog* to `banner` in the snapshot
stopped it without an ehpk, and the questions stayed in the list, which counts
them already.

**An item an agent posted expires; an item a pane's blocked epoch owns does
not.** The epoch is what ends the second kind, and a pane blocked for a week is
still blocked - expiring it would only have the next snapshot synthesize it
again. The first kind has nothing to end it, which is how a question from six
days ago was still asking.

When a fix seems to need app logic, look for the version of it that is a field
on `GlassesRelayItem` and a reader on this side. Reach for an ehpk rebuild only
for what is genuinely about the screen or the gesture - and when one is
unavoidable, spend it on making the *next* one unnecessary.

## Linting

Uses [Biome](https://biomejs.dev/) for linting. Configuration in `biome.json` at project root.

- a11y rules (`useButtonType`, `noSvgWithoutTitle`, etc.) set to `"warn"` — not blocking CI
- Biome 2.x config format: `{ "level": "warn" }` (NOT just `"warn"`)
- Run `bun run lint` to check all packages

## Debugging

### Remote Logging

Frontend `console.log/warn/error/info` calls are automatically sent to the backend via `/api/logs`. Logs are written to `/tmp/hrdle-browser.log`.

This enables debugging on mobile/tablet devices without access to browser DevTools. Use `tail -f /tmp/hrdle-browser.log` to monitor frontend logs in real-time (also exposed via `GET /api/logs`).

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
