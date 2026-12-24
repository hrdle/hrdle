---
paths:
  - "backend/src/services/backend/**"
  - "backend/src/services/rex/**"
  - "backend/src/services/terminal-mirror/**"
  - "backend/src/services/{control-session,pane-layout,block-moves,layout-gate,session-address,session-metadata,seen-state,pane-status-since}.ts"
  - "backend/src/routes/{terminal-mux,sessions,blocks,conversations,files}.ts"
  - "backend/src/routes/mux/**"
  - "shared/{types,cellwire,cell-grid,split-share}.ts"
---

# Rex, sessions and the API

## Who owns what

- A hrdle session is a Rex session, a window is a Rex window, a block is a
  terminal block (older code says workspace, tab and pane)
- **Rex owns** the display order, the labels and which block sits where. hrdle
  writes them straight through and stores none of them
- **hrdle owns** the split ratios, the cell sizes and zoom, because each
  client's screen is a different size. The phone's one-pane-at-a-time view is a
  zoom here, not a narrowed render: a resize covers the whole window
- **A session's id is Rex's `session:<uuid>`, never its label.** Labels are
  rewritten twice per task. An ambiguous label resolves to nothing rather than
  to whichever session sorts first
- Whatever is kept per block (draft, chat or terminal view, status clock) is
  keyed by the block, not its session: a block moves between sessions
- A session's `ControlSession` renders one window. Never merge windows into one
  flat chain

## Traps

- Bun's own WebSocket cannot dial a Unix socket; that is why `ws` is a dependency
- An agent is started by typing its command into the block's shell, prefixed
  with `command`, because an alias of the same name (pnpm's `pi`) would run
  instead. Codex gets `--no-daemon`
- A prompt is a bracketed paste then Enter, refused while the agent is
  `blocked`: an Enter on an approval approves it
- A block's screen is read from its `TerminalMirror`, which costs Rex nothing. A
  `format` read sends the whole scrollback each time and is the fallback only
- Read-only REST access never opens a stream
- Rex moves a block only within its session and carries only whole windows
  across. A session emptied by a move is hidden, not closed, until the undo runs
  out, because closing it loses its id, label, theme and vocabulary. Nothing
  moves into the main or out of it
- Restarting Rex ends every pane's program, so hrdle never does it by itself
- `/api/sessions` is built one at a time; whoever asks during a build shares the
  one after it

## API conventions

session > window > block, with ids in the URL. Create is POST, change is PATCH
or PUT, remove is DELETE; a verb stays in the path only for what is not a
resource (`input`, `keys`, `prompt`, `answer`, `split`, `move`, `resume`).
"Conversation" is an agent's own transcript; "session" is what the person works
in. A `peer:<peerId>:<id>` session id is forwarded whole by one middleware in
`routes/sessions.ts`, and `/api/peers/:peerId/<path>` forwards the areas a peer
serves.

- Message types for `/ws/mux` are in `shared/types.ts`. The glasses app speaks
  the same protocol: a breaking change needs a new ehpk. `api` in `GET /health`
  is the generation it picks its dialect by
- Peers run other versions. A field a peer may not send is unknown, never false
- Peer URLs go through `services/peer-url.ts` (Tailscale hosts only)
- File routes are confined by realpath to home or a live session's directory,
  with `/tmp` read-only. Routes taking `dir` answer only for a live session's
  directory or below it, or a client could point `git` at any repository
- A file write carries the hash it was read with and is refused with 409 when
  the file changed in between
