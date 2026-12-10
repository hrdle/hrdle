# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Codex and other coding agents should use this file as the single source of repository guidance; `AGENTS.md` only points here.

## Project Overview

Hrdle is a web-based terminal session manager for coding agents — Claude Code, Codex, Grok, Kimi, OpenCode, pi and Hermes. It runs them in herdr workspaces and provides a web UI for remote access from tablets/mobile devices.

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

No emoji in comments, log output, CLI output, `CHANGELOG.md` or commit messages. Status is carried by the words themselves (`error:`, `warning:`, `done`), not by a glyph. Two exceptions, both functional rather than decorative:

- `glasses/src/metrics.ts` — the emoji-to-G2-symbol substitution table; the emoji are input data the firmware cannot render
- Emoji used as a control's own label where it is the affordance (the file-picker key in `frontend/src/components/Keyboard.tsx`)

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

**The mechanism is not the migration.** `migrateDataFileName` in
`utils/storage.ts` carries a data file across a rename of the thing that owns
it, and it stays — it is a utility like `atomicWriteFile`, and renaming a
service is a thing that keeps happening. What expires is each *call*: one line
plus one `LEGACY_*` constant, carrying its own delete-by date at the call site.
`services/stt-usage.ts` is the worked example.

## Commands

```bash
# Development (starts both backend and frontend)
bun run dev

# Individual services
bun run dev:backend   # Backend only (port 3457)
bun run dev:frontend  # Frontend only (port 5174)

# Testing and linting
bun run test          # Run all tests
bun run test:e2e      # E2E tests (frontend only)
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

- **HerdrClient** (`services/herdr-client.ts`) - Low-level herdr socket API client: NDJSON RPC over `~/.config/herdr/herdr.sock` (one connection per request; `events.subscribe` held open), streaming-safe UTF-8 line reader, pane id mapping (`%N ↔ wK:pN`), and `PaneController` — a persistent `herdr terminal session control` subprocess per pane carrying raw PTY input (base64, no sanitization), absolute PTY resizes, and `terminal.frame` output records
- **HerdrControlSession** (`services/herdr-control.ts`) - One instance per Hrdle session (= one herdr workspace). Owns the pane split tree, tracks the focused pane, spawns lazy per-pane controllers (WS subscribe / first input only — read-only REST never takes over a pane), scans frames for cursor position and alt-screen state, client lifecycle with 30s grace period. **Renders a single tab**: a herdr workspace is `workspace > tab > pane`, so it filters to the active tab (`workspace.get`'s `active_tab_id`), follows tab switches via `tab.*` events (`switchActiveTab` re-hydrates the tree), and never merges tabs into one flat chain. `selectTab`/`createTab`/`closeTab` drive the tab set. Also `captureViewportHerdr`: viewport composition from `pane.read` (visible at offset 0, `recent` slice for scrollback, capped at herdr's 1000-line read limit)
- **HerdrLayout** (`services/herdr-layout.ts`) - Hrdle-owned split tree (herdr's own grid can't be resized headlessly): split/close/zoom/ratio adjust/absolute pane sizing, rendered to tmux-convention `TmuxLayoutNode` rects for the frontend
- **HerdrService** (`services/herdr.ts`) - Session-level operations mapping Hrdle sessions onto herdr workspaces: list (with agent detection from `pane.process_info`, native agent session ids from `agent.list`, `blocked` status), create/kill, previews, and `moveSession` — herdr's workspace order **is** the session display order, so a reorder is a `workspace.move` and nothing is stored on the hrdle side. **A session's id is herdr's `workspace_id` (`w5Q`), never its label**: the label is text a person edits, and the workspace-naming convention has every agent rewrite it twice per task, so addressing by it makes a session's address change mid-conversation — spoken replies 404 against a name that has just been rewritten, and the next thing said goes to a different session. A label is still *accepted* (it is what `hrdle send local:dev:%1` types, and what an already-installed ehpk still holds), but an ambiguous one resolves to nothing rather than to whichever workspace sorts first, and the delivery paths say so instead of answering 404.
- **HerdrUpdateService** (`services/herdr-update.ts`) - Detects herdr binary-vs-server version skew (`herdr update` swaps the binary but leaves the running server old) by parsing `herdr status --json`, cached 30s and refreshed off the dashboard poll. Reports only — applying (`herdr update` + supervised restart; for a Homebrew-managed binary `brew upgrade herdr` *before* the bounce instead, because `herdr update` refuses brew installs with exit 1) is an explicit user action via `POST /api/herdr/apply-update`; never the `hrdle update --auto` timer, never `--handoff`. A failed self-update no longer strands the stopped server — the supervisor is restored on the old version. The `brew` used is the one whose prefix owns the Cellar, never the one on PATH: the service PATH lists `/usr/local/bin` first, so an Apple Silicon machine with a leftover Intel Homebrew upgraded nothing and reported `Error: herdr not installed`. **The apply outlives its request** — a bottle download runs past both the browser's fetch timeout and Bun's `idleTimeout`, so `POST /apply-update` answers 202 and the outcome is polled from `GET /apply-status`. Unreadable status degrades to no warning
- **LaunchdUpdateJob** (`services/launchd-update-job.ts`) - On macOS, the server registers the daily update job with launchd again a minute after it starts, waiting while that job runs (booting a job out kills it, and it may be the update that restarted this server). launchd keeps a code requirement for each job's program from when it was registered; `hrdle update` replaces the program and re-registers only the server's job, so the update job's next run was refused (`Unable to get updated LWCR`, exit 78) without a line in `update.log`, and auto update stopped
- **RexReadiness** (`services/rex-readiness.ts`, `shared/rex.ts`) - Whether this machine is ready for the release line that runs on Rex alone (`REX_REQUIRED_FROM`, 0.4.0), which has no herdr fallback. A server socket alone means ready, since the Rex build only dials it and never runs the CLI. Without one, installed is `rex` on a login shell's PATH or where Rex's installer puts it (`~/.local/bin`, `/usr/local/bin`, which a login shell can miss), or Rex.app on macOS, whose CLI sits inside the app and is not on PATH. The socket is: `$XDG_RUNTIME_DIR/rex/server.sock` on Linux, kept in place by `rex server install`; `~/Library/Application Support/rex/server.sock` on macOS, where `rex server install` is not supported and the app registers its server with launchd the first time it is opened. Served on the dashboard (`rexReadiness`, a card with the command) and at `GET /api/rex/readiness` (the `rexInstall` notice's condition). `hrdle update` by hand does not cross into that line while Rex is not ready: it takes the newest release of the current line instead, or stops if there is none, and `hrdle setup` runs `rex server install` where `rex` exists but prints Rex's installer rather than running a script from the internet
- **HerdrIntegrations** (`services/herdr-integrations.ts`) - herdr's agent integrations (what reports an agent's native session id) that are outdated, or missing for an agent this machine can start, parsed from `herdr integration status` for the dashboard. Only `outdated (vN < vM)` and `not installed` lines are read; anything reworded is passed over, so a format change costs a warning rather than raising a false one. `POST /api/herdr/integrations/install` (the dashboard button, local server only) re-reads the list and installs each one
- **PaneState** (`services/pane-state.ts`) - Backend-agnostic `stripAnsi` / `detectPaneState` heuristics for peer-dialog tooling (`hrdle send --wait`, `hrdle peek`)
- **ClaudeCodeService** (`services/claude-code.ts`) - Monitors Claude Code state from `.jsonl` files; active-session matching uses only herdr's native agent session id
- **SessionHistoryService** (`services/session-history.ts`) - Reads past Claude Code session history and conversations
- **SessionMetadataService** (`services/session-metadata.ts`) - Persists session metadata (theme, STT vocabulary, last known sessions for recovery after reboot). Deliberately *not* session order or title — both live in herdr (order = workspace order, title = workspace label)
- **SessionsService** (`services/sessions.ts`) - Session CRUD operations with file-based persistence
- **PromptHistoryService** (`services/prompt-history.ts`) - Searches prompt history across sessions
- **FileService** (`services/file-service.ts`) - File operations confined to a base directory by realpath. The file routes take the home directory as that base, or a live session's directory when the path lies outside home (`baseFor` in `routes/files.ts`) - the viewer reaches configs and other projects, never `/etc`. A text file read whole carries its sha256 `hash`; a write sends it back and is refused (409 with `currentHash`) when the file changed in between, which is how an edit from the phone never silently undoes the agent's. Writes land on a symlink's target and keep the file's mode; delete takes a file or an *empty* directory only
- **FileChangeTracker** (`services/file-change-tracker.ts`) - Parses Claude Code `.jsonl` logs to track file changes
- **AnthropicUsageService** (`services/anthropic-usage.ts`) - Fetches usage limits from Anthropic API with 60s cache, 5min backoff on 429, in-flight request coalescing
- **AnthropicModels** (`services/anthropic-models.ts`) - Static metadata for Anthropic models (context size, pricing) used by cost/usage calculations
- **StatsService** (`services/stats-service.ts`) - Reads cached statistics from `~/.claude/stats-cache.json`
- **UsageHistoryService** (`services/usage-history.ts`) - Records usage snapshots to `/tmp/hrdle-usage-history.json` with 30s throttling
- **SystemMetricsService** (`services/system-metrics.ts`) - Collects CPU, memory, swap, and load metrics with history tracking (60 snapshots max)
- **SessionMetricsService** (`services/session-metrics.ts`) - Per-session token / cost metrics aggregated from `.jsonl` logs
- **CodexService** (`services/codex.ts`) - Codex CLI integration: spawns/attaches Codex sessions, watches state files
- **CodexConversationService** (`services/codex-conversation.ts`) - Reads Codex conversation transcripts and exposes them to the UI
- **CodexUsageService** (`services/codex-usage.ts`) - Tracks Codex token usage and rate-limit state
- **CodexHistoryService** (`services/codex-history.ts`) - Reads Codex rollout transcripts (`~/.codex/sessions`) and merges them into project history alongside Claude Code sessions
- **AgentProviders** (`services/agent-providers.ts`) - Common `AgentThreadService` / `AgentHistoryProvider` interfaces for thread-based agents (Codex, Grok, ...). The session list and routes iterate provider maps (`threadServices` in `services/session-list.ts`, `agentHistoryProviders` in `routes/session-history.ts`) instead of hardcoding an agent; adding an agent = one `AGENT_PROVIDERS` registry entry in `shared/types.ts` + implementations of these interfaces
- **CachedSessionStore / StoreThreadService** (`services/agent-session-store.ts`) - The other half of the same four agents: each `*SessionStore` supplies only `scan()` and gets the 5-second cached `listSessions` / `findSession`, and each `*Service` supplies only `describe()` - the usage and recap read from its own records, given every wanted session at once so OpenCode can answer in one query - while the base matches ids and fills in the listing fields. Transcripts are read through `readFileTailSync` / `readFileHeadSync` (`utils/file-slice.ts`), a bounded slice of a file that can be many megabytes and is re-read on every sessions push
- **ListedHistoryProvider** (`services/agent-history-listing.ts`) - The history listing every agent whose sessions can be listed at once shares (Grok, Kimi, OpenCode, pi): projects grouped by directory, a project's sessions, the most recent ones, and search over directory, title and first prompt. Each agent's `*-history.ts` supplies only `listSessions` and `getConversation`. Project names shorten the home directory through `homeShortPath` (`utils/home-path.ts`), which knows macOS's `/Users/` as well as `/home/`
- **AgentUsage** (`services/agent-usage.ts`) - The dashboard's consumption summary for every agent without rate-limit windows (Grok, Kimi, OpenCode, pi, Hermes): each agent reads its own store into `UsageTurn`s, and `aggregateUsage` turns those into the 24h/7d windows, per-model totals and session count of one `AgentUsageSummary` shape; `CachedUsage` is the 30s cache that never rejects. Rendered by one `AgentUsageCard`. A token kind or cost an agent does not record stays absent rather than 0
- **GrokService / GrokSessionStore** (`services/grok.ts`) - Grok Build (xAI) integration: scans `~/.grok/sessions/<URL-encoded cwd>/<uuid>/` (`summary.json` metadata, `prompt_history.jsonl` first prompts, `updates.jsonl` `turn_completed` token usage), resolves the latest thread per working directory
- **GrokHistoryService** (`services/grok-history.ts`) - Grok session history + conversation reader: parses `chat_history.jsonl` (user records with `prompt_index`, assistant `tool_calls`, `tool_result`) into Claude-shaped conversation turns
- **GrokUsageService** (`services/grok-usage.ts`) - Aggregates Grok token consumption (24h/7d windows, per-model, plan badge) from `turn_completed` records for the dashboard's Grok tab. xAI exposes no rate-limit windows locally, so totals are all it can show
- **KimiService / KimiSessionStore** (`services/kimi.ts`) - Kimi Code integration: scans `~/.kimi-code/sessions/wd_<name>_<hash>/session_<uuid>/` (`state.json` metadata, main `agents/main/wire.jsonl` first prompt + `usage.record` token usage + last text part as the recap substitute shown on workspace cards), resolves exact threads by native session id
- **KimiHistoryService** (`services/kimi-history.ts`) - Kimi session history + conversation reader: parses `wire.jsonl` (`turn.prompt`, `content.part` text, `tool.call`, `tool.result` loop events) into Claude-shaped conversation turns
- **KimiUsageService** (`services/kimi-usage.ts`) - Aggregates Kimi token consumption (24h/7d windows, per-model) from `usage.record` records across all agent wires (`agents/main` + sub-agents) for the dashboard's Kimi tab. Kimi exposes no rate-limit windows or plan data locally, so totals are all it can show. Also prices each window/model in USD when the model resolves to OpenRouter — cost is omitted (never zeroed) for unpriceable models
- **KimiConfigService** (`services/kimi-config.ts`) - Parses `~/.kimi-code/config.toml` (via `Bun.TOML`) to map a `usage.record` model alias (`k3`) to its provider-side id (`moonshotai/kimi-k3`) and to supply the OpenRouter API key. Only OpenRouter-backed aliases are priceable
- **OpenCodeService / OpenCodeSessionStore** (`services/opencode.ts`) - OpenCode (sst/opencode) integration, and the **only provider that reads a database instead of files**: sessions, messages and their parts are rows in `~/.local/share/opencode/opencode.db` (WAL) — there is no `storage/` tree. **Two schemas are live**: 1.x writes `session` / `message` / `part`; 2.x writes `session_v2` / `session_message` / `session_part`, copies every 1.x session across on its first start and leaves the old tables behind unwritten, so the presence of `session_v2` decides which set is read, never both. In 2.x a message's role is its `type` (`system`, `synthetic`, `compaction` and `idle` rows are bookkeeping), user text is on the message, and an assistant message's parts are `session_part` rows when 2.x wrote it but inline in `data.content` when it was copied from 1.x. The official installer still installs 1.x. Opened readonly per query, following the `codex.ts` precedent. Two things about that store are traps: the `project` table's `global` row is a catch-all whose `worktree` mutates as other directories are visited (so `session.directory` is the only stable cwd), and `session_input.prompt` looks like the first prompt but the table is never written at all in 1.18.13 — zero rows across sessions of both kinds, interactive TUI included — so the first user `text` part is used instead. Subagent sessions carry a `parent_id` and are excluded — they are turns of their parent, not sessions anyone opened
- **OpenCodeHistoryService** (`services/opencode-history.ts`) - OpenCode session history + conversation reader. A `tool` part holds the call **and** its result in one row (`state.input` / `state.output`; in 2.x `name` / `id` and `state.content`, with an error as `{ message }` rather than a string), which the parser splits back across an assistant/user turn boundary because that is the shape `ConversationViewer` pairs by `toolUseId`; `reasoning`, `step-start` and `step-finish` parts are dropped
- **OpenCodeUsageService** (`services/opencode-usage.ts`) - Aggregates OpenCode token consumption (24h/7d windows, per-model) from assistant message rows for the dashboard's OpenCode tab. Like Grok and Kimi it has no rate-limit windows to show, but unlike them **the cost is not our estimate**: OpenCode computes and stores a per-turn `cost`, so the figure is its own. Absent (never zeroed) when no turn in the window carried one; a genuine 0 is what free models report
- **PiService / PiSessionStore** (`services/pi.ts`) - pi (the terminal coding agent) integration: scans `~/.pi/agent/sessions/<cwd with / as ->/<timestamp>_<uuid>.jsonl`, one file per session whose first line is a `session` record (id, cwd) and whose later lines are `message` records or settings changes. Reads only the head (id, cwd, first prompt) and the tail (latest answer as the recap, the last assistant `usage` as the context) of each file, because a transcript can carry images. **Needs nothing installed in pi**: the file is what pi writes for itself. herdr's own pi integration reports the same file's *path* rather than an id, and `indexHerdrAgentPanes` turns that into the id for pi alone - the file is named after it. The context percent is measured against the window in `~/.pi/agent/models-store.json`, the catalog pi keeps for itself (`PiModelsStore`, keyed by provider *and* model id, since ids repeat across providers); a model with no window there gets no percent rather than a guessed one, and after a `compaction` record the context is unknown until the next answer, which is how pi's own footer treats it
- **PiHistoryService** (`services/pi-history.ts`) - pi session history + conversation reader. A tool's result is its own message with `role: "toolResult"` and the call's id, which is already the shape `ConversationViewer` pairs by `toolUseId`; `thinking` blocks ride on the assistant turn; `custom`, `custom_message` and settings records are not conversation. Records form a tree through `parentId` and are read in file order
- **PiUsageService** (`services/pi-usage.ts`) - Aggregates pi token consumption (24h/7d windows, per-model) from the `usage` every assistant message carries, for the dashboard's pi tab. Like OpenCode, the cost is pi's own per-turn figure, absent (never zeroed) when no turn in the window carried one
- **PiTurnWatcher** (`services/pi-turn-watcher.ts`, wired in `services/pi-turn-notify.ts`) - A finished pi turn as the hook event it would have been. pi has extensions rather than hooks, and an extension has to be installed, so a bare pi would finish in silence; but it writes every turn down, and the assistant message that ends one carries `stopReason: "stop"` (or `"error"`) where a turn still going carries `"toolUse"`. The live sessions' files are watched (`buildSessionsList` keeps the set current) and a new such record is posted to `/api/notify` in-process as a `Stop`, so the indicator, the notification text, the glasses relay and the push treat it like every other agent's. History is not news: only turns that end after the watch began are reported
- **HermesService / HermesSessionStore** (`services/hermes.ts`) - Hermes Agent (Nous Research) integration. A session begun with `/new` inside a running TUI has no `sessions.cwd`; its directory is taken from the gateway's policy row, for the `local` platform only. Everything is in SQLite: `state.db` under `$HERMES_HOME` (default `~/.hermes`), plus one per named profile at `profiles/<name>/state.db`, and a session remembers which one it came from. The schema moves fast and its own docs call the column list abridged, so rows are read with `SELECT *` and picked apart in code: a dropped column costs a field, not the listing. Subagent, cron and kanban sessions, and sessions with no `cwd` (gateway chats), are not listed. Totals and cost are per session (Hermes's reported cost, else its estimate); there is no per-request context, so no context percent
- **HermesUsageService** (`services/hermes-usage.ts`) - Hermes token consumption for the dashboard's Hermes tab, from `session_model_usage`: one row per session, model and task with its request count, totals and cost, but no per-request record, so a row counts wholly at its `last_seen`. Every task counts (title generation, approval and background review are billed calls), turns are model requests, and a subagent counts as its parent session. The cost is Hermes's own: reported, else its estimate
- **HermesPaneBinding** (`services/hermes-pane-binding.ts`) - Which Hermes session a herdr pane holds. herdr cannot say: every Hermes turn runs in one gateway process per profile, and herdr's integration reports the pane from that process's environment, which is the pane the gateway was started from. So a Hermes pane's session comes from Hermes's own record: a client sends the variables in `terminal.client_env_passthrough` with `session.create`, and the gateway freezes them per session in `state_meta` (`gateway.local_policy.v1:<id>`, `policy.client_env_json`, a JSON string inside the JSON row). An explicit `--resume <id>` in the pane's argv wins (the stored pane is the one a session was *created* in), then the open session created last on that pane (`/new` ends the old one). A stored workspace that differs is a reused pane id. The key is a Hermes internal and is probed: when it does not read, herdr's report stands. A pane left unbound carries `agentSessionMissing`, which the chat view turns into what to do. herdr's working/idle status for a Hermes pane comes from the gateway's pane too, so it reads idle mid-turn; a bound pane is marked `working` while its session's last shown row leaves the turn open (a prompt, a tool call or result), and the turn watcher pushes the list when the database moves. The chat's stop button sends `/stop` to Hermes: its CLI clears the draft on Esc, and its Ctrl+C exits when the turn has already ended
- **HermesCommands** (`services/hermes-commands.ts`) - The chat palette for a Hermes pane: what Hermes's TUI completes for `/` (`slash_completions`), minus aliases and the commands Hermes itself keeps off a composer because they draw a terminal screen (`command_catalog`'s `desktop`). Hermes has no CLI that prints this, so its own interpreter is run with the bootstrap `hermes --print-runtime-command` prints and a few lines in place of the module; anything unexpected is an empty palette. `GET .../commands` answers by the pane's agent, and Claude Code's built-ins and `.claude` commands are offered to Claude panes only
- **HermesPassthrough** (`services/hermes-passthrough.ts`) - Puts `HERDR_PANE_ID`, `HERDR_TAB_ID` and `HERDR_WORKSPACE_ID` in every profile's `terminal.client_env_passthrough`, from `hrdle setup` or the dashboard's integration button (a `pane-env` item in `herdrIntegrations`), and takes out exactly those on `hrdle uninstall` (a ledger in the data directory records what was added). Written through `hermes config set`, never by editing the YAML, **but never trusted**: on Hermes 0.23, `set` of an empty list over a non-empty one writes a file that no longer parses, and Hermes then runs on its defaults. So an empty list is written with `config unset`, and every write is read back and the file restored byte for byte when it does not say what was asked
- **HermesHistoryService** (`services/hermes-history.ts`) - Hermes conversations: rows are OpenAI chat messages (`assistant.tool_calls` JSON, `tool` rows with `tool_call_id`). Compaction archives rows and re-inserts live copies with the same `message_uid`, so rows are read in id order and a uid is shown once; the summary compaction injects (`_compressed_summary`) is dropped. `display_kind` is honoured: `hidden` rows are not shown, a message sent mid-turn (`steer`) loses the wrapper Hermes delivers it in, and any other user row the gateway wrote (a background process finishing, a delegation returning) is a one-line notice from its `display_text`. A turn begun by such a row is not notified
- **HermesTurnWatcher** (`services/hermes-turn-watcher.ts`, wired in `services/hermes-turn-notify.ts`) - A finished Hermes turn as a `Stop`, like `PiTurnWatcher`. Hermes has shell hooks, but each needs config and a first-use approval in its TUI; the assistant row with `finish_reason = 'stop'` needs nothing. The database directory is watched (WAL files come and go), live sessions only, rows after the watch began only. There is no transcript file, so the notification line is built here (`describeTurn` in `routes/notify.ts`) and passed as `turn_summary`
- **SttUsageService** (`services/stt-usage.ts`) - speech-to-text consumption by the glasses, **recorded rather than aggregated**: Groq has no usage endpoint and reports remaining quota only in `x-ratelimit-*` headers on a transcription response, so a request not written down as it happened is unrecoverable. `routes/glasses.ts` records on the way past (before the status is acted on - a 429 still spends quota - and without awaiting it), into `<dataDir>/stt-usage.json`. Tracks requests (capped per day) and audio seconds (capped per hour, and what the API is priced on) separately, because the two ceilings empty on different clocks. Cost is an estimate at the list price per hour of audio, never a billed figure. Named for the job rather than for Groq now that speech can be sent anywhere, but **only the billed target actually reaches the tally**: the record calls sit under `target.billed`, so a wearer using a custom endpoint exclusively sees an empty card
- **PaneQuestion** (`services/pane-question.ts`) - The question a pane waits on as data another program can relay and answer, behind `GET/POST /api/sessions/:id/panes/:paneId/question|answer`. **Only screens with a reader of their own**: Claude's picker read by its frame - the `☐` chips, or from Claude Code 2.1.339 the `Ask ·` header, down to the footer (Claude Code does not write an open `AskUserQuestion` to its transcript until it is answered, so the screen is the only source), Kimi's question read from its wire, and Hermes's clarify panel read off its CLI screen (`pane-readers/hermes.ts`) - its open question reaches no transcript either, and the reader reads the panel's shape rather than its catalog wording, which is translated. Claude's permission prompt is read by its frame too (`pane-readers/claude-permission.ts`: the solid rule above, `Do you want ...?` right above row 1, `esc to cancel` ending the last line, whichever case and position the version draws it in; wrapped rows rejoined by the pane's width) and served as `kind: 'permission'` with the tool's `title` and `detail`. Its id covers the detail, because two Bash prompts ask the same question with the same rows. Its `No` row takes optional `text`, sent by walking to it and pressing Tab (`Tab to amend`). Other agents' prompts answer `unsupported`/`none` rather than a shape-matched guess, because a guess handed to a program is relayed to a person as fact. The keys (digits, the walk to a multi-select's text field, the Submit walk re-measured after the field) are planned here, one keystroke per write. The glasses still carry their own copy of that knowledge
- **GlassesWidget** (`services/glasses-widget.ts`) - The G2 dashboard widget's lines, served at `GET /api/glasses/widget` (`?lang=ja|en`, else the server's locale). The widget is declarative: the Even app fetches the JSON every 60s or more and drops each string into a text container, with no expressions and no measuring, so grouping (`shared/board-groups.ts`, the board's own), truncation and the 512-byte cap are decided here. The card leads with what is waiting on the wearer, the expanded view with every group; then one empty line, then the main's reply in the lines left. The card ends with Claude's usage windows (the expanded view's `usage`) on its last row when they could be read, taken out of the reply's lines rather than the layout's, so it needs no ehpk. The card's rows are measured with the panel's own advances (`splitLines` from `glasses/src/metrics.ts`, the breaker the widget emulator uses), because a unit estimate has to err short and the row it wastes shows as a gap above the usage line. **The app does not fetch this URL directly**: the packer takes `data.endpoint` as one absolute URL for every install, so it is the relay (`IDENTITY.relayUrl`, [hrdle/hrdle-relay](https://github.com/hrdle/hrdle-relay)), which answers `302` to the server named in `u` - the address the setup screen stored in the app's host store, read by the Even app as widget config (`glasses/widget/`, emitted by `glasses/vite.config.ts`). The phone follows the redirect from inside the tailnet; the relay stores nothing. The language goes the same way, written to the host store by `startGlassesMode`. The app sends no `Authorization`, so a password-protected server answers it 401
- **EvenAgent** (`services/even-agent.ts`, `routes/even-agent.ts`) - Even AI's custom agent, answered by the main: `POST /api/even-agent[/v1]/chat/completions` (and the base URL itself), OpenAI chat shape, JSON or SSE as asked. The Even app calls from the phone, so a tailnet address works; before saving it GETs the URL as typed and treats anything but a 2xx as "could not connect", so `GET /api/even-agent[/v1][/models]` answers a model list (401 for a wrong token). Every prompt it sends the main starts with `EVEN_AI_MARKER` (`[Even AI]`, `shared/types.ts`), which tells the main's Claude the words were spoken on the glasses, and `ConversationViewer` draws that turn and the main's last words after it (what went back, drawn as Markdown like any reply; only the copy returned to Even is stripped to plain text, by `replyPlainText`, which keeps its line breaks and a numbered list's numbers, and is not shortened: the lens was measured showing 5,700 characters / 14KB whole) as one card in the G2's look (`EvenAiCard`; green on black in the dark theme, a pale card with green accents in the light one, from `--color-g2-*`), hiding the reply's text rows while keeping its tool calls. The card is chosen by the marker alone (`utils/even-ai.ts`). The latest user message goes to the main's Claude pane through `promptPane`, and the answer is the main's first reply written after it, once the pane stops working - or a "still working" line at 280s, under the ~300s the Even app waits. Bun's `idleTimeout` (120s, and at most 255) would close the request first, so a space (JSON) or an SSE comment goes out every 20s while it waits. The app can send one utterance twice milliseconds apart; the second shares the first's wait. Its own bearer token in `<dataDir>/even-agent.json` (0600, made on first use, deleting the file revokes it), not the server password, so the route is outside the password middleware. The settings screen (`EvenAgentSection`) shows the URL and the token to copy and can make a new token, through `GET /api/even-agent/config` and `POST /api/even-agent/token/rotate`, which are behind the password; with the main off it shows neither, since nothing would answer. **The token is a prompt to Claude Code as the owner**, so the endpoint is for the tailnet only: never expose this port through Tailscale Funnel or a tunnel to reach it from Even's cloud - that publishes the whole API, `/config` included, on a server with no password. One ask is in flight at a time (a second is told the main is busy), a request whose client has gone stops polling, a reply is taken only if it is stamped after the prompt, the body is capped at 64KB and the utterance at 2000 characters, and the token file is reissued only when it is missing, never on a failed read. The protocol is read off the app rather than documented, so each request's shape (model, stream, roles, keys - never the words) is logged
- **SttRequestResolver** (`services/stt-request.ts`) - The one place that decides what a transcription carries: `resolveSttRequest({ sessionId, lang })` returns the model, the language, the vocabulary prompt, each value's source and how the prompt was composed. `routes/glasses.ts` calls it once for `/stt` and serves it verbatim from `/stt-preview`, so the settings screen, the simulator and the terminal all read the object the transcription itself uses. Composition stays in `stt-prompt.ts`; the key stays out of the return value, because it is write-only
- **OpenRouterPricingService / OpenRouterAccountService** (`services/openrouter.ts`) - Pay-as-you-go cost reporting: list prices from the public `/api/v1/models` (no auth, 24h cache) drive *estimated* per-window costs, while `/api/v1/key` + `/api/v1/credits` (keyed, 60s cache, 5min failure backoff) report OpenRouter's *billed* daily/weekly/monthly spend and credit balance. Estimates use rolling windows, OpenRouter's are calendar windows, so the two never match exactly
- **ConversationImages** (`services/conversation-images.ts`) - Images a tool returned, taken out of a conversation before it goes over `/ws/mux` and written to the images directory under a content-hash name; the message carries `filename` instead of base64. A transcript keeps every screenshot an agent read, and the chat sends the whole conversation in one message on each subscribe and reconnect, so a long session was tens of megabytes that a phone on mobile data never finished receiving (an empty chat). A peer's images are read through `GET /api/images/peer/:peerId/:filename`. The REST history keeps the bytes
- **ConversationWatcher** (`services/conversation-watcher.ts`) - Watches Claude Code / Codex `.jsonl` files and emits conversation updates to subscribed WebSocket clients
- **HookStatusService** (`services/hook-status.ts`) - Reports whether the hooks Hrdle still needs are installed (`Stop` for notification text, `PostToolUse`/`AskUserQuestion` for the question's tool name). Indicator transitions come from herdr, not hooks
- **HerdrAgentStatusWatcher** (`services/herdr-agent-status.ts`) - Subscribes to herdr's per-pane `pane.agent_status_changed` (plus pane lifecycle events, which re-subscribe the pane set) and triggers an immediate sessions push. Decides *when* to rebuild the list, never what's in it — a dropped event costs latency, not correctness
- **PaneStatusClock** (`services/pane-status-since.ts`) - When each pane entered the status it is in, for the board's age column. herdr reports a status and a sequence number, never a time, so this is the server noting when it saw a change - from herdr's own status events (`startPaneStatusClock`, always on, because the session list is only built while a client is connected and would date an overnight finish from the next page load) and from each list build. **A pane's first sighting has no time**: it was already in that state when the server started. A finished pane borrows its transcript's last write; one still working shows nothing until it next changes
- **ClaudeBackgroundReader** (`services/claude-footer.ts`) - Background work as Claude Code's own footer counts it (`auto mode on · 1 shell`), read from the pane's screen because that line is the only place the count is published. Only what sits under the input box's bottom rule is footer - the same words above it are conversation. Read off the list's critical path: 22 panes took 110ms, so a build takes the last answer and starts the next read without waiting
- **ClaudeMode** (`services/claude-mode.ts`) - Claude Code's permission mode from the same footer (`manual mode on`, `accept edits on`, `plan mode on`, `auto mode on`, `bypass permissions on`), and `cycleToMode`, which presses Shift+Tab until the footer agrees rather than counting presses - the cycle's length depends on how the session was started
- **SlashCommands** (`services/slash-commands.ts`) - The person's own commands (`.claude/commands/**.md`, `a/b.md` is `/a:b`) and skills (`.claude/skills/*/SKILL.md`, minus `user-invocable: false`) for the chat's palette; a project's definition shadows the user's. Plugins come from Claude Code's own `plugins/installed_plugins.json`, enabled by `enabledPlugins` in the user's then the project's settings, and are named `/plugin:name` as Claude Code names them; a `project`/`local` install counts only in its own project directory
- **MainSettings / MainWorkspace** (`services/main-settings.ts`, `services/main-workspace.ts`, `services/main-folder.ts`) - The main: one folder (default `~/main`) whose workspace is kept first in herdr's order and shown as "Main". A server setting in `<dataDir>/main.json`, **on by default** where Claude Code is installed (no file yet means on) and switched off from the settings screen; `HRDLE_MAIN=0` hides it altogether. A one-time tutorial step on the main's card (`mainCard` in `Onboarding.tsx`, its own storage key) says where to turn it off, because the main arrives with an update for people who finished the rest of the tour long ago. **The main is the folder, not a workspace id**: the workspace is found by its cwd (the stored id is only a hint, since herdr reuses ids), created when missing, and started with `claude --continue` when the folder has a conversation. Switching on and server start also start Claude Code in a found workspace with no agent; the list build only repairs presence and order, in the background. Off leaves the workspace and the folder as they are. `CLAUDE.md` in the folder is written once and is the person's; `.claude/rules/*` and `.claude/skills/new-space` are hrdle's and rewritten when they differ. The template's sample spaces go into `spaces/<name>/` once each (recorded in `.<binary>/samples.json`): a deleted sample stays deleted and an existing space of that name is left alone. A start with no conversation to continue is the main's first, and it is sent the template's `greeting` once Claude Code accepts input (waiting out the folder trust question); the chat leaves that prompt out, so the person opens onto the reply. **Their text is not in this repository**: it lives in [hrdle/space-template](https://github.com/hrdle/space-template) (`IDENTITY.templateRepo`), and `services/main-template/template.ts` takes the newest tag whose `runtime` equals `TEMPLATE_RUNTIME`, at start and daily, cached in the data directory, falling back to the copy bundled under `services/main-template/bundle/`. So changing how the main behaves is a tag there; refresh the bundle with `bun scripts/vendor-space-template.ts <checkout>`, and set `<BINARY>_SPACE_TEMPLATE_DIR` to a checkout to work on it against a dev server. Raise the runtime on both sides only when the contract with a space's code changes. The folder must lie strictly inside home, because `.claude/rules` in home itself would apply to every session. The main links the workspaces it mentions as `/?workspace=<id>` (`utils/workspace-link.ts`): a tap in the chat opens that workspace in place, and the same URL opened from outside opens the app at it. Its card in the list leads with its latest reply (`services/main-reply.ts`, a fenced block dropped whole) and counts the other workspaces waiting on the person or working, in the color the long-press menu sets as a surface rather than a stripe
- **SpaceHost** (`services/spaces/`) - Spaces: small web apps the main writes into `spaces/<name>/` of its folder (`app.ts` default-exporting a Hono app, `schema.sql`, `index.html`, `space.json`). Each runs in **its own process**, started on its first request, reached over a Unix socket and restarted when one of its `.ts`/`.js`/`.sql`/`.json` files changes, so agent-written code never runs inside hrdle. The process is the runner in `space-runner-source.ts`, written to the data directory and run with hrdle's own executable (`BUN_BE_BUN=1` makes the compiled binary act as bun); it hands the app a D1-shaped `env.DB` over `data.db`, so a space is written against Cloudflare's API. It gets a minimal environment (no keys), and exits when its stdin closes, because systemd's `KillMode=process` would otherwise leave it running after hrdle stops. Packages come from Bun's auto-install, which a `node_modules` folder turns off. The template and the `new-space` skill come from the template repository, written into the main's folder by `main-folder.ts`
- **AuthService** (`services/auth.ts`) - Password-based authentication with session tokens
- **PeerRegistry** (`services/peer-registry.ts`) - Persists peer server metadata to `peers.json` (with mutation locking), records per-peer success/failure state
- **PeerAuth** (`services/peer-auth.ts`) - Proxy login to peer servers (`POST /api/auth/login`), stores JWT tokens for subsequent API/WS calls, marks peers `unauthorized` on 401
- **PeerDiscovery** (`services/peer-discovery.ts`) - Scans the Tailscale tailnet (`tailscale status --json`) and probes each peer's `/health` in parallel to find running Hrdle instances. The probe port comes from `IDENTITY.defaultPort`. A literal there stops matching the moment the identity changes, and the failure is silent: a tailnet full of installs discovers nothing
- **Discovery** (`services/discovery.ts`) - One plaintext endpoint, `GET /whoami`, on `port + 1`, answering with the server's Tailscale FQDN, product name and version and nothing else. It exists so a phone can be told `91.210.90` instead of `https://beelink-arch.tail4459c9.ts.net:5924` — **plaintext is the requirement, not a shortcut**: the certificate is issued for the FQDN, so reaching the machine by IP or short hostname fails TLS, and `fetch` has no way past a certificate error the way a browser's warning page does. One unverified request buys the name; everything after it is ordinary verified HTTPS, and a tailnet caller's packets are inside WireGuard regardless. Only callers on a private or CGNAT address get an answer. `100.` is the only part of a Tailscale address that can be dropped — the second octet onwards is allocated per node, not per tailnet
- **PeerUrl** (`services/peer-url.ts`) - SSRF guard for peer URLs: only allows Tailscale hosts (`*.ts.net`, CGNAT `100.64.0.0/10`, ULA `fd7a:115c:a1e0::/48`)

### Key API Routes

`/api/sessions` is three routers: `routes/sessions.ts` (workspace CRUD and prompts, and where the other two are mounted), `routes/session-history.ts` (`/history/*`, `/prompts/search`) and `routes/panes.ts` (`/:id/panes/*`, `/:id/tabs/*`). The history router is mounted before the `/:id` routes, which would otherwise take `history` as a session id. The list itself is built in `services/session-list.ts` (`buildSessionsList`, the indicator mapping, and the one `herdrService` everything shares), shared by `GET /` and the WebSocket push.

**Sessions** (`/api/sessions`):
- `GET /` - List all sessions with Claude Code state and pane info
- `POST /` - Create a workspace (`{ name?, workingDir?, agent?, initialPrompt?, wait? }`). With `workingDir`, the workspace opens there and the agent is started through herdr's `agent.start`; whether it accepts input is herdr's `interactive_ready`, never an `idle` status read by us (herdr's own settle delay exists because the first idle comes before the TUI is drawn). `wait: true` answers only once it is ready and `initialPrompt` (sent with `agent.prompt`) has gone in, reporting `agentReady` / `agentError` in the 201 - the workspace exists either way. The name is a label: free text, not unique, never the id
- `GET /:id` - Get session details
- `DELETE /:id` - Close session
- `POST /:id/resume` - Resume Claude Code session with `claude -r`
- `POST /:id/panes/focus` - Focus a pane (`{ paneId }`)
- `POST /:id/panes/close` - Close a pane (`{ paneId }`, rejects last pane)
- `POST /:id/panes/split` - Split a pane (`{ paneId, direction: 'h'|'v' }`)
- `POST /:id/panes/input` - Send input to a pane over REST (used by `hrdle send` / peers)
- `GET /:id/panes/:paneId/viewport` - Capture a pane viewport over REST (used by `hrdle peek` / `--wait`)
- `GET /:id/panes/:paneId/question` - The question the pane is waiting on, whole and structured: `{ status: 'question', question: { questionId, agent, source, kind?, title?, detail?, question, multiSelect, options: [{ index, label, description?, checked?, freeText?, textOptional? }] } }` (`kind: 'permission'` for a Claude permission prompt), or `none` / `not-blocked` / `unsupported` / `ambiguous`
- `POST /:id/panes/:paneId/answer` - Answer it: `{ questionId, choices: number[], text? }`. Re-read before sending; a `questionId` that no longer matches is a 409 carrying the current read. Responds with `next`, what the pane asks after (the call's next tab, the review screen, or nothing)
- `POST /:id/panes/:paneId/prompt` - Submit a prompt (`{ text, images }`) to one pane's agent through herdr's `agent.prompt`; images are bracketed-pasted first
- `POST /:id/panes/:paneId/keys` - Press control keys in one pane (`{ keys: ['esc'] }`, a closed set: `esc`, the arrows, `enter`, and `x` alone, refused with 409 unless the background tasks panel offers `x to stop`) - the chat view's stop button and panel keys
- `GET /:id/panes/:paneId/panel` - A panel Claude Code draws over its input box (`/usage`, `/model`, `/config`), or in its place (`/tasks`), as text (`{ panel: { lines } | null }`); these write nothing to the transcript
- `GET /:id/panes/:paneId/mode` / `POST` (`{ mode }`) - Claude Code's permission mode, read off its footer; POST presses Shift+Tab and re-reads after each press until the footer shows the target
- `GET /:id/panes/:paneId/suggestion` - The next prompt Claude Code suggests in its empty input box (`{ suggestion }`), told from typed text by its faint attribute, so the screen is read with ANSI
- `GET /:id/panes/:paneId/progress` - The line Claude Code draws above its input box while a turn runs (`{ progress: { glyph, label, detail? } | null }`, e.g. `Waddling…` / `5s · ↓ 390 tokens`). The finished form (`Sautéed for 32s · done`) has no ellipsis and reads as null
- `GET /:id/panes/:paneId/commands` - The person's own slash commands and skills (`~/.claude`, the project's `.claude` from the pane's directory, and enabled plugins)
- `POST /:id/tabs/select` - Switch the workspace's active tab (`{ tabId }`)
- `POST /:id/tabs/create` - Create and switch to a new tab
- `POST /:id/tabs/close` - Close a tab and all its panes (`{ tabId }`)
- `POST /:id/prompt` - Send a prompt to the session's agent
- `PUT /:id/theme` - Set session color theme
- `PUT /:id/title` - Rename the session's herdr workspace. Labels need not be unique; the id is the workspace id and does not change
- `PUT /:id/stt-prompt` - Set the words this session's speech is made of (leads its STT vocabulary bias)
- `POST /:id/move` - Move a session to `{ index }` in the display order (writes straight through to herdr's workspace order — hrdle stores no order of its own)
- `GET /prompts/search` - Search prompt history

**Session History** (`/api/sessions/history`):
- `GET /` - Get past Claude Code session history
- `GET /projects` - List projects with sessions
- `GET /projects/:dirName` - Get sessions for a project
- `GET /search` - Search sessions across all projects
- `GET /search/stream` - Stream search results (SSE)
- `GET /:sessionId/conversation` - Get conversation for a session
- `POST /resume` - Resume session from history
- `POST /metadata` - Update session metadata

**Files** (`/api/files`):
- `GET /list` - Directory listing
- `GET /read` - File content (with size limits, images/media return metadata only)
- `GET /raw` - Stream file inline for `<img>`/`<video>`/`<audio>` (Range request / 206 supported)
- `GET /download` - Download file as attachment (streamed via `Bun.file()`)
- `POST /upload` - Upload file(s) via multipart/form-data (streamed via `Bun.write()`)
- `POST /write` - Save a text file (`{ path, content, expectedHash }`; `expectedHash: null` creates a file that must not exist). 409 `{ currentHash }` when it changed since it was read
- `POST /rename` - Rename or move (`{ from, to }`; 409 if `to` exists)
- `POST /delete` - Delete a file or an empty directory (`{ path }`; 409 when not empty)
- `GET /browse` - Browse directory tree
- `GET /changes/:sessionWorkingDir` - Claude Code changes from `.jsonl`
- `GET /git-changes/:workingDir` - Git-tracked changed files (`git status --porcelain`)
- `GET /git-diff/:workingDir?path=...` - Unified diff for a specific file (`git diff`)
- `GET /images/:filename` - Serve conversation images
- `GET /language` - Detect file language
- `POST /mkdir` - Create directory

**Peers** (`/api/peers`) — multi-server federation over Tailscale:
- `GET /` - List registered peers
- `GET /discover` - Discover Hrdle instances on the Tailscale tailnet
- `POST /` - Register a peer / `DELETE /:id` - Remove a peer
- `POST /:id/verify` - Re-verify connectivity and auth for a peer
- `PUT /order` - Set peer display order
- `GET /sessions` - Aggregate active sessions across all peers
- `GET /history/projects` - Aggregate project history across peers
- `GET /history/:peerId/projects/:dirName` - Sessions for a peer's project
- `GET /history/:peerId/:sessionId/conversation` - Conversation from a peer session
- `POST /history/:peerId/resume` - Resume a session on a peer
- `GET /:peerId/files/browse`, `POST /:peerId/files/mkdir`, `POST /:peerId/upload/image`, `GET /:peerId/dashboard` - Proxied peer operations
- `GET /:peerId/main`, `/:peerId/main/spaces[/*]` - A peer's main and its spaces, forwarded with the peer's token. The chat, the spaces list and the space cards of a peer's main read these, so a space opened from there is framed from the peer's own spaces port

**Terminal WebSocket** (`/ws/mux`):
- `routes/terminal-mux.ts` is the open/message/close handlers and the per-session control dispatch; everything they share lives in `routes/mux/`: the open connections and `MuxData` (`connections.ts`), the glasses focus election (`client-focus.ts`), the sessions push (`sessions-push.ts`), unsolicited viewports (`viewport-push.ts`), conversation subscriptions (`conversation.ts`) and the glasses screen mirror (`glasses-screen.ts`)
- Multiplexed WebSocket — single connection serves all sessions
- Client subscribes/unsubscribes per session via JSON messages
- Client messages (`MuxClientMessage`): `subscribe`, `unsubscribe`, `subscribe-conversation`, `unsubscribe-conversation`, then per-session (`ControlClientMessage`): `input`, `resize`, `split`, `close-pane`, `resize-pane`, `select-pane`, `adjust-pane`, `equalize-panes`, `zoom-pane`, `request-viewport`, `select-tab`, `create-tab`, `close-tab`, `ping`, `client-info`
- Server messages (`MuxServerMessage`): `subscribed`, `unsubscribed`, `sessions-updated`, `conversation-subscribed`, `conversation-unsubscribed`, `initial-conversation`, `conversation-update`, then per-session (`ControlServerMessage`): `layout`, `viewport`, `ready`, `pong`, `error`, `hook-event`
- Server periodically pushes `sessions-updated` (5s interval) with full session list

**Other**:
- `GET /api/agents/availability` - Which agents this machine can start: each one's command looked up as a file on the PATH of an interactive login shell, the shell herdr opens a pane with (the service's own PATH is shorter, and `command -v` would count an alias). `GET /api/peers/:peerId/agents/availability` asks a peer; one that cannot say answers `{ agents: {} }`, read as unknown, never as missing
- `GET /api/main` / `PUT /api/main` (`{ enabled, folder? }`) - The main setting (`{ available: false }` on a server that does not offer it). Turning it on prepares the folder and the workspace before answering, with `workspaceId` and `enabledAt`; a device opens the main on its first load after `enabledAt` changes
- `GET /api/main/spaces` - The main's spaces as the person arranged them (`{ spaces, hidden }`, each `{ name, title, description?, updatedAt }`). The order and what was taken off the list live in the main's folder (`.<binary>/spaces.json`, `space-menu.ts`), with the spaces rather than in the data directory; a space never placed goes on top. `PUT /spaces/order` (`{ names }`) and `PUT /spaces/:name/hidden` (`{ hidden }`) change it. Taking a space off the list keeps it served and reachable from "past spaces"; only deleting its folder removes it. A space's `screenshot.png`, which the main saves after changing how it looks, is its picture: beside it in the list and as a card under each link to it in the chat (`SpacePreviewCard`), served by `GET /spaces/:name/screenshot`
- `/spaces/<name>/*` - A space's pages and API, forwarded to its process with the prefix removed. **Served from a port of its own, two above the app's** (`:5926` beside `:5924`; `+1` is discovery's), so a space is another origin: it cannot read the app's storage or token, and its own `fetch` is same-origin, which is what lets a login cookie ride on it. Framed at the app's origin under an opaque sandbox, measured in Chrome, a page load carried the cookie and the space's `fetch` never did, whatever its SameSite, so a password could not be put in front of the API. On a server with a password the app asks `GET /api/main/spaces/:name/open` for a one-minute, single-use ticket URL, and the spaces port trades the ticket for an HttpOnly cookie (`services/spaces/space-auth.ts`); a request without one is refused, except from this machine's own addresses, which is how the main's `curl` after a change still works. `/spaces/...` on the app's port, where every link the main writes points, answers this machine and redirects everyone else to the spaces port. **A space belongs to the server whose main wrote it.** The main writes links root-relative (`/spaces/<name>/`, `/?workspace=<id>`), so in a peer's chat they mean the peer: `ConversationViewer` moves them onto the peer's origin and the click opens the peer's space or workspace, and the spaces list beside a peer's main is that peer's (`spacesApiPath` in `utils/spaces.ts`). The list (`SpacesMenu`) is reached from the main's chat alone: on a phone its header's corner slides it in from the left, on a wider screen it sits open beside the chat until put away (remembered per browser). A space opened from it, or from a `/spaces/` link in the chat, takes the whole screen (`SpacesOverlay`) in an iframe sandboxed with `allow-same-origin` (its origin is the spaces port's, not the app's), its `color-scheme` set to the app's theme, and back returns to where it was opened from
- `GET /api/dashboard` - Dashboard data (usage limits, statistics, cost estimates, system metrics, usage history, herdr version skew)
- `POST /api/herdr/apply-update` - Apply a pending herdr update (`herdr update` + supervised restart). User-initiated only; restarts every pane PTY. Answers 202 and keeps working — the caller polls `/apply-status`
- `GET /api/herdr/apply-status` - Whether an apply is still running, and why it failed once it is not
- `POST /api/upload/image` - Upload image file
- `POST /api/glasses/stt` - Transcribe glasses audio through Groq
- `GET /api/glasses/stt-preview?session=&lang=` - What a transcription from that session would carry (model, language, prompt, each value's source, how the prompt was composed). The same object `/stt` resolves; never the API key
- `GET /api/glasses/settings` / `PUT /api/glasses/settings` - The voice-input settings the glasses app's own screens edit (key write-only)
- `POST /api/notify` - Receive hook events from Claude Code / Codex
- `GET /api/notify/hook-status` - Per-session hook indicator state (lists sessions with missing hook setup)
- `POST /api/auth/login` - Login
- `GET /api/auth/required` - Whether password auth is enabled
- `POST /api/auth/logout` - Logout
- `GET /api/auth/me` - Get current user
- `POST /api/logs` - Frontend log submission / `GET /api/logs` - Read logs / `DELETE /api/logs` - Clear logs

### Frontend Components

**Layout**:
- **DesktopLayout.tsx** - The layout, for both screens. `variant` (`tablet` / `mobile`) is what differs; herdr control mode, the pane tree and the keyboard shortcuts are shared. **There is no desktop layout**: a PC gets the tablet one, floating keyboard included (`checkDeviceType` in `App.tsx`). On a PC the terminal is already on screen in herdr, and what Hrdle is for is not opening one. The phone's differences are the ones a phone actually has: no header (its bar is at the bottom, drawn by `TerminalComponent` so the soft keyboard cannot push it off), one pane at a time chosen from a tab bar, a full-screen dashboard rather than a side panel, and no remembered pane tree - its tree is whichever session the app says is active. **One pane at a time is a server zoom, not a narrowed render**: the resize this client sends is the whole window's, so a split would divide it again and the PTY would be half the screen
- **PaneContainer.tsx** - Tree-based pane renderer with `ControlModeContext` for pane operations (split, close, zoom, resize)
- **SessionModal.tsx** - Session picker modal (Ctrl+B) with pane count badges and expandable pane list

**Terminal**:
- **Terminal.tsx** - xterm.js terminal with WebGL rendering, **`scrollback: 0`** (server-side scrollback). `ControlModeConfig` for pane size sync (`proposeDimensions()` instead of `fit()`, `setExactSize()` from the layout) and viewport delivery (`registerOnViewport`, `scrollBy`, `scrollToLive`). Each new viewport is converted to a VT escape sequence (`viewport-render.ts`) and `term.write()`-ed to refresh the screen. Supports font size adjustment, desktop text selection with auto-copy, touch selection mode for mobile/tablet
- **SelectionOverlay.tsx** - Touch-selection overlay rendered above the terminal: draggable start/end handles, copy/cancel controls, computed from xterm `_core` cell metrics
- **PaneViewportStore** (`utils/pane-viewport-store.ts`) - What each pane last showed, its scroll offset and the frames it has been sent, between `useMultiplexedTerminal` and the Terminals. A reply for an offset already scrolled past is held but not painted; a scroll paints a held frame or a stitched one (`viewport-pseudo.ts`) until the server answers. Plain state, so the scroll rules are tested without a DOM; `DesktopLayout` owns one and does the requesting
- **viewport-render.ts** (`utils/viewport-render.ts`) - Converts a `PaneViewport` into a VT sequence (`\x1b[?25l` + per-row `\x1b[r;1H\x1b[2K<line>` + cursor restore) that xterm.js can apply with a single `term.write()`
- **terminal-links.ts** (`utils/terminal-links.ts`) - URLs visible in a viewport, rejoined across the rows they were wrapped over, shown as a copy/open chip in the corner of the pane. **A pane's own copy key cannot reach the browser's clipboard**, which is why this exists: `c to copy` on Claude Code's login screen writes `ESC ] 52 ; c ; <base64> ST` and nothing else once the host has no `DISPLAY` — and herdr's renderer consumes that sequence, so it appears neither in the control stream's frames nor anywhere in `herdr api schema --json` (measured on herdr 0.7.5; asked for upstream in herdrdev/herdr#1459). The `registerOscHandler(52, ...)` in `Terminal.tsx` is therefore dormant, deliberately kept for the day that lands. Rejoining is a heuristic and has to be: `recent_unwrapped` returns the same pieces as `visible`, because Claude Code's TUI hard-wraps its own output and leaves no wrap flag to consult. So the only join made is at the boundary itself — a URL ending the last column of a row that is *full*, continued by the leading URL-character run below. Both halves matter, and so does stripping the `\r` every row arrives with: with it left on, a full 160-column row measures 161, stops looking full, and every wrapped URL silently truncates

**Session Management**:
- **WorkspaceList.tsx** - Full session list with tabs (Active/History/Dashboard), pane list with focus/close/split actions, drag-to-reorder, the create-session modal (name, directory, agent, machine), pinch-to-zoom support. Its parts are in `components/workspace-list/`: `SessionItem.tsx` (one workspace card and its sortable wrapper), `PaneRows.tsx` (the tab and pane rows inside it), `CreateSessionModal.tsx` and `SessionMenuDialog.tsx`
- **WorkspaceBoard.tsx** - The same sessions regrouped by what each agent needs from a person - `needs you`, `done · unseen`, `working`, `idle` - one line per workspace, switched to from the list's header and remembered per browser (`workspace-board`). **"Unseen" is herdr's, not ours**: herdr reports `done` for a pane that went quiet while unfocused and `idle` once it has been focused, `indicatorState` folds both into `completed`, and `unseen` on the pane and the session carries the difference through. So a row opens the pane that put the workspace in its group and *focuses* it, which is what marks it seen - for every device at once, and in herdr's own TUI. Grouping lives in `shared/board-groups.ts`, which the glasses widget reads too. It finds a session; renaming, reordering and pane operations stay on the list
- **ConversationViewer.tsx** - The transcript, read-only, laid out after the Claude app: the user's turns as bubbles on the right, the agent's as a full-width column, on a warm neutral surface of its own (`--color-conv-*` in `index.css`), tinted with the session's color at half the terminal's strength (`useChatTint`; one color per session feeds the terminal, the chat, the list's stripe and the picker through `utils/session-colors.ts`). A tool call and its result render as **one** collapsed card - the transcript stores them a message apart (call on the assistant turn, result on the user turn after it), so `buildRows` pairs them by `toolUseId` and drops the result-only message, which otherwise appears as a "System" speaker saying the output of something two screens up. Consecutive turns from one speaker are labelled once. Code is syntax-highlighted through highlight.js (already in the bundle for the file viewer), but **not** with one of its themes - the `hljs-*` classes are re-coloured against the conversation palette under `.cv-code` in `index.css`, because every shipped theme is a different room's lighting and all the dark ones are cold. A fence names its own language; a tool result never does, so it borrows the language of the file the call named - and only when the output has line breaks, since a one-line result is a status message rather than a listing. A `clarify` call is the exception to the raw input and output: it shows as its question and numbered choices, and its result as the answer that came back, because a `questions` array printed as JSON is the one thing a reader cannot use (`utils/clarify.ts`)

**History** (`components/history/`). Shares the conversation's palette (`--color-conv-*`): browsing past sessions and reading one are the same act, and a cold list opening onto a warm transcript announced a seam that isn't there.
- **SessionHistoryV2.tsx** - Flat searchable history list with facet filtering
- **HistoryRowV2.tsx** - One row: the recap leads (or the prompt, dimmer, when there is no recap), then one muted line of `project · agent · branch · when`. Message count and duration are deliberately not on it - a list is for finding which conversation this was, and both were noise at that job
- **HistoryFacetSidebar.tsx** / **HistoryFacetDrawer.tsx** - Facet filters (desktop sidebar / mobile drawer)
- **HistoryActiveChips.tsx** - Active filter chips
- **VirtualizedHistoryList.tsx** - Virtualized scrolling for large histories

**Peers**:
- **PeerManager.tsx** - Peer server management UI (register, verify, discover, reorder, remove)
- **dashboard/PeerServerCard.tsx** - Per-peer server info card with system metrics

**Chat** (`components/chat/`):
- **ChatView.tsx** - Conversation-style view of the current session, replacing the terminal area when "Chat" mode is selected. It replaces the terminal rather than sitting beside it, so its composer is the one place on screen to type into that pane. A prompt sent from it shows, dimmed, as the last turn until the transcript has it: a slash command is written only once it has run, and a prompt sent mid-turn only once it is dequeued
- **ChatComposer.tsx** - The chat's input, after the Claude app: text at full width, growing with the text as wrapped (not the count of newlines) up to 40% of the visible height, with an expand control past three lines; under it `+` (images, sent history), the mode chip and send. While the pane works an empty composer's send becomes stop (Esc) and Claude Code's progress line (`.../progress`) sits above it; while it waits, `QuestionCard` shows the question or permission prompt from `.../question` and answers through `.../answer` (a permission's `No` with the composer's words declines with an instruction); `/` opens `SlashPalette`; after a turn, Claude Code's own suggested next prompt (`.../suggestion`) is offered as a chip above it, put in the composer by a tap or Tab. After a slash command it looks for such a panel and shows it in `PanelCard` with arrow, Enter and close (Esc) buttons, re-read while it is open. Background work Claude Code counts in its footer (`2 shells`) shows as a chip above it; a tap sends `/tasks`, and the task list's panel gains a stop button (`x`) while the selected row offers one
- **HtmlCard.tsx** - A fenced block whose language is `card` drawn as HTML in a sandboxed frame (opaque origin, `utils/html-card.ts`), given the chat's palette as CSS variables and sized by the height its document reports. The main's rule tells it when to draw one
- **ModeChip.tsx** - Claude Code's permission mode, read from and changed through `.../mode`. Bypass is shown, never offered
- **SlashPalette.tsx** - Built-in commands that work without a terminal (a fixed list here) plus the person's own commands and skills from `.../commands`

**Keyboard / Input**:
- **InputBar.tsx** - Persistent input bar above the terminal with prompt history and image upload, sendable to the focused pane
- **FloatingKeyboard.tsx** - Draggable floating keyboard for tablets, minimizable, saves position per input mode
- **Keyboard.tsx** - Virtual keyboard for mobile with long-press for symbols

**Files** (`components/files/`):
- **FileViewer.tsx** - Container with file browser and content viewer, Claude/Git change toggle, browser history navigation, file upload/download, video/audio playback
- **FileBrowser.tsx** - Directory tree with a filter, name/recent sort, a dot on what the agent created or edited (from the changes list), and a breadcrumb bar whose every step navigates - up past the working directory too. A long press (or right-click) opens `FileActionsSheet`; the click the finger makes on lifting is swallowed, or it lands on the sheet's backdrop and closes it at once
- **FileEditor.tsx** - Editing a text file on a phone or tablet. A plain textarea, not a code-editor library, because it is the one surface every mobile IME composes into reliably; line numbers come from a copy of the text laid out behind it at the same width, so a wrapped line keeps its number. Keys a phone keyboard buries (Tab, brackets, undo) sit above it on a coarse pointer, inserted with `execCommand` so the native undo stack survives. The file is re-read every few seconds while open; a change on disk shows a banner with the diff, their version, or save over it
- **JumpSheet.tsx** - Go to any folder: a typed path with completion (`~` is the server's home, asked of `/browse`, not inferred from a path), this session's and the other sessions' directories, bookmarks and recent folders (`utils/file-places.ts`, per browser)
- **FileActionsSheet.tsx** - Per-entry actions: attach to chat (`@path`), edit, open folder, copy path, download, rename/move, bookmark, delete
- **CreateMenu.tsx** / **ViewerSettingsMenu.tsx** - New file, new folder and upload; text size and wrap (the toolbar's `Aa`, replacing controls that floated over the text). `useViewerSettings` is one store for the page, so the toolbar and the viewer read the same values
- **FileContentView.tsx** - Routes file content to the right viewer (code/image/markdown/html/media)
- **ChangesView.tsx** - Claude Code / Git change list with per-file diff navigation
- **CodeViewer.tsx** - Syntax highlighted code display
- **DiffViewer.tsx** - Side-by-side diff view for file changes
- **ImageViewer.tsx** - Image preview with zoom (uses `/files/raw` streaming for large images)
- **StlViewer.tsx** - 3D preview for `.stl`, drawn with about 200 lines of WebGL (`utils/stl-render.ts`, `utils/mat4.ts`) rather than a 3D library. Zoom / pan / reset, flat-shaded and lit two-sided so a mesh with inconsistent winding is not a set of black holes. Rotation is a matrix composed about the *screen's* axes, not a yaw and a pitch: Euler angles have poles, so an up-down drag either stops at one or flips the horizon passing it, and neither is what a model being turned over in the hand does. `mat4Orthonormalize` re-squares the basis each step, since the orientation is thousands of products deep by the end of a session. `utils/stl-parse.ts` reads both encodings, and **decides which from the byte length, not the opening keyword** - a binary STL is free to start with `solid` and exporters do it. A stored normal of zero (equally common) is replaced by the one the winding implies. The bytes arrive over `/files/raw`, like an image or a video: the whole mesh is needed, and an ASCII STL read through the 1MB text limit would come back as a plausible model with pieces missing
- **MarkdownViewer.tsx** - Markdown rendering
- **HtmlViewer.tsx** - HTML file rendering via iframe
- **PromptComposer.tsx** - Prompt text composition interface

**Dashboard** (`components/dashboard/`):
- **Dashboard.tsx** - Main dashboard container
- **DashboardPanel.tsx** - Dashboard side panel wrapper (Ctrl+Shift+B)
- **UsageLimits.tsx** - 5-hour/7-day usage cycle display with progress bars
- **DailyUsageChart.tsx** - Message and session count bar charts
- **ModelUsageChart.tsx** - Opus/Sonnet token usage comparison
- **HourlyHeatmap.tsx** - Activity heatmap by hour
- **UsageChart.tsx** - Usage history line chart with real-time snapshots
- **NetworkLatency.tsx** - WebSocket latency display
- **ServerInfo.tsx** - Server information and system details

**Other**:
- **NoticePrompt.tsx** - An announcement shipped with a release, shown at the top like the update prompt and held back while that prompt is up. A notice is an entry in `NOTICES` (`utils/notices.ts`: an id and the last day it shows) plus `notices.<id>.title` / `.body` in both locales; a test fails when either locale is missing. A dismissal is remembered per browser. `onlyIf` shows a notice only where the server says its condition holds (unknown counts as not). `until` keeps an install made after the event from being told it is coming; delete the entry in a later release
- **LoginForm.tsx** - Password authentication form
- **Onboarding.tsx** - Spotlight-style walkthrough for new users

### Frontend Hooks

- **useMultiplexedTerminal.ts** - The React side of `/ws/mux`: points the shared socket at a session, hands it the mounted layout's callbacks, and base64-encodes input. The socket itself is `services/mux-connection.ts` - one per page at module level, with auto-reconnect, the connect watchdog, keepalive pings and pong timeout, session and conversation (re)subscription, and message routing - tested against a fake WebSocket and clock. Returns `sendInput`, `resize`, `splitPane`, `closePane`, `selectPane`, `zoomPane`, `adjustPane`, `equalizePanes`, `requestViewport`, `sendClientInfo`
- **useWorkspaces.ts** - Active sessions state management
- **useSessionHistory.ts** - Session history browsing
- **useDashboard.ts** - Dashboard data fetching
- **useFileViewer.ts** - File viewing state
- **useAuth.ts** - Authentication state management
- **useTheme.ts** - Dark/light theme management
- **useUiScale.ts** - Persists and applies the global UI scale factor
- **useNetworkLatency.ts** - WebSocket latency tracking
- **useLineSelection.ts** - Text line selection utilities
- **useSelectionMode.ts** - Touch-selection state machine for `SelectionOverlay` (start/end cell, drag handles, copy-to-clipboard)
- **useConversationStream.ts** - Subscribes to `/ws/mux` conversation streams (`subscribe-conversation`) and exposes incremental conversation updates. The subscription carries the **pane's** `agentSessionId`, not just the workspace id: a workspace with two agent panes holds two conversations, and resolving by directory alone answers with whichever transcript was written last - a different agent from the one on screen
- **useAgentConversation.ts** - Unified conversation hook: Claude streams over the WebSocket, thread agents (Codex/Grok) poll over HTTP — chosen from the shared `AGENT_PROVIDERS` registry
- **useThreadConversation.ts** - Polling conversation loader for thread-based agents (`?agent=codex|grok`)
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
| `Ctrl+Shift+Arrow` | Resize pane |
| `Ctrl+Shift+=` | Equalize pane sizes |
| `Ctrl/Cmd+1`..`9` | Switch session |
| `Ctrl/Cmd+=` or `+` | Increase font size |
| `Ctrl/Cmd+-` | Decrease font size |
| `Ctrl/Cmd+0` | Reset font size to default (14px) |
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
Browser <--WebSocket (/ws/mux, JSON)--> Hono Server <--NDJSON socket + per-pane control streams--> herdr server <--PTY--> Claude Code
```

The backend upgrades HTTP to WebSocket at `/ws/mux`. A single multiplexed connection manages multiple session subscriptions. Each subscription creates a `HerdrControlSession` (one per herdr workspace) that talks to the herdr server over its socket API and holds one `PaneController` (persistent `herdr terminal session control` subprocess) per pane for raw input, PTY sizing, and `terminal.frame` output events. Terminal I/O is multiplexed per-pane and per-session using `MuxClientMessage` / `MuxServerMessage` types in `shared/types.ts`.

The frontend is **render-only**: xterm.js has `scrollback: 0`, and history is held by herdr. The server periodically and on-demand sends `PaneViewport` frames (a snapshot of `rows` lines at a given scrollback offset, plus cursor/mode metadata) which the client applies via `viewportToVTSequence()` + `term.write()`.

Key behaviors:
- **Session push**: Server pushes `sessions-updated` every 5s with full session list (replaces polling)
- **Layout**: Hrdle owns the split tree (`herdr-layout.ts`) because the herdr grid can't be resized headlessly; pane PTYs are sized individually via each pane's control stream, and layout updates go to all connected clients
- **Size management**: Client sends container size, the split tree computes pane rects, xterm.js uses `setExactSize()` from layout. `setClientSize` absorbs ±1-row mobile noise so viewports don't re-emit on minor resize
- **Viewport protocol**: Client sends `request-viewport { paneId, offset }`. Server replies (and live-mode subscribers also receive unsolicited pushes on frame arrival) with `viewport { paneId, cols, rows, lines, cursor, modes, historySize, offset, atTail }`. `offset=0` = live edge (pane.read visible); `offset>0` = `recent` slice N rows above — capped at herdr's 1000-line read limit
- **Initial viewport**: Sent immediately on `subscribe` so mobile doesn't show a gray canvas while waiting for the first resize round-trip
- **Cursor / alt-screen**: Scanned from control-stream frames (trailing CUP + `?25h/l`, `1049h/l` transitions; initial alt state guessed from a non-shell foreground process with zero host scrollback)
- **Lazy controllers**: Read-only REST access (`hrdle peek`, viewport snapshots, previews) is pure RPC and never takes over a pane; control streams spawn on WS subscribe or first input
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

# Hook notification
hrdle notify            # Send hook event (reads JSON from stdin)

# Remote pane control (target: <peer>:<session>:<paneId>, peer = 'local' | peer id | nickname)
hrdle send local:dev:%1 "ls"        # Send text to a pane
hrdle send local:dev:%1 --submit "fix the bug"  # Bracketed-paste + Enter (Claude/Codex TUI submit)
hrdle send local:dev:%1 --stdin     # Read payload from stdin (--base64 for binary-safe)
hrdle send local:dev:%1 --wait "y"  # Send, then snapshot viewport with detected state
                                    # (--wait-ms <n> delay, --lines <n> rows)
hrdle peek local:dev:%1             # Snapshot a pane viewport (--lines <n>, default 20)

# Speech vocabulary for the session this runs in (session auto-resolved: cwd, then
# /proc ancestry - same as `hrdle glasses`; --session <id> to name one)
hrdle stt-prompt "音声認識、語彙バイアス"   # Add words this session is about
hrdle stt-prompt --replace "音声認識"       # Replace the whole list
hrdle stt-prompt                           # Print what is set, and what is
                                           # actually sent (model, language,
                                           # prompt, how it was composed)
hrdle stt-prompt --clear                   # Back to the glossary alone
hrdle stt-prompt --no-glossary             # This workspace speaks none of this
                                           # product's words: drop the glossary
                                           # and take the whole budget
hrdle stt-prompt --glossary                # Take it again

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
- herdr must be installed (`curl -fsSL https://herdr.dev/install.sh | sh` or `brew install herdr`); hrdle auto-starts `herdr server` if it isn't running, but a supervised setup (systemd user unit with `Restart=always` + `~/.config/herdr/config.toml` with `resume_agents_on_restore = true`) is strongly recommended so agent sessions survive server restarts
- For native session identity/restore, install the herdr integrations once: `herdr integration install claude` / `codex` / `kimi` (`hrdle setup` installs all initialized ones)

## Hook notifications from Claude Code / Codex / Grok / Kimi

Hook events from Claude Code, Codex, Grok Build and Kimi Code (a response
finished, an agent is waiting for input, and so on) reach the browser as OS
notifications through Hrdle.

Grok Build reads `~/.claude/settings.json`'s hooks by default through a
compatibility layer, so the `hrdle notify` entry written for Claude fires as it
is, with nothing extra to configure. Its stdin JSON is its own camelCase shape
though (`hookEventName: "stop"`, `sessionId`, `transcriptPath`), so `/api/notify`
normalizes it to Claude's (`normalizeHookBody` in `routes/notify.ts`).

Kimi Code is configured under `[[hooks]]` in `~/.kimi-code/config.toml` (for
example `event = "Stop"`, `command = "hrdle notify"`). Its stdin JSON is
Claude-compatible snake_case (`hook_event_name`, `session_id`, ...), so no
normalization is needed.

### How it works

```
Hook -> hrdle notify (stdin JSON) -> POST /api/notify -> WebSocket broadcast -> browser Notification API
                                                      \-> while the glasses are up: a relay info item -> the G2 screen
```

While the glasses app is present (a subscriber of `subscribe-glasses-relay`), a
notification goes to the G2 rather than the browser. `/api/notify` resolves the
herdr workspace/pane from the hook's `session_id` (the agent session id) or its
`cwd` (`resolveHookTarget`) and creates an `info` relay item with a 90-second TTL
(`postHookRelay`). `hook-event` carries `deliveredToGlasses: true` only when an
item actually landed, and the frontend skips `fireHookNotification` only when
that flag is set. With no glasses, an unresolvable session or a rate limit, the
flag stays down and the browser notification goes out as before (a duplicate
notification beats a lost one). Indicator updates always run regardless of the
flag.

While herdr reports `blocked` and a waiting item exists, no hook-derived info is
created (it would only say the same thing twice). Conversely, if a hook arrived
first, the hook-derived info (`source: 'auto'`) is removed once the waiting item
appears. An agent's own `hrdle glasses` note (`source: 'agent'`) is unrelated and
stays.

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

### Setup

1. For Claude Code, add `hrdle notify` to `hooks` in `~/.claude/settings.json`.
   For Codex, add it to `~/.codex/hooks.json` (Codex warns when it is configured
   in `config.toml` as well, so `hrdle setup` migrates an existing Hrdle hook
   into the JSON):

```json
{
  "hooks": {
    "Stop": [{ "hooks": [{ "type": "command", "command": "hrdle notify" }] }],
    "PostToolUse": [{
      "matcher": "AskUserQuestion",
      "hooks": [{ "type": "command", "command": "hrdle notify" }]
    }]
  }
}
```

`PreToolUse` and `UserPromptSubmit` are not needed. The
indicator's state transitions come from herdr's `pane.agent_status_changed`, so a
hook only carries what herdr does not have: the notification body and the
question's tool name. Leaving them registered does no harm.

2. Make sure the `hrdle` binary is on PATH (hooks run from the Claude Code /
   Codex process). A hook runs in a **non-interactive shell**, so `.zshrc` is not
   read: a setup that adds `~/bin` or `~/.local/bin` to PATH from `.zshrc` cannot
   resolve the bare name and fails with `command not found`. Write the
   absolute path there instead (`/home/you/bin/hrdle notify`). Where hrdle writes
   the command itself (`migrateCodexHooksToJson`, the hook setup prompt in the
   UI), it uses the resolved path from `resolveNotifyCommand()`
   (`services/notify-command.ts`).

3. The Hrdle server must be running on the default port (5924). For a custom
   port, pass `hrdle notify -p <port>`.

4. Allow notification permission in the browser on first visit.

### Events

| Hook event | Notification |
|-------------|-------------|
| `Stop` | Response complete |
| `PostToolUse` (AskUserQuestion) | Waiting for your input |
| `SubagentStop` | Subagent finished |
| `TaskCompleted` | Task complete |
| anything else | Hook: {event name} |

### Notes

- `hrdle notify` reads the Claude Code / Codex hook JSON from stdin
- `/api/notify` is unauthenticated (local hooks call into it)
- It coexists with existing hook scripts (several hooks can be registered for one
  event)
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

Key types: `ControlClientMessage`, `ControlServerMessage` (per-session terminal I/O), `MuxClientMessage`, `MuxServerMessage` (multiplexed WebSocket protocol), `PaneViewport` / `PaneCursor` / `PaneModes` (viewport frames), `SessionResponse`, `PaneInfo`, `TabInfo` (a workspace's tabs; `SessionResponse.tabs`/`activeTabId`, only when >1 tab), `TmuxLayoutNode`.

## What Hrdle is next to

Written down because it is easy to get wrong by assuming rather than looking.
Anyone about to describe this product
— a README, a store listing, the setup guide — should read this first.

The agents are not the competition. Claude Code, Codex, Grok, Kimi, OpenCode and pi are the
things being run. The competition is:

| | What it is | Where it wins |
|---|---|---|
| **Even Terminal** (`@evenrealities/even-terminal`, "Terminal Mode") | Even Realities' own. Spawns **one** agent, renders it to the G2, turns R1 gestures into keystrokes. QR pairing, Tailscale recommended. macOS/Linux/Windows | One agent on your glasses. One `npm install -g`, no herdr. Made by the people who made the glasses. Its own readme: "a renderer + input bridge, not a runtime" |
| **cmux** (cmux.com) | Native macOS terminal for running agents in parallel: tabs, split panes, embedded browser, socket API — **and an iPhone app that mirrors the terminals** | Sitting at a Mac, watching several agents. Also does remote (SSH, attach to tmux) |
| **herdr on its own** | Everything Hrdle knows about sessions | Any terminal. No extra layer to install |

So three things that read like differentiators are **not**:

- *"Sessions are yours to control"* — that is herdr's, and a Hrdle session **is**
  a herdr pane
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

### herdr Server State

If all terminals show "Connecting..." / "Session exited", check the herdr server first:

```bash
herdr status server                 # running? protocol version?
systemctl --user status herdr      # if supervised via systemd
```

hrdle auto-starts `herdr server` at boot when the socket (`~/.config/herdr/herdr.sock`, or `$HERDR_SOCKET_PATH`) is unreachable. herdr's own log lives at `~/.config/herdr/herdr-server.log`. Sessions (workspaces) live in the herdr server process — restarting hrdle never kills them; restarting herdr restores workspaces from `session.json` and, with `resume_agents_on_restore`, resumes agent conversations natively.

### Never test against the default herdr server

The default server is the one the user is working in. Their sessions are on it,
and one of them is usually the session doing the testing. **A dev server started
for a test gets its own named herdr session:**

```bash
herdr --session <name> server &                       # own dir, own session.json, own socket
export HERDR_SOCKET_PATH=~/.config/herdr/sessions/<name>/herdr.sock
herdr workspace create --cwd <dir> --label "<test>" --no-focus
(cd backend && HERDR_SOCKET_PATH=$HERDR_SOCKET_PATH bun run src/index.ts -p 3457)
herdr --session <name> server stop                    # and close its workspaces when done
```

`--session <name>` is the only thing that isolates state. It gives
`~/.config/herdr/sessions/<name>/` — its own socket **and its own
`session.json`**. Everything else that looks like it would:

- **`HERDR_SOCKET_PATH` alone does not.** It moves the socket; the state
  directory still follows `$HOME`, so a second server restores the *user's*
  workspaces and two processes then own one `session.json`
- **`HERDR_CONFIG_PATH` does not either** — it overrides `config.toml` and
  nothing else. Measured: a server started with both pointed at a scratch
  directory comes up holding every one of the user's workspaces
- A socket path is capped by `sun_path` (104 bytes). A scratchpad path is
  already longer than that, which is a hint that the socket does not belong
  there

Two more things a test on the default server gets wrong:

- **`pane.split` ignores the `pane_id` it is given and splits the focused
  pane** — which is the user's, not the test's. Drive a test pane through
  `hrdle send` / `hrdle peek` with an explicit `<peer>:<session>:<paneId>`
  target, which does route where it says
- **The dev server shares hrdle's own data directory** with production, so
  `SessionMetadataService` hands it the user's remembered sessions and they
  appear in `GET /api/sessions` with `panes: null`. Harmless to read, but do
  not mistake them for the test's own, and do not write session metadata from a
  test run

### A test server started by hand loses its agents' transcripts

Claude Code sets `CLAUDE_CODE_CHILD_SESSION=1` on its children, so an hrdle
started from an agent's shell propagates the marker down to the agents in its
own panes:

```
me (Claude Code)  CLAUDE_CODE_CHILD_SESSION=1
      | starting hrdle by hand from here
hrdle -> herdr(hrdle) -> pane -> claude
                                  \- judged a "child session" -> transcript saving OFF
```

The pane says `Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION
marker`, and nothing else does. The conversation works normally, so the damage
surfaces only when a restart tries to restore it and
`claude --resume <id>` answers `No conversation found with session ID`:
`resume_agents_on_restore` does its job against a log that was never written.

Started through the systemd unit the environment is clean, so **test through the
service** when the thing under test is session restore. Unset the marker
otherwise.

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
