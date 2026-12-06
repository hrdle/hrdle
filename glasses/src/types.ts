// Server API response types (subset relevant to G2 display)
import { BODY_WIDTH, clipToWidth, splitLines, stripUnrenderable, textWidth } from './metrics.ts'

type IndicatorState = 'processing' | 'waiting_input' | 'idle' | 'completed'

/**
 * The figures a list row can carry, as the server already sends them.
 *
 * Context use and the model are the two that differ between rows the reader is
 * choosing between: how much runway an agent has left, and whether the one
 * still thinking is the expensive one. The rest of `SessionMetrics` (token
 * totals, memory) is for a screen with room to explain itself.
 */
export interface RowMetrics {
  contextPercent?: number
  model?: string
}

export interface Session {
  id: string
  name: string
  state: 'working' | 'idle' | 'lost'
  indicatorState?: IndicatorState
  waitingToolName?: string
  customTitle?: string
  ccSummary?: string
  /** Latest recap (Claude away_summary / /recap; other agents fall back to
   *  their last assistant message). Shown atop the conversation view. */
  ccRecap?: string
  /** When the recap was written. The conversation is compared against it: a
   *  message newer than the recap means the reader is already past it. */
  ccRecapAt?: string
  /** Whether the recap is a summary or a copy of the latest message. Only a
   *  summary earns a strip above the transcript; a copy repeats what is
   *  already there. Absent means summary, for a server from before this. */
  ccRecapKind?: 'summary' | 'last-message'
  /** Tab the terminal is showing. Panes outside it are marked in the list. */
  activeWindowId?: string
  /** The workspace's tabs, sent only when there are two or more. A pane's row
   *  borrows its tab's name, since a pane is rarely named and a tab usually is. */
  windows?: { id: string; label: string; blockCount: number; active: boolean }[]
  ccFirstPrompt?: string
  ccSessionId?: string
  /** Which agent runs here. Decides how the conversation is read. */
  agent?: string
  /** Native session id of a thread agent (kimi/codex/grok). The server sends
   *  this *instead of* `ccSessionId` for them, so reading only the latter left
   *  those workspaces with no conversation at all. */
  agentSessionId?: string
  durationMinutes?: number
  messageCount?: number
  gitBranch?: string
  metrics?: RowMetrics
  blocks?: Pane[]
  /** Which machine the session runs on, when the server merges
   *  its peers' lists into this one: the peer's id, or `local` for the
   *  server's own. Absent when there are no peers. */
  peerId?: string
  peerNickname?: string
}

/**
 * A pane, as the server already describes it.
 *
 * The glasses used to declare three of these fields and drop the rest, which
 * hid the one that matters: `indicatorState` is per pane, and which pane is
 * blocked is a question a workspace-level status cannot answer. Each agent
 * pane is also its own conversation — `agentSessionId` differs between panes
 * of the same workspace — so a workspace with two panes was showing one of
 * them and silently omitting the other.
 */
export interface Pane {
  blockId: string
  isActive?: boolean
  /** Tab the pane belongs to. `panes` spans every tab of the workspace, so a
   *  pane whose tab is not the active one is running out of sight of the
   *  terminal — still a live agent, and now reachable from here. */
  windowId?: string
  /** Name the user gave the pane (`herdr pane rename`). Absent until they do. */
  label?: string
  currentCommand?: string
  currentPath?: string
  agent?: string
  /** Native agent session id. Distinct per pane; the conversation key. */
  agentSessionId?: string
  indicatorState?: IndicatorState
  waitingToolName?: string
  /** Per-pane recap, sent only for multi-pane workspaces. */
  recap?: string
  recapAt?: string
  metrics?: RowMetrics
  }

/**
 * Thread-based agents — everything that is not Claude.
 *
 * Their transcript lives in the agent's own session store, and the history API
 * only reaches it when asked by name (`?agent=`); unqualified, it reads
 * Claude's jsonl and finds nothing. Returns the agent id, or undefined for
 * Claude / an unnamed agent, so it doubles as the predicate.
 *
 * Mirrors `threadAgentOf` in shared/types.ts. Not imported from there on
 * purpose: that module pulls in zod, and this bundle runs on the glasses.
 */
export function threadAgentOf(agent: string | undefined): string | undefined {
  return agent && agent !== 'claude' ? agent : undefined
}

export interface ConversationMessage {
  role: 'user' | 'assistant'
  content: string
  /** ISO 8601, as the history API sends it. */
  timestamp?: string
  toolUse?: { name: string; input?: Record<string, unknown> }[]
  toolResult?: { toolName?: string; output: string; isError?: boolean }[]
}

export interface ConversationResponse {
  messages: ConversationMessage[]
}

export interface SessionsResponse {
  sessions: Session[]
}

export interface DashboardResponse {
  usageLimits: { fiveHour: { utilization: number; timeRemaining: string } } | null
  version?: string
}

// ─── Glasses relay channel ───
// Mirror of GlassesRelayItem in shared/types.ts (glasses keeps its own subset
// of types and does not import from shared/).

/**
 * Mirror of ClientFocus in shared/types.ts: the session shown on the
 * phone/tablet the user is currently holding. Rides along with
 * `sessions-updated`; absent when every client is hidden, which tells the
 * glasses to keep showing whatever they already had.
 */
export interface ClientFocus {
  sessionId: string
  /** `glasses` is this app's own claim coming back to it - the wearer picked a
   *  session with the ring, and the election agreed. Following it is a no-op by
   *  construction, since the session is already the one on screen. */
  deviceType: 'mobile' | 'tablet' | 'desktop' | 'glasses'
  at: number
}

/**
 * Mirror of GlassesScreen in shared/types.ts: the three container strings the
 * panel is showing. The device publishes it; the simulator draws it.
 */
export interface GlassesScreen {
  header: string
  body: string
  footer: string
  /** Recap / waiting banner strip, drawn above the body with a rule between.
   *  Separate because that rule is a container border, not a row of text. */
  notice?: string
  /** The body is an inset, bordered notification card rather than the
   *  full-width body. Mirrored so the replay draws the notice as a notice. */
  card?: boolean
  /** No header bar; the body owns that band too. Mirrored so the replay does
   *  not draw the screen a bar lower than the device does. */
  headerless?: boolean
  mode: string
  /** The session under the cursor / on screen, as structured data — analysis
   *  of a recording should not have to parse the header back apart. */
  session?: { id: string; name?: string; blockId?: string }
  /** The glasses build that drew the frame, so a recording read days later can
   *  say whether a fault was still present in it. The commit because a version
   *  says which number a build claims, not which code it holds. */
  app?: string
  appCommit?: string
  at: number
}

/** A ring gesture published by the device for the recording.
 *  Mirror of GlassesInput in shared/types.ts. */
export type GlassesInputKind = 'tap' | 'doubleTap' | 'swipeUp' | 'swipeDown' | 'longPress'

/**
 * One line of the server's screen-mirror recording: a frame as it was
 * recorded (with the server's own arrival clock), a gap marking the device
 * disconnecting, or a ring gesture. The replay player feeds frames
 * back through the same painter the live mirror uses and overlays gestures.
 */
export type RecordedGlassesLine =
  | (GlassesScreen & { receivedAt: number; server?: string })
  | { gap: true; at: number; server?: string }
  | { input: GlassesInputKind; at: number; receivedAt: number; server?: string }
  | { focus: string | null; deviceType?: string; at: number; receivedAt: number; server?: string }
  | { stt: RecordedSttRequest; at: number; server?: string }

/**
 * One transcription as it was asked for, written beside the frame that shows
 * its result. Mirror of RecordedSttRequest in shared/types.ts.
 *
 * The player draws nothing for it - it is measurement, not screen - but the
 * type has to exist here so a line carrying it is not mistaken for a frame.
 */
export interface RecordedSttRequest {
  model: string
  language: string | null
  prompt: string | null
  promptSource: 'composed' | 'env' | 'off'
  sessionId: string | null
  audioSeconds: number
  ok: boolean
  text?: string
  raw?: string
}

export interface RecordingDaySummary {
  /** YYYY-MM-DD, server-local. */
  day: string
  bytes: number
}

/**
 * One relay item for the G2 glasses channel: a single piece of information the
 * user needs to make a decision, not a summary. `waiting` items live until the
 * blocked epoch ends or they are dismissed; `info` items are FYI with a TTL.
 */
export interface GlassesRelayItem {
  id: string
  /** Workspace label of the originating session. */
  sessionId: string
  /** tmux pane id ("%N") of the blocked pane — reply routing for multi-pane. */
  blockId?: string
  kind: 'waiting' | 'info'
  /** display-width-clamped text (≈ one G2 page). */
  text: string
  /** Scraped or agent-declared choices; preferred over a terminal re-scrape.
   *  The label alone - the description travels in `choiceDetails`. */
  choices?: string[]
  /**
   * Indices into `choices` whose row opens a text field.
   *
   * Picking one sends its key and then starts dictation: the ring has no
   * keyboard, which is why these rows used to be dropped, but the glasses have
   * a microphone and this is the row a wearer wants when none of the options
   * fit.
   */
  choiceFreeText?: number[]
  /**
   * The key each choice answers to, index-aligned with `choices`. Absent means
   * the row's own position, which is every agent that numbers its rows. Grok
   * writes its own keys and one of them is a letter.
   */
  choiceKeys?: string[]
  /**
   * What each choice says about itself, index-aligned with `choices` and empty
   * where an option had nothing under it.
   *
   * The label and its description used to arrive glued together, and
   * `choiceBody` draws one row per option and cuts it at the panel edge - so
   * every row ended in an ellipsis a few characters into the description, which
   * is the part that decides between the options. Three options leave five of
   * the panel's eight lines spare; the highlighted option's description goes
   * there.
   *
   * Mirrored from `GlassesRelayItem` in `shared/types.ts`; glasses/src keeps no
   * dependency on shared.
   */
  choiceDetails?: string[]
  /**
   * How the pane wants those choices answered.
   *
   * Absent means by their number, which is every agent that numbers its
   * options - and is also what an older server sends, so absent has to keep
   * meaning that. `arrow` is a row drawn side by side with no keys of its own
   * (OpenCode's permission prompt): the pane's own cursor is walked to the
   * option and Enter confirms.
   *
   * Mirrored from `GlassesRelayItem` in `shared/types.ts`; glasses/src keeps no
   * dependency on shared.
   */
  choiceInput?: 'number' | 'arrow'
  /**
   * Which option the pane itself currently has selected.
   *
   * Only present with `choiceInput: 'arrow'`, and required there - the walk
   * starts from this, and a walk from a guessed position is the blind cursor
   * 0.0.52 removed. Not to be confused with the wearer's own cursor in the
   * panel, which is `AppState.choiceIndex` and is a different number.
   */
  choiceSelected?: number
  /**
   * The rows of `choiceFreeText` that are a field rather than a way to one.
   *
   * Both open the microphone. A field takes the words where it stands - no
   * Enter, and the picker stays up, because the question is not answered yet.
   * The rest send the transcript as a prompt and are done.
   *
   * Getting the pane's cursor onto the row is the row's `choiceKeys` entry,
   * decided server-side: this app sends whatever it is handed.
   */
  choiceFieldRows?: number[]
  /**
   * What finishes a multi-select, for the send row this app adds.
   *
   * It used to be a Tab, on the reasoning that the picker's Submit tab is a
   * tab away. From inside the list it is not: Tab moves the pane's cursor to
   * the Submit button under the rows and stops there, pressing it again
   * changes nothing, and the app meanwhile treats the send as done and leaves
   * the picker - so the wearer's Send did nothing at all, twice, and the
   * question stayed open. Measured on 2026-08-12.
   *
   * Walked to and pressed instead, and the walk is worked out server-side from
   * where the pane's cursor actually is. Absent, the Tab is still what goes:
   * an older server sends nothing here and its panes are the ones that
   * behaviour was written for.
   */
  choiceSend?: string
  /**
   * Which way the pane's cursor walks between the options.
   *
   * Absent is `row` - side-by-side buttons, walked with left and right, which
   * is what every `arrow` pane was until OpenCode's Confirm list. Mirrored from
   * `GlassesRelayItem` in `shared/types.ts`; glasses/src keeps no dependency on
   * shared.
   */
  choiceAxis?: 'row' | 'column'
  source: 'auto' | 'agent'
  /**
   * How much of the wearer's attention the server thinks this is worth.
   *
   * - `takeover` — present it now, whatever is on screen
   * - `takeover-if-elsewhere` — unless that session is already open
   * - `banner` — the strip and the list carry it; do not interrupt
   *
   * This app used to decide it from its own mode, and decided it backwards:
   * a question interrupted less than the notice that a turn had finished. The
   * rule lives on the server now, because every correction to it cost a build
   * and a store review here. Absent means an older server, and the fallback
   * `canTakeOverFor` applies is this file's last say in the matter.
   *
   * Mirrored from `GlassesRelayItem` in `shared/types.ts`; glasses/src keeps no
   * dependency on shared.
   */
  present?: 'takeover' | 'takeover-if-elsewhere' | 'banner'
  /** Dismissed ("later / on PC") — the server reflects these as upserts; the
   *  queue drops them and snapshots never include them. */
  dismissed?: boolean
  createdAt: number
  /** info items only. */
  expiresAt?: number
}

// ─── G2 display helpers ───

/** Unwrap inline Markdown — the syntax itself is unreadable on the G2 — and
 *  drop anything the panel has no glyph for. */
function stripInline(raw: string): string {
  return stripUnrenderable(
    raw
      .replace(/^\s{0,3}#{1,6}\s+/, '') // headers
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links → text
      .replace(/\*\*([^*]+)\*\*/g, '$1') // bold
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1') // italic
      .replace(/\b_([^_\n]+)_\b/g, '$1')
      .replace(/`([^`]+)`/g, '$1') // inline code
      .replace(/^\s*>\s?/, '') // blockquote marker
      .replace(/~~([^~]+)~~/g, '$1') // strikethrough
      .trimEnd()
  )
}

/**
 * One Markdown table row → one plain line (`cell | cell`).
 *
 * The whole table used to collapse into a `[table]` marker, which threw the
 * content away and told the reader nothing — the marker itself carries no
 * information (real-device feedback). Tables in agent replies are nearly
 * always short key/value pairs, which read fine one row per line even at 52
 * columns. Returns null for the `|---|---|` delimiter row, which has nothing
 * to say without column alignment to describe.
 */
function tableRowToLine(raw: string): string | null {
  const cells = raw
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
  if (cells.every((c) => /^:?-+:?$/.test(c))) return null
  const kept = cells.filter((c) => c !== '')
  return kept.length ? kept.join(' | ') : null
}

/** Lines a fenced block may take before it stops being an aside and starts
 *  being the page. Four leaves three for the prose around it. */
const MAX_CODE_LINES = 4

/**
 * A fenced block, shown when it can be shown.
 *
 * It used to collapse to `[code]` on the grounds that source is unreadable at
 * this size. True of real source with deep indentation and long lines — and
 * false of most fenced blocks in agent replies, which are a command, a couple
 * of values, a short listing. Those fit the panel with room to spare, and
 * throwing them away took the content a sentence had just promised.
 *
 * Common indentation goes first: on a panel this narrow, four leading spaces
 * are the difference between fitting and not, and dropping the shared prefix
 * keeps every line's relation to the others intact.
 */
function renderCodeBlock(lines: string[]): string[] {
  const body = [...lines]
  while (body.length && !body[0].trim()) body.shift()
  while (body.length && !body[body.length - 1].trim()) body.pop()
  if (!body.length) return []

  const filled = body.filter((l) => l.trim())
  const indent = Math.min(...filled.map((l) => (l.match(/^ */) as RegExpMatchArray)[0].length))
  const dedented = body.map((l) => stripUnrenderable(l.slice(indent)))

  // A line too wide for the panel is wrapped, not thrown away along with the
  // block around it.
  //
  // `[code 2 lines]` was a real screen. Two lines, one of them a little over the
  // width, and the marker said nothing about either — the reader was told a
  // fenced block existed and shown none of it, for want of a line break. The
  // width test was doing the same job as the line-count test and reaching a much
  // worse answer.
  //
  // Wrapping a command is imperfect: the break lands on a space, and the reader
  // has to see that it is still one command. It is what the prose beside it
  // already does, and it beats withholding what a sentence has just promised.
  const wrapped = dedented.flatMap((l) => (textWidth(l) <= BODY_WIDTH ? [l] : splitLines(l)))
  if (wrapped.length <= MAX_CODE_LINES) return wrapped
  // Genuinely too much for an aside. Still worth saying how much was withheld —
  // `[code]` alone said only that something was there. Counted in source lines
  // rather than wrapped ones, which is what the reader would count if they could
  // see it.
  return [`[code ${dedented.length} lines]`]
}

/**
 * Strip Markdown / collapse noisy blocks for the G2's plain-text 7-line page.
 * Mechanical only — no semantic summarization (that's the v2 server-side LLM
 * plan). Fenced code is shown when it fits and summarised when it does not;
 * table rows are flattened to text; emphasis, headers, links and
 * inline-code backticks are unwrapped; blank lines and horizontal rules are
 * dropped (every line is scarce on the glasses).
 */
export function sanitizeForG2(text: string): string {
  const out: string[] = []
  let code: string[] | null = null
  for (const raw of text.split('\n')) {
    if (/^\s*```/.test(raw)) {
      if (code) {
        out.push(...renderCodeBlock(code))
        code = null
      } else {
        code = []
      }
      continue
    }
    if (code) {
      code.push(raw)
      continue
    }
    if (/^\s*\|.*\|?\s*$/.test(raw) && raw.includes('|')) {
      const row = tableRowToLine(raw)
      if (row) out.push(stripInline(row))
      continue
    }
    const line = stripInline(raw)
    if (!line.trim()) continue // blank lines / horizontal rules (---, ***)
    if (/^[-*_]{3,}$/.test(line.trim())) continue
    out.push(line)
  }
  if (code) out.push(...renderCodeBlock(code)) // unterminated fence
  return out.join('\n')
}

/**
 * Conversation-top recap block (`Summary: ...` head + <=maxLines-1 more + separator).
 * Empty when no recap. The glasses conversation view leads with the gist —
 * full history reading is the phone's job (real-device feedback).
 */
export function recapBlockLines(recap: string | undefined, _maxLines = 2): string[] {
  const clean = sanitizeForG2((recap ?? '').trim())
  if (!clean) return []
  const lines = clean.split('\n')
  // Uncapped: the notice strip shows a window of these and the auto-advance
  // clock walks the rest, so cutting here would discard what it walks. It used
  // to end at `…` — telling the reader there was more and leaving them no way
  // to reach it.
  //
  // No rule at the end either: the recap is its own container now, and the
  // panel draws the line between them as a border. A dash row cost a full 27px
  // line out of the seven to do the same job.
  return [`Summary: ${lines[0]}`, ...lines.slice(1)]
}


/** Argument names that carry the file a call is about, in the order to prefer them. */
const PATH_KEYS = ['file_path', 'path', 'notebook_path', 'target_file', 'target_directory']

/** Argument names that identify or configure rather than describe. */
const SKIP_KEYS = new Set([
  'id',
  'uuid',
  'session_id',
  'sessionId',
  'tool_use_id',
  'toolUseId',
  'task_id',
  'type',
  'format',
  'encoding',
  'model',
  'agent',
  'subagent_type',
])

/**
 * The one thing worth knowing about a tool call.
 *
 * A bare list of tool names ("[Read] [Read] [Bash]") says nothing about what the
 * agent is doing, which is the only reason to look at this screen.
 *
 * Read by field, not by tool name. Every agent names its arguments differently —
 * Claude reads a `file_path`, Kimi a `path`, Grok a `target_file` — and a switch
 * on the name has to be taught each one. It also fails *silently* when it has
 * not been: `case 'Read'` returning an empty `file_path` shadowed the fallback
 * that would have found `path`, so every Kimi file call on this screen read
 * `[Read]` and nothing more, and so did `[Edit]` and `[Write]`.
 *
 * The order is what a reader wants first: an author's own description, then the
 * thing being searched for, then the file, then the instruction given.
 */
function describeToolUse(tool: { name: string; input?: Record<string, unknown> }): string {
  const input = tool.input ?? {}
  const str = (key: string): string => {
    const value = input[key]
    return typeof value === 'string' ? value.trim() : ''
  }

  // Written to be read, by whoever made the call. Nothing derived beats it.
  const description = str('description')
  if (description) return description

  // Ahead of the path deliberately: a Grep carries both, and the pattern is what
  // the call was about while the path is only where it looked.
  const pattern = str('pattern') || str('query')
  if (pattern) return pattern

  for (const key of PATH_KEYS) {
    const path = str(key)
    if (path) return shortenPath(path)
  }

  const rest = str('url') || str('command') || str('prompt')
  if (rest) return rest

  // A tool nobody anticipated still says something about itself: the first short
  // string it was given is usually a name, a path or a query.
  for (const [key, value] of Object.entries(input)) {
    if (SKIP_KEYS.has(key)) continue
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text && text.length <= 120) return text
  }
  return ''
}

function shortenPath(p: string): string {
  if (!p) return ''
  const parts = p.split('/')
  return parts.length > 2 ? '.../' + parts.slice(-2).join('/') : p
}

function extractPath(output: string): string {
  const match = output.match(/(?:\/[\w.-]+)+/)
  return match ? shortenPath(match[0]) : ''
}

/**
 * What marks whose turn it is.
 *
 * `$` for the user, the way a shell marks a prompt, and nothing at all for the
 * agent. Every line is scarce on a seven-line screen, and an `A>` in front of
 * every assistant message spends columns on something the reader can already
 * see: the turn that is not marked is the answer to the one that is. Messages
 * are separated by a blank line in the multi-message view, so the boundary
 * survives without a label.
 */
const USER_PREFIX = '$ '
const AGENT_PREFIX = ''

/**
 * Pixels left for a tool call's detail on its own line.
 *
 * The line renders as `[Name] detail`. Clipping to a fixed budget regardless
 * of the label put the line past the panel edge, so the ellipsis wrapped and a
 * two-character stub (`'…`) took a line of its own — on a seven-line screen.
 * Measured, not estimated: `[NotebookEdit] ` is more than twice the width of
 * `[Read] `. Tool lines belong to agent turns, which carry no prefix.
 */
function toolDetailWidth(toolName: string): number {
  return BODY_WIDTH - textWidth(AGENT_PREFIX) - textWidth(`[${toolName}] `)
}

/** Format a conversation message for G2 display */
export function formatMessage(m: ConversationMessage): string {
  const prefix = m.role === 'user' ? USER_PREFIX : AGENT_PREFIX
  const textParts: string[] = []
  const toolParts: string[] = []

  // Text content first (Markdown stripped — raw syntax is unreadable on the G2)
  if (m.content?.trim()) {
    const clean = sanitizeForG2(m.content.trim())
    if (clean) textParts.push(clean)
  }

  // Tool use: one line per call, each saying what it actually did. Capped so a
  // long run cannot push the assistant's own words off the 7-line page.
  if (m.toolUse?.length) {
    const MAX_TOOL_LINES = 4
    for (const tool of m.toolUse.slice(0, MAX_TOOL_LINES)) {
      // Flattened first: a heredoc or a multi-line command otherwise keeps its
      // newlines and one call eats three of the seven lines on screen.
      const raw = sanitizeForG2(describeToolUse(tool)).replace(/\s+/g, ' ').trim()
      const detail = clipToWidth(raw, toolDetailWidth(tool.name))
      toolParts.push(detail ? `[${tool.name}] ${detail}` : `[${tool.name}]`)
    }
    const hidden = m.toolUse.length - MAX_TOOL_LINES
    if (hidden > 0) toolParts.push(`… +${hidden} more`)
  }

  // Tool results (only if no text content — usually filtered out by filterConversation)
  if (!textParts.length && m.toolResult?.length) {
    for (const r of m.toolResult) {
      const name = r.toolName || '?'
      // Command output arrives with its newlines intact; left alone, a single
      // result eats the whole 7-line page. Flatten to one line, then clip.
      const flat = r.output.replace(/\s+/g, ' ').trim()
      const detail = name === 'Bash' ? flat : extractPath(r.output) || flat
      toolParts.push(detail ? `[${name}] ${clipToWidth(detail, toolDetailWidth(name))}` : `[${name}]`)
    }
  }

  // Combine: text first, then tools on new line
  const body = [...textParts, ...(toolParts.length ? [toolParts.join('\n')] : [])]
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/\n\s+/g, '\n')
    .trim()

  return body ? `${prefix}${body}` : `${prefix}(empty)`
}
