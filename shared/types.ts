import { z } from 'zod';

// =============================================================================
// Session State
// =============================================================================

export type SessionState =
  | 'idle'
  | 'working'
  | 'waiting_input'
  | 'waiting_permission'
  | 'disconnected'
  | 'lost';

// =============================================================================
// Entities
// =============================================================================

export interface User {
  id: string;
  username: string;
  passwordHash: string;
  createdAt: string;
}

export interface Session {
  id: string;
  name: string;
  createdAt: string;
  lastAccessedAt: string;
  state: SessionState;
  ownerId: string;
}


// =============================================================================
// API Response Types
// =============================================================================

export interface AuthResponse {
  token: string;
  user: {
    id: string;
    username: string;
  };
}

// Session theme colors
export type SessionTheme = 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'indigo' | 'purple' | 'pink';

/**
 * Leads every prompt the main receives through Even AI's custom agent, so the
 * main's Claude and the chat both know the words came from the glasses, not
 * from someone at a keyboard. The chat draws that turn as a card by this
 * marker, never by the shape of the words.
 */
export const EVEN_AI_MARKER = '[Even AI]';

export const AGENT_PROVIDERS = {
  claude: {
    id: 'claude',
    command: 'claude',
    resumeCommand: 'claude -r',
    labelKey: 'session.agentProvider.claude',
    install: { command: 'curl -fsSL https://claude.ai/install.sh | bash', url: 'https://docs.anthropic.com/en/docs/claude-code/setup' },
    displayName: 'Claude',
    processPatterns: [/(?:^|\/)claude(?:\s|$)/, /\/claude\/versions\//],
    supportsConversationMetadata: true,
  },
  codex: {
    id: 'codex',
    command: 'codex',
    resumeCommand: 'codex resume',
    labelKey: 'session.agentProvider.codex',
    install: { command: 'npm install -g @openai/codex', url: 'https://github.com/openai/codex' },
    displayName: 'Codex',
    processPatterns: [/(?:^|\/)codex(?:\s|$)/, /\/@openai\/codex\//],
    supportsConversationMetadata: false,
  },
  grok: {
    id: 'grok',
    command: 'grok',
    resumeCommand: 'grok --resume',
    labelKey: 'session.agentProvider.grok',
    install: { command: 'curl -fsSL https://x.ai/cli/install.sh | bash', url: 'https://docs.x.ai/build/overview' },
    displayName: 'Grok',
    processPatterns: [/(?:^|\/)grok(?:\s|$)/],
    supportsConversationMetadata: false,
  },
  opencode: {
    id: 'opencode',
    command: 'opencode',
    resumeCommand: 'opencode --session',
    labelKey: 'session.agentProvider.opencode',
    install: { command: 'curl -fsSL https://opencode.ai/install | bash', url: 'https://opencode.ai/docs' },
    displayName: 'OpenCode',
    processPatterns: [/(?:^|\/)opencode(?:\s|$)/],
    supportsConversationMetadata: false,
  },
  pi: {
    id: 'pi',
    command: 'pi',
    // `--session` takes a session file, a full id or a partial one; `--session-id`
    // would create the session when it is missing, which a resume must not.
    resumeCommand: 'pi --session',
    labelKey: 'session.agentProvider.pi',
    // The `@mariozechner` package is deprecated in favour of this one.
    install: { command: 'npm install -g @earendil-works/pi-coding-agent', url: 'https://github.com/earendil-works/pi' },
    displayName: 'pi',
    // Two letters, so the boundary on both sides is what keeps `pip` and
    // `/usr/lib/pipewire` out of it.
    processPatterns: [/(?:^|\/)pi(?:\s|$)/],
    supportsConversationMetadata: false,
  },
  hermes: {
    id: 'hermes',
    command: 'hermes',
    resumeCommand: 'hermes --resume',
    labelKey: 'session.agentProvider.hermes',
    install: { command: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash', url: 'https://hermes-agent.nousresearch.com/docs/getting-started/installation' },
    displayName: 'Hermes',
    // The `hermes` launcher execs a bundled Python whose argv is an inline
    // script naming the install directory, not `hermes`.
    processPatterns: [/(?:^|\/)hermes(?:\s|$)/, /\/\.hermes\/hermes-agent\b/],
    supportsConversationMetadata: false,
  },
  sakana: {
    id: 'sakana',
    command: 'sakana',
    // Finds a session of the directory it runs in, so a resume starts there.
    resumeCommand: 'sakana resume',
    labelKey: 'session.agentProvider.sakana',
    install: { command: 'curl -fsSL https://dl.code.sakana.ai/cli/install.sh | sh', url: 'https://console.sakana.ai/get-started' },
    displayName: 'Sakana Code',
    processPatterns: [/(?:^|\/)sakana(?:\s|$)/],
    supportsConversationMetadata: false,
  },
  antigravity: {
    id: 'antigravity',
    command: 'agy',
    resumeCommand: 'agy --conversation',
    labelKey: 'session.agentProvider.antigravity',
    install: { command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', url: 'https://antigravity.google/docs/cli' },
    displayName: 'Antigravity CLI',
    processPatterns: [/(?:^|\/)agy(?:\s|$)/],
    supportsConversationMetadata: false,
  },
} as const;

export type AgentProvider = keyof typeof AGENT_PROVIDERS;
export const AGENT_PROVIDER_IDS = Object.keys(AGENT_PROVIDERS) as [AgentProvider, ...AgentProvider[]];
export const DEFAULT_AGENT_PROVIDER: AgentProvider = 'claude';

/**
 * What a create request names instead of an agent to open a shell and start
 * nothing in it. Kept out of `AGENT_PROVIDERS`, whose every entry is taken to
 * have a command, a conversation and a usage store. A value of `agent` rather
 * than a field of its own, because a server that predates it refuses the value
 * and would drop the field and start the default agent.
 */
export const PLAIN_SHELL = 'shell';
export type SessionLaunch = AgentProvider | typeof PLAIN_SHELL;

/**
 * Which agents a server can start: their command found on the PATH of the
 * shell herdr opens a pane with. An agent absent from the map is unknown
 * (the check failed, or the server predates it), not missing.
 */
export interface AgentAvailabilityResponse {
  agents: Partial<Record<AgentProvider, { installed: boolean }>>;
}

export function isAgentProvider(value: string): value is AgentProvider {
  return value in AGENT_PROVIDERS;
}

export function detectAgentProviderFromArgs(args: string): AgentProvider | undefined {
  for (const agent of Object.values(AGENT_PROVIDERS)) {
    if (agent.processPatterns.some(pattern => pattern.test(args))) {
      return agent.id;
    }
  }
  return undefined;
}

export function agentSupportsConversationMetadata(agent: string | undefined): boolean {
  return !!agent && isAgentProvider(agent) && AGENT_PROVIDERS[agent].supportsConversationMetadata;
}

/**
 * Thread-based agents (everything except Claude): their conversation and
 * identity come from the agent's own session store, keyed by `agentSessionId`,
 * and the conversation is read via HTTP polling instead of the Claude
 * WebSocket stream. Returns the provider id, or undefined for Claude /
 * unknown commands — so it doubles as both a predicate and a narrowing cast.
 */
export function threadAgentOf(agent: string | undefined): AgentProvider | undefined {
  if (!agent || !isAgentProvider(agent)) return undefined;
  return AGENT_PROVIDERS[agent].supportsConversationMetadata ? undefined : agent;
}

/** Human-readable provider name; unknown/undefined falls back to Claude. */
export function agentDisplayName(agent: string | undefined): string {
  return agent && isAgentProvider(agent)
    ? AGENT_PROVIDERS[agent].displayName
    : AGENT_PROVIDERS.claude.displayName;
}

export function agentResumeCommand(agent: AgentProvider, sessionId?: string): string {
  const base = AGENT_PROVIDERS[agent].resumeCommand;
  if (!sessionId) return base;
  // The command is typed into an interactive shell over the pane's control stream, so the
  // session id is single-quoted to guarantee it cannot break out of the
  // argument — defense-in-depth on top of SessionIdSchema at the routes.
  const quoted = `'${sessionId.replace(/'/g, `'\\''`)}'`;
  return `${base} ${quoted}`;
}

export interface SessionResponse {
  id: string;
  name: string;
  /** Immutable identity of this live session instance. A session name can be
   *  deleted and reused; clients use this value to discard the old terminal. */
  instanceId?: string;
  createdAt: string;
  lastAccessedAt: string;
  state: SessionState;
  currentPath?: string;
  agent?: AgentProvider;
  theme?: SessionTheme;
  /** Legacy: servers before the rename write-through stored a display title of
   *  their own. Current servers never set it — the name (herdr workspace
   *  label) is the title — but a peer on an older version still might. */
  customTitle?: string;
  /**
   * Words this session's speech is made of, leading the vocabulary bias sent
   * with its transcriptions. Absent when it has none of its own.
   */
  sttPrompt?: string;
}

export interface SessionListResponse {
  sessions: SessionResponse[];
}

/** One tab of a workspace (herdr workspace > tab > pane). Surfaced so the UI
 *  can list a multi-tab workspace's tabs and switch between them. */
export interface WindowInfo {
  /** herdr tab id (e.g. "w1:t2"); echoed back to select/close the tab. */
  id: string;
  /** Display label — herdr's tab number by default, or a custom rename. */
  label: string;
  blockCount: number;
  active: boolean;
}

export interface ErrorResponse {
  error: string;
  code?: string;
}

// =============================================================================
// Validation Schemas
// =============================================================================

// Simple password-only login (for server password auth)
export const LoginSchema = z.object({
  password: z.string().min(1),
});


// Pane ID validation (e.g., "%0", "%1", "%A").
//
// NOT digits only: a pane id is herdr's own pane token behind a `%`, and that
// token is base36 — the tenth pane of a workspace is `pA`, not `p10`. While
// this was `/^%\d+$/` every pane past the ninth was rejected at the boundary
// and dropped by toTmuxPaneId, so splitting a busy workspace created a pane in
// herdr that no layout, viewport or input path could ever address.
// A Rex block id is the pane id as Rex gives it.
export const PANE_ID_PATTERN = /^(%[0-9A-Za-z]+|block:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const PaneIdSchema = z.string().regex(PANE_ID_PATTERN, 'Invalid pane ID');

/** A Rex session's id, the only address a move takes: a label can name two. */
export const RexSessionIdSchema = z.string().regex(/^session:[0-9a-f-]{36}$/, 'Invalid session id');

const NewSessionSchema = z.object({ name: z.string().trim().min(1).max(100) });

// herdr tab id validation (e.g. "w1:t2", "w1W:t3"). Server-provided and echoed
// back by the client to select/close a tab; bounded to the herdr id shape.
// The part after `t` is base-36 like a pane's, not a decimal count: herdr hands
// out `w7T:tD`, and a digits-only pattern rejects every such tab at the boundary.
export const TabIdSchema = z
  .string()
  .regex(/^([A-Za-z0-9]+:t[0-9A-Za-z]+|window:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/, 'Invalid tab ID');

// Agent session id validation. Claude/Codex session ids are UUID-like; this
// also bounds them to shell-safe characters because the id is typed into an
// interactive shell via `claude -r <id>` / `codex resume <id>`.
/**
 * Where a block goes. `blockId` with a side is beside that block, or trades
 * places with it (`swap`); `windowId` is along an edge of everything in that
 * window; neither is a window of its own, before `beforeWindowId` or last. No
 * `sessionId` means the session it is in.
 */
export const BlockMoveTargetSchema = z
  .object({
    sessionId: RexSessionIdSchema.optional(),
    newSession: NewSessionSchema.optional(),
    windowId: TabIdSchema.optional(),
    blockId: PaneIdSchema.optional(),
    side: z.enum(['left', 'right', 'top', 'bottom', 'swap']).optional(),
    beforeWindowId: TabIdSchema.nullable().optional(),
  })
  .refine((t) => !t.newSession || !(t.sessionId || t.windowId || t.blockId || t.beforeWindowId), 'a new session has nothing to be placed beside')
  .refine((t) => !(t.windowId && t.blockId), 'name a window or a block, not both')
  .refine((t) => t.side !== 'swap' || t.blockId, 'a swap needs a block');
export type BlockMoveTarget = z.infer<typeof BlockMoveTargetSchema>;

/** Where a whole window goes: another place in its session, or another session. */
export const WindowMoveTargetSchema = z
  .object({
    sessionId: RexSessionIdSchema.optional(),
    newSession: NewSessionSchema.optional(),
    beforeWindowId: TabIdSchema.nullable().optional(),
  })
  .refine((t) => !t.newSession || !(t.sessionId || t.beforeWindowId), 'a new session has nothing to be placed beside');
export type WindowMoveTarget = z.infer<typeof WindowMoveTargetSchema>;

/** How long a move can be taken back, and an emptied session is kept for it. */
export const MOVE_UNDO_MS = 60_000;

export interface BlockMoveResult {
  /** Names the move for `.../moves/:moveId/undo`, for `undoMs`. */
  moveId: string;
  undoMs: number;
  /** Where it is now. */
  sessionId: string;
  windowId: string;
  blockIds: string[];
  /** Whether that window is the one its session shows. */
  shown: boolean;
  /** The session it left has nothing in it, and closes when the undo ends. */
  emptied: boolean;
}

export type MoveErrorCode =
  | 'main'
  | 'same_place'
  | 'block_gone'
  | 'destination_gone'
  | 'expired'
  | 'superseded'
  | 'failed';

export const SessionIdSchema = z.string().regex(/^[A-Za-z0-9._-]+$/, 'Invalid session id');

/**
 * Why a pane with an agent in it has no agent session id, when hrdle knows.
 * `hermes-not-configured`: Hermes is not told to record the pane (the
 * dashboard's integration button does that). `hermes-predates-setup`: it is,
 * but this session started before that, or was resumed from another pane.
 * `hermes-unsupported`: this Hermes does not store what the binding reads.
 */
export type AgentSessionMissing = 'hermes-not-configured' | 'hermes-predates-setup' | 'hermes-unsupported';

export interface BlockInfo {
  blockId: string;          // "%0", "%1"
  currentCommand?: string;
  currentPath?: string;
  /** Agent provider reported by herdr for this pane. */
  agent?: AgentProvider;
  /** Native agent session id reported by the pane's herdr integration. */
  agentSessionId?: string;
  /** Set only when `agentSessionId` is absent and the reason is known. */
  agentSessionMissing?: AgentSessionMissing;
  agentName?: string;      // Team agent name from --agent-name process arg
  agentColor?: string;     // Team agent color from --agent-color process arg
  /**
   * The program on this pane that reports its state (OSC 7501) without being an
   * agent hrdle knows, by the name it gives itself. Its state is in
   * `indicatorState` and `unseen`; `agent` stays absent, because there is no
   * transcript, prompt or question to read. Absent once the program exits.
   */
  program?: string;
  isActive: boolean;
  /** Tab this pane belongs to. `panes` spans every tab of the workspace, so a
   *  consumer describing the terminal — which renders one tab — filters on
   *  this against the session's `activeWindowId`. */
  windowId?: string;
  /**
   * Where this pane sits in its window, as fractions of the window. Present
   * only when the window is split, so its presence says that another pane is on
   * screen beside this one.
   */
  area?: BlockArea;
  /**
   * Name the user gave this pane with `herdr pane rename`.
   *
   * Absent until they set one, so anything showing it needs a fallback — the
   * pane id is what a pane is called before it is called anything else. herdr
   * owns this; hrdle only relays it, so renaming from either side agrees.
   */
  label?: string;
  indicatorState?: IndicatorState;
  /**
   * The agent here finished a turn that nobody has looked at yet, on any
   * device. The agent's `done` says it finished; whether it was seen since is
   * the server's to know (`services/seen-state.ts`). `indicatorState` is
   * `completed` either way.
   */
  unseen?: boolean;
  /**
   * When this pane entered the state it is in (ISO).
   *
   * Absent when nobody saw it happen: the server dates a state from the poll
   * that first noticed the change, so a pane already working when the server
   * started has no time until it next changes. A pane that had already
   * finished is dated from its transcript's last write instead.
   */
  statusSince?: string;
  /**
   * Background work the agent reports for itself, in its own words
   * (`"1 shell"`, `"1 monitor"`). Claude Code only; absent when there is none.
   */
  background?: string[];
  /**
   * The tool call this pane is on, while it is on one.
   *
   * The session-level field of the same name is read from the workspace's
   * primary agent. A workspace running two agents has two answers, and a
   * screen showing one of them for both is reporting the wrong pane's work.
   */
  activity?: { tool: string; target?: string };
  /**
   * This pane's Remote Control bridge session id, for the "Open in Claude app"
   * link. Same reason as `activity`: the session-level field belongs to the
   * workspace's primary agent, so in a workspace with two Claude panes it
   * addresses one of them, and a button drawn per pane from it opens that one
   * from every pane. Absent for a pane whose Claude has Remote Control off,
   * whatever its neighbours have.
   */
  bridgeSessionId?: string;
  pid?: number;            // shell/subprocess PID of the pane's foreground group
  /** Per-pane agent metrics (model / context% / memory). Populated only for
   *  agent panes of a multi-pane/multi-tab workspace, where a single
   *  workspace-level summary would be ambiguous; simple single-pane workspaces
   *  keep the summary on the card header instead. */
  metrics?: SessionMetrics;
  /** Per-pane Claude recap (away summary), same multi-workspace-only rule as
   *  `metrics` — the header recap is hidden and each Claude pane shows its own. */
  recap?: string;
  recapAt?: string;
  /**
   * The last thing Claude said here, as plain text. `recap` is written only
   * once the person has been away; another agent's `recap` is already its last
   * message, so this is absent for it.
   */
  reply?: { text: string; at?: string };
  /** What a blocked agent says it is waiting for, in its own one line. */
  asking?: string;
}

/** A rectangle inside a window; each value is 0 to 1. */
export interface BlockArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SessionMetrics {
  contextTokens?: number;              // current context window size (last assistant message sum)
  contextMaxTokens?: number;           // model-specific max (from Anthropic /v1/models)
  contextPercent?: number;             // 0-100
  totalInputTokens?: number;           // cumulative uncached input tokens
  totalCacheCreationTokens?: number;   // cumulative cache creation tokens
  totalCacheReadTokens?: number;       // cumulative cache read tokens
  totalOutputTokens?: number;          // cumulative output tokens
  totalTokens?: number;                // effective usage: input + cache_creation + output (cache_read excluded)
  memoryRssBytes?: number;             // total RSS across session's panes
  model?: string;                      // latest model id used by the agent (e.g. "claude-opus-4-8", "gpt-5.6-sol")
}

// Session names become herdr workspace labels. Keep them in the same
// alphabet as SessionIdSchema so a label stays safe to use wherever a
// session id appears (URLs, logs, RPC params) without escaping.
export const CreateSessionSchema = z.object({
  // The name is the herdr workspace label, not the session id (that is the
  // workspace_id), so it takes what a rename takes: the labels people and
  // agents actually write are Japanese, spaced and dashed. Control characters
  // stay out because a label is drawn on terminals and the glasses.
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
    .regex(/^[^\u0000-\u001f\u007f]+$/, 'Session name must not contain control characters')
    .optional(),
  workingDir: z.string().optional(),
  initialPrompt: z.string().min(1).optional(),
  /** Answer only once the agent accepts input (and the initial prompt, if any, is sent). */
  wait: z.boolean().optional(),
  agent: z.enum([...AGENT_PROVIDER_IDS, PLAIN_SHELL]).optional().default(DEFAULT_AGENT_PROVIDER),
}).refine((b) => b.agent !== PLAIN_SHELL || b.initialPrompt === undefined, {
  // Typed into a shell, a prompt runs as a command.
  message: 'a plain shell takes no initial prompt',
  path: ['initialPrompt'],
});

/**
 * How the agent of a just-created workspace came up, carried on the create
 * response. The workspace exists whatever this says.
 */
export interface AgentLaunchReport {
  agentName?: string;
  agentReady?: boolean;
  agentError?: { code: string; message: string };
  promptSent?: boolean;
}

export const ResizeTerminalSchema = z.object({
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(200),
});


// Type inference from schemas
export type LoginInput = z.infer<typeof LoginSchema>;
export type CreateSessionInput = z.infer<typeof CreateSessionSchema>;
export type ResizeTerminalInput = z.infer<typeof ResizeTerminalSchema>;

// =============================================================================
// Peer (multi-server) Types
// =============================================================================

// "self" is a pseudo URL meaning the hub itself; the frontend resolves it to window.origin
export const SELF_PEER_URL = 'self' as const;
export const LOCAL_PEER_ID = 'local' as const;

/** Compare peer ids treating unset / 'local' as the same (the local Hub).
 *  Session ids are herdr workspace labels and can collide across peers, so
 *  any session lookup by id must also match on the owning peer. */
export function samePeerId(a?: string | null, b?: string | null): boolean {
  return (a ?? LOCAL_PEER_ID) === (b ?? LOCAL_PEER_ID);
}

export type PeerStatus = 'online' | 'offline' | 'unauthorized' | 'unknown';

export interface Peer {
  id: string;          // 'local' or 'p_xxxx'
  nickname: string;    // Display name (emoji allowed)
  url: string;         // 'self' or 'https://host:port'
  color: string;       // '#RRGGBB' badge color
  order: number;       // Display order
}

// Peer info handed to the client (includes wsToken)
export interface PeerClientView extends Peer {
  wsToken?: string;      // Bearer token for connecting a WS straight to the peer (not needed for self)
  status: PeerStatus;
  lastSeenAt?: string;   // ISO8601
  latencyMs?: number;    // Latency measured by the most recent verify
  errorMessage?: string; // Why it is unauthorized, offline, ...
}

export interface PeerListResponse {
  peers: PeerClientView[];
}

// An entry of the merged session list. The peer fields live directly on ExtendedSessionResponse
export type PeerSession = ExtendedSessionResponse & { peerId: string };

export interface PeerSessionsResponse {
  sessions: PeerSession[];
  // Per-peer errors, so one peer being down still lets the rest render
  errors?: { peerId: string; message: string }[];
}

export interface DiscoveredPeer {
  /** Short host name as Tailscale reports it */
  displayName: string;
  /** Tailscale MagicDNS name */
  hostname: string;
  /** Discovered URL (default port) */
  url: string;
  /** hrdle version */
  version?: string;
  /** Whether it is already registered in peers.json */
  alreadyRegistered: boolean;
  /** Its nickname, when already registered */
  registeredAs?: string;
}

export interface PeerDiscoverResponse {
  discovered: DiscoveredPeer[];
}

export const PeerCreateSchema = z.object({
  nickname: z.string().min(1).max(64),
  // Must be https. The backend additionally rejects loopback/link-local/
  // private hosts at fetch time to block SSRF (Tailscale ranges stay allowed).
  url: z.url().refine(
    (u) => {
      try {
        return new URL(u).protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'A peer URL must be https' },
  ),
  // When the peer has auth disabled (no password set) the client need not send
  // one: loginToPeer reads 400 as "auth disabled" and returns an empty token
  password: z.string().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

export const PeerUpdateSchema = z.object({
  nickname: z.string().min(1).max(64).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  password: z.string().min(1).optional(),  // For re-authentication
});

export const PeerOrderSchema = z.object({
  order: z.array(z.string()),  // Array of peer ids
});

// Cross-peer session display order. Each entry is `${peerId}:${sessionId}`.
export const CrossPeerSessionOrderSchema = z.object({
  order: z.array(z.string()),
});

export type PeerCreateInput = z.infer<typeof PeerCreateSchema>;
export type PeerUpdateInput = z.infer<typeof PeerUpdateSchema>;
export type PeerOrderInput = z.infer<typeof PeerOrderSchema>;
export type CrossPeerSessionOrderInput = z.infer<typeof CrossPeerSessionOrderSchema>;

// =============================================================================
// File Viewer Types
// =============================================================================

export type FileType = 'file' | 'directory' | 'symlink';

export interface FileInfo {
  name: string;
  path: string;
  type: FileType;
  size: number;
  modifiedAt: string;
  isHidden: boolean;
  extension?: string;
}

export interface FileContent {
  path: string;
  content: string;
  encoding: 'utf-8' | 'base64';
  mimeType: string;
  size: number;
  truncated: boolean;
  /** sha256 of the whole file, for a text file read in full. A save sends it
   *  back, and a file that no longer hashes to it was changed by someone else
   *  in the meantime. */
  hash?: string;
}

export interface FileChange {
  path: string;
  toolName: 'Write' | 'Edit';
  timestamp: string;
  oldContent?: string;
  newContent?: string;
}

export interface FileListResponse {
  path: string;
  files: FileInfo[];
  parentPath: string | null;
}

export interface FileReadResponse {
  file: FileContent;
}

export interface FileChangesResponse {
  sessionId: string;
  changes: FileChange[];
}

// Git diff types
export type GitChangeStatus = 'M' | 'A' | 'D' | 'R' | '??' | 'U';

export interface GitFileChange {
  path: string;
  status: GitChangeStatus;
  staged: boolean;
}

export interface GitChangesResponse {
  workingDir: string;
  changes: GitFileChange[];
  branch: string;
}

export interface GitDiffResponse {
  diff: string;
  path: string;
}

// =============================================================================
// Dashboard Types
// =============================================================================

export type IndicatorState = 'processing' | 'waiting_input' | 'idle' | 'completed';

export interface LimitRange {
  min: number;
  max: number;
}

export interface CycleLimitInfo {
  used: number;
  limit: LimitRange;
  percentage: number;
  resetTime?: string;
  isStale?: boolean; // Data is older than expected cycle
}

export interface LimitsInfo {
  plan: string;
  cycle5h: CycleLimitInfo;
  weeklyOpus: CycleLimitInfo;
  weeklySonnet: CycleLimitInfo;
}

export interface DailyActivity {
  date: string;
  messageCount: number;
  sessionCount: number;
  tokensIn: number;
  tokensOut: number;
}

export interface ModelUsage {
  model: string;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCacheRead: number;
  totalCacheWrite: number;
}

// Usage limits from Anthropic API
export interface UsageCycleInfo {
  utilization: number;
  /** Null while no cycle is running: Anthropic reports none once the account has been idle past the window. */
  resetsAt: string | null;
  timeRemaining: string;
  estimatedHitTime?: string; // When limit will be hit at current rate
  status?: 'safe' | 'warning' | 'danger' | 'exceeded'; // Overall status
  statusMessage?: string; // Human-readable prediction message
}

/**
 * A usage limit that applies to a subset of usage rather than the whole plan —
 * currently a single model (e.g. "Fable"). Read from the `limits[]` array of
 * Anthropic's OAuth usage response, where entries with a non-null `scope` are
 * the scoped ones; entries without a scope are the overall cycles already
 * carried by `fiveHour` / `sevenDay`.
 *
 * These matter because the overall cycle can read as comfortable while a
 * scoped limit is already exhausted, which is invisible on a chart that only
 * plots the overall number.
 */
export interface UsageScopedLimit {
  /** `${group}:${name}` — stable identity for history snapshots. */
  key: string;
  /** What the limit is scoped to, e.g. "Fable". */
  name: string;
  /** Which cycle this shares an axis with. */
  group: 'session' | 'weekly';
  utilization: number;
  resetsAt: string;
  /** True when this limit is the one currently constraining usage. */
  isActive: boolean;
  /** Anthropic's own severity verdict, e.g. 'normal' | 'critical'. */
  severity?: string;
}

export interface UsageLimits {
  fiveHour: UsageCycleInfo;
  sevenDay: UsageCycleInfo;
  /** Per-model limits; empty when the API reports none. */
  scopedLimits?: UsageScopedLimit[];
}

// Usage limits derived from Codex rollouts (rate_limits in token_count events).
// Free plan only includes the 7-day window; paid plans may include both.
export interface CodexUsageLimits {
  fiveHour?: UsageCycleInfo;
  sevenDay?: UsageCycleInfo;
  planType?: string;
  capturedAt?: string; // timestamp of the rollout event the limits were read from
  /**
   * True when Codex's most recent rate_limits event reports a non-null
   * `rate_limit_reached_type`. Cycle data may be from an earlier in-cycle
   * measurement when the latest event omits its windows.
   */
  rateLimitExceeded?: boolean;
}

/**
 * Token consumption of an agent that exposes no rate-limit windows locally
 * (Grok, OpenCode, pi, Hermes), so the dashboard shows totals aggregated from its
 * own session data instead of cycle utilization bars.
 *
 * Where `costUsd` comes from differs per agent and is the dashboard's to say:
 * OpenCode's and pi's are the figure the agent recorded for each turn, Grok
 * has none. Absent always
 * means unknown, never free - a free model records a genuine 0.
 */
export interface AgentUsageWindow {
  /** Turns (Hermes: model requests) in the window. */
  turns: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  /** Absent for an agent that does not record it. */
  cacheReadTokens?: number;
  /** Absent for an agent that does not record it. Already inside `outputTokens`. */
  reasoningTokens?: number;
  costUsd?: number;
}

export interface AgentUsageModelTotal {
  /** Model id as the agent recorded it. */
  model: string;
  totalTokens: number;
  /** Spend for this model over the 7-day window, USD. */
  costUsd?: number;
}

export interface AgentUsageSummary {
  last24h: AgentUsageWindow;
  last7d: AgentUsageWindow;
  /** Per-model totals over the 7-day window, largest first. */
  models: AgentUsageModelTotal[];
  /** Sessions with turns in the 7-day window. */
  sessions7d: number;
  /** ISO timestamp of the most recent turn seen. */
  lastTurnAt?: string;
  /** Grok only: 'Free' when the latest turn ran on a `*-free` model id. */
  planType?: string;
}

/**
 * Groq's remaining transcription quota, as reported by `x-ratelimit-*` headers
 * on the last transcription this server made. Not polled - Groq has no usage
 * endpoint, so asking would itself spend a request.
 */
export interface GroqSttRateLimit {
  /** The model the reading was taken against. Groq limits each model on its
   *  own, so a reading of one says nothing about another. */
  model?: string;
  /** Requests allowed per day, and how many of them are left. */
  limitRequests?: number;
  remainingRequests?: number;
  /** Audio seconds allowed per hour, and how many are left. */
  limitAudioSeconds?: number;
  remainingAudioSeconds?: number;
  /** Time until each bucket is full again, as Groq words it (`1m26.4s`). */
  resetRequests?: string;
  resetAudioSeconds?: string;
  observedAt: string;
}

/**
 * The transcription models Groq offers, verified against its `/models`
 * endpoint on 2026-08-09. Shared so the dashboard and the glasses app offer
 * the same set the server will accept.
 */
export const STT_MODELS = ['whisper-large-v3-turbo', 'whisper-large-v3'] as const;
export type SttModel = (typeof STT_MODELS)[number];

/** Groq's limits for one model on one plan. */
export interface GroqSttLimits {
  requestsPerMinute: number;
  requestsPerDay: number;
  audioSecondsPerHour: number;
  audioSecondsPerDay: number;
}

/**
 * Groq's free-tier limits, from https://console.groq.com/docs/rate-limits as
 * read on 2026-12-18. What the dashboard shows until a response's headers say
 * otherwise; a paid plan's headers replace them.
 */
export const GROQ_FREE_TIER_LIMITS: Record<SttModel, GroqSttLimits> = {
  'whisper-large-v3': {
    requestsPerMinute: 10,
    requestsPerDay: 100,
    audioSecondsPerHour: 1800,
    audioSecondsPerDay: 7200,
  },
  'whisper-large-v3-turbo': {
    requestsPerMinute: 10,
    requestsPerDay: 100,
    audioSecondsPerHour: 1800,
    audioSecondsPerDay: 7200,
  },
};

/** Where speech can be sent: Groq, an endpoint of the person's own, or the engine installed on this machine. */
export const STT_PROVIDERS = ['groq', 'custom', 'local'] as const;
export type SttProvider = (typeof STT_PROVIDERS)[number];

/** `GET /api/glasses/local-stt`: the engine this server can run itself. */
export interface LocalSttStatus {
  /** False where the engine has no build for this machine; nothing else is set then. */
  supported: boolean;
  installed: boolean;
  label?: string;
  /** Language codes it recognizes; speech in another is refused. */
  languages?: string[];
  downloadBytes?: number;
  installedBytes?: number;
  memoryBytes?: number;
  installing?: { receivedBytes: number; totalBytes: number };
  /** Why the last install did not finish. */
  error?: 'download' | 'corrupt' | 'no-space' | 'cannot-run' | 'failed';
}

export interface SttUsageWindow {
  requests: number;
  /** Requests that failed. Counted within `requests`, not on top of it. */
  failures: number;
  audioSeconds: number;
  /**
   * Estimated at the list price per hour of audio, never a billed figure.
   *
   * **Absent when the model in use has no price here** - never zero, which
   * would read as free. Only the model this ran on before the setting existed
   * has a rate written down; inventing one for the other would put a number on
   * the dashboard that nobody checked.
   */
  costUsd?: number;
}

export interface SttUsageDay extends SttUsageWindow {
  date: string; // local YYYY-MM-DD
  /**
   * False when this server was not running for any of the day. Distinct from
   * an observed day with no speech - one is "you said nothing", the other is
   * "nobody was listening".
   */
  observed: boolean;
}

/**
 * Groq speech-to-text consumption by the glasses (`POST /api/glasses/stt`).
 *
 * Recorded as requests happen rather than aggregated from logs: unlike the
 * agents, Groq leaves nothing on this host to re-read afterwards.
 */
export interface SttUsageSummary {
  /** The transcription model these figures were priced and spent against. */
  model: string;
  /** Display name of the target speech goes to right now (`Groq`, or the
   *  custom endpoint's host). */
  provider: string;
  /** The model actually sent to that target. Differs from `model` only when a
   *  custom endpoint names its own. */
  providerModel: string;
  /** Whether the primary is unreachable and the fallback is standing in. A
   *  silent switch onto the billed target otherwise surfaces on the invoice. */
  primaryDown: boolean;
  /** Whether `provider` spends billed quota. The local engine standing in for
   *  Groq does not, and the card must not call it billed. */
  providerBilled: boolean;
  /** Groq's free-tier limits for `model`; absent for a model not in the table. */
  freeTier?: GroqSttLimits;
  /** When the fallback last carried a transcription (ISO); unset if never. */
  lastFallbackAt?: string;
  today: SttUsageWindow;
  last7d: SttUsageWindow;
  /** Local calendar days, oldest first, today last. Contiguous. */
  daily: SttUsageDay[];
  rateLimit?: GroqSttRateLimit;
}

/**
 * The G2 glasses' battery, as the glasses app last reported it to this server.
 *
 * The level is a percentage and nothing more: the SDK reports no capacity. A
 * missing `level` means unknown (no app connected, the glasses not linked to
 * the phone, or nothing reported yet) and must never be drawn as 0%.
 */
export interface GlassesBatteryStatus {
  /** 0-100 while a connected app is reporting linked glasses; absent otherwise. */
  level?: number;
  /** Present only beside `level`, and only when the host sent it. */
  charging?: boolean;
  /** When the current reading arrived (ISO). */
  updatedAt?: string;
  /** The last reading this server received, kept across disconnects and
   *  restarts so "unknown" can still say what it was and when. */
  lastKnown?: { level: number; charging?: boolean; at: string };
  /** The glasses app has a socket open here from a device. With no `level`,
   *  this tells the app being closed from the glasses being unlinked. */
  appConnected?: boolean;
  /** Readings of the last week, oldest first, one per change. A `null` level
   *  is a break: from there until the next reading nothing was measured. */
  history?: GlassesBatterySample[];
}

export interface GlassesBatterySample {
  /** Epoch ms. */
  at: number;
  level: number | null;
  charging?: true;
}

// Usage history snapshot for line chart
export interface UsageSnapshot {
  timestamp: string; // ISO 8601
  fiveHour: { utilization: number; resetsAt: string };
  sevenDay: { utilization: number; resetsAt: string };
  /**
   * Per-model utilization keyed by `UsageScopedLimit.key`. Absent on snapshots
   * written before scoped limits were tracked, so readers must treat a missing
   * key as "no sample" rather than 0%.
   */
  scoped?: Record<string, { utilization: number; resetsAt: string }>;
}

export interface UsageHistoryResponse {
  snapshots: UsageSnapshot[];
}

export interface SystemMetricsSnapshot {
  timestamp: number;
  cpuPercent: number;
  memUsedPercent: number;
  memUsedMB: number;
  memTotalMB: number;
  swapUsedMB: number;
  swapTotalMB: number;
}

export interface SystemMetrics {
  current: SystemMetricsSnapshot;
  history: SystemMetricsSnapshot[];
  loadAvg: [number, number, number]; // 1, 5, 15 min
  cpuCount: number;
}

export type UsageLimitsErrorReason =
  | 'no-credentials'
  | 'rate-limited'
  | 'unauthorized'
  | 'fetch-failed'
  | 'unknown';

export interface UsageLimitsStatus {
  errorReason?: UsageLimitsErrorReason;
  rateLimitedUntil?: string; // ISO 8601 — when backoff ends
  lastFetchAt?: string; // ISO 8601 — when the last attempt happened
  lastSuccessAt?: string; // ISO 8601 — when the value being served was fetched
  isStale?: boolean; // true when serving cached data while backing off
}

/**
 * An agent integration this machine is missing: what reports an agent's
 * conversation id to Rex, so without it the chat or a resume cannot find the
 * conversation. Reported only for an agent this machine can start.
 */
export interface AgentIntegrationIssue {
  agent: AgentProvider;
  target: string;
  state: 'missing';
  /** The command that fixes it, for a machine whose button is not here. */
  command?: string;
}

/**
 * Whether hrdle itself is current. Reported beside herdr's so the
 * dashboard answers "am I running the current thing?" for both halves of the
 * stack, rather than only warning once something is already inconsistent.
 */
export interface HrdleUpdateStatus {
  /** The running build. */
  currentVersion: string;
  /** Newest published release; absent when GitHub could not be reached. */
  latestVersion?: string;
  /** Absent (never false) when there is no `latestVersion` to compare against. */
  updateAvailable?: boolean;
  /**
   * The newer release starts a new release line, which the update timer does
   * not install: it waits for `hrdle update` run by hand.
   */
  manualUpdate?: boolean;
}

export interface RexVersionStatus {
  /** What the running server was started from. */
  serverVersion: string;
  /** The installed rex, when it is not the server's: installed but not yet running. */
  binaryVersion?: string;
  /** Newest on the server's channel; absent when it could not be read. */
  latestVersion?: string;
  /** Absent (never false) when there is no `latestVersion` to compare against. */
  updateAvailable?: boolean;
  /** A newer rex is installed than the server runs. */
  restartNeeded?: boolean;
  /** How rex was installed: by its installer for this account, as a system package, or as the Mac app. */
  install?: 'user' | 'package' | 'app' | 'other';
  /** This server can update and restart Rex itself. */
  canApply?: boolean;
}

/**
 * Whether this machine is ready for the release line that runs on Rex. Reported
 * while still on herdr, so Rex goes in before that release does.
 */
export interface RexReadiness {
  /** `rex` on a login shell's PATH, or Rex.app on macOS. */
  installed: boolean;
  /**
   * The server's socket exists, so a client finds a server without anyone
   * starting one.
   */
  serverReady?: boolean;
  /**
   * What to run on that machine, when a command fixes what is missing. Absent
   * for an installed Mac whose server is missing: opening the app fixes that.
   */
  command?: string;
  /** Where to get Rex, when a download rather than a command does it. */
  url?: string;
}

export interface DashboardResponse {
  limits: LimitsInfo | null; // Deprecated, kept for compatibility
  usageLimits: UsageLimits | null; // New: from Anthropic API
  usageLimitsStatus?: UsageLimitsStatus; // Error/state info for UI
  codexUsageLimits?: CodexUsageLimits | null; // From Codex rollouts
  grokUsage?: AgentUsageSummary | null; // From Grok updates.jsonl turn_completed records
  opencodeUsage?: AgentUsageSummary | null; // From OpenCode's assistant message rows
  piUsage?: AgentUsageSummary | null; // From the usage on pi's assistant messages
  hermesUsage?: AgentUsageSummary | null; // From Hermes's session_model_usage table
  sakanaUsage?: AgentUsageSummary | null; // From the token_usage records in Sakana Code's transcripts
  antigravityUsage?: AgentUsageSummary | null; // From the model responses in Antigravity CLI's transcripts
  // Groq speech-to-text spend by the glasses. Null until this server has made
  // a transcription; there is no history to read back from Groq.
  sttUsage?: SttUsageSummary | null;
  /** Absent unless the glasses app has connected to this server on a device. */
  glassesBattery?: GlassesBatteryStatus | null;
  usageHistory: UsageSnapshot[]; // Usage history for line chart
  dailyActivity: DailyActivity[];
  modelUsage: ModelUsage[];
  hourlyActivity?: Record<number, number>; // Phase 3: Hour (0-23) -> session count
  version?: string; // Hrdle version
  systemMetrics?: SystemMetrics; // System CPU/memory metrics
  diskUsage?: { total: number; used: number; available: number; mountpoint: string };
  connectedClients?: number;
  hrdleUpdate?: HrdleUpdateStatus;
  rexVersion?: RexVersionStatus;
  /** Absent when herdr could not be asked; empty when nothing needs doing. */
  integrations?: AgentIntegrationIssue[];
  /** What `cleanup-herdr --apply` would take back; absent when nothing is left. */
  herdrLeftovers?: string[];
  /** herdr's saved workspaces not yet made on Rex, and how to stop herdr first. Migration: goes with cleanup-herdr. */
  herdrToMigrate?: { workspaces: string[]; stopCommand: string };
  /** When this payload's slow parts were assembled. */
  generatedAt?: string;
  /**
   * The payload was served from cache past its freshness window while a rebuild
   * runs in the background. The client should re-fetch shortly to pick up the
   * refreshed numbers — see `useDashboard`.
   */
  stale?: boolean;
}

/**
 * `GET/PUT /api/main`. `available: false` is a server that does not offer the
 * main at all, and the settings screen shows nothing for it.
 */
export type MainSettingsResponse =
  | { available: false }
  | {
      available: true;
      enabled: boolean;
      /** As typed (`~/main`). */
      folder: string;
      defaultFolder: string;
      /** Fixed for now; shown, not chosen. */
      agent: 'claude';
      /** When it was last switched on. A device opens the main on its first load after this. */
      enabledAt?: string;
      workspaceId?: string;
    };

/** One space in the main's folder, as its list shows it. */
export interface SpaceSummary {
  /** Its folder name, and its URL: `/spaces/<name>/`. */
  name: string;
  /** From `space.json`; the name when it has none. */
  title: string;
  description?: string;
  /** The last change to any of its files, not to its data. */
  updatedAt: string;
  /** When its screenshot was saved; absent when it has none. Also its cache key. */
  screenshotAt?: string;
}

/** The spaces list as arranged: the list itself, and the ones taken off it. */
export interface SpacesResponse {
  spaces: SpaceSummary[];
  hidden: SpaceSummary[];
}

/**
 * A viewer in the main's folder (`viewers/<name>/`): a static page that draws
 * a file it is handed and nothing else. Read-only and with no server code;
 * its frame allows no request, which stops accidents rather than a viewer
 * written to leak.
 */
export interface ViewerSummary {
  /** Its folder name. */
  name: string;
  /** From `viewer.json`; the name when it has none. */
  title: string;
  description?: string;
  /** Lower case, without the dot: `md`, `csv`. */
  extensions: string[];
  /** `text/markdown`, or a whole family as `image/*`. */
  mimeTypes: string[];
}

export interface ViewersResponse {
  viewers: ViewerSummary[];
}

/** Where the app frames a viewer: a URL on the app's own origin. */
export interface ViewerOpenResponse {
  url: string;
}

/**
 * What the app posts to a viewer's page, once it has loaded and again each
 * time the file or the theme changes. Exactly one of `text` and `bytes`.
 */
export interface ViewerFileMessage {
  type: typeof VIEWER_FILE_MESSAGE;
  file: {
    name: string;
    path: string;
    mimeType: string;
    size: number;
    text?: string;
    bytes?: ArrayBuffer;
  };
  theme: {
    scheme: 'light' | 'dark';
    colors: { background: string; surface: string; text: string; muted: string; border: string; accent: string };
  };
}

export const VIEWER_FILE_MESSAGE = 'viewer:file';
/** A viewer that set up its listener late asks for the file again with this. */
export const VIEWER_READY_MESSAGE = 'viewer:ready';

export interface ExtendedSessionResponse extends SessionResponse {
  /** This workspace is the main: kept first in the list and shown under its own name. */
  main?: boolean;
  /** The main's latest reply as plain text, which its card leads with. Only on the main. */
  mainReply?: { text: string; at?: string };
  indicatorState?: IndicatorState;
  /** Some pane of this workspace is `unseen` (see `BlockInfo.unseen`). */
  unseen?: boolean;
  /**
   * What the agent is doing right now, while it is doing it.
   *
   * "Working" says only that the pane has not stopped, which from a phone is
   * indistinguishable from a screen that has frozen. The newest tool call
   * names the file being edited or the command being run. Present only while
   * the pane is processing.
   */
  activity?: { tool: string; target?: string };
  ccSessionId?: string;
  /**
   * Remote Control bridge session id (`session_…`) read from
   * `~/.claude/sessions/<pid>.json`. Present only while Remote Control is active
   * for this session. The frontend builds `https://claude.ai/code/<id>` from it
   * for the "Open in Claude app" link.
   */
  bridgeSessionId?: string;
  agentSessionId?: string;
  currentCommand?: string;
  ccSummary?: string;
  ccFirstPrompt?: string;
  ccRecap?: string;
  ccRecapAt?: string;
  /**
   * Where `ccRecap` came from, because the two sources are not the same kind
   * of thing and only one of them is worth a strip above the transcript.
   *
   * Claude writes a real away_summary: text that exists nowhere else and says
   * what happened while you were not looking. A thread agent has no such
   * concept, so its recap is a *copy of its latest assistant message* - useful
   * as one line of context on a workspace card, and on the conversation screen
   * the same words as the message directly beneath it.
   *
   * Kimi's was drawn on 79% of that session's conversation frames on
   * 2026-08-08 (Claude's, on the same day: 0%), taking two of the panel's eight
   * lines permanently to repeat what was already on screen.
   *
   * Absent means summary - an older server sending no kind at all is Claude's.
   */
  ccRecapKind?: 'summary' | 'last-message';
  waitingToolName?: string;
  blocks?: BlockInfo[];
  /** Windows of this session. Only present when it has more than one — a
   *  single-window session renders no window list. `blocks` reflects the active window. */
  windows?: WindowInfo[];
  activeWindowId?: string;
  messageCount?: number;
  gitBranch?: string;
  durationMinutes?: number;
  firstMessageId?: string;
  metrics?: SessionMetrics;
  // Multi-server: which peer owns this session. Set when it comes back from
  // `/api/peers/sessions`; unset in the usual single-peer (local only) setup.
  peerId?: string;
  peerNickname?: string;
  peerColor?: string;
}

// =============================================================================
// Session History Types
// =============================================================================

export interface HistorySession {
  sessionId: string;
  projectPath: string;
  projectName: string;
  /** Historical misnomer: the backend populates this from the LAST user message, not the first. Prefer `lastPrompt` once it is populated (V2). Will be marked `@deprecated` after the frontend reads `lastPrompt` with a `firstPrompt` fallback, and removed after V2 ships. */
  firstPrompt?: string;
  /** The most recent user message in the session, used as the preview when no recap exists. Replaces the misnamed `firstPrompt`. */
  lastPrompt?: string;
  summary?: string;
  /** Latest recap (auto `away_summary` or manual `/recap`), used as the preview when present. Claude-only; codex sessions leave this undefined. */
  recap?: string;
  /** ISO timestamp of the recap that produced `recap`. */
  recapAt?: string;
  modified: string;
  // Phase 2 additions
  startTime?: string;
  endTime?: string;
  durationMinutes?: number;
  messageCount?: number;
  gitBranch?: string;
  // For session matching with active sessions
  firstMessageUuid?: string;
  // Which agent produced this history entry. Drives the resume command
  // (`claude -r <id>` vs `codex resume <id>`) and the badge in the UI.
  agent?: AgentProvider;
  // Multi-server: which peer this history belongs to
  peerId?: string;
  peerNickname?: string;
  peerColor?: string;
}

export interface HistorySessionsResponse {
  sessions: HistorySession[];
}

// Multi-server: a history project (one directory under ~/.claude/projects/)
export interface PeerHistoryProject {
  dirName: string;
  projectPath: string;
  projectName: string;
  sessionCount: number;
  latestModified?: string;
  peerId: string;
  peerNickname?: string;
  peerColor?: string;
  /** Reserved for a future cwd-based grouping (resolves the `/` and `.` -> `-` encoding collision). Populated by the backend in a later PR; safe to ignore until then. */
  cwdKey?: string;
}

export interface PeerHistoryProjectsResponse {
  projects: PeerHistoryProject[];
  errors?: { peerId: string; message: string }[];
}

export interface ToolUseInfo {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultImage {
  mediaType: string;
  /** Base64. Absent once the image has been written out as `filename`. */
  data?: string;
  /** A file served from `/api/images` on the server the conversation is on. */
  filename?: string;
}

export interface ToolResultInfo {
  toolUseId: string;
  toolName?: string;
  output: string;
  images?: ToolResultImage[];
  isError?: boolean;
}

export interface ConversationMessage {
  /**
   * The transcript's own id for this message, where its format has one.
   *
   * Absent for a provider whose records are not individually identified, and
   * for anything the parser synthesised rather than read.
   */
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  /**
   * Written into the conversation by the agent's own harness rather than by
   * the person (a background task finishing, a Monitor event). Still a user
   * turn to the agent, so `role` stays `user`.
   */
  system?: boolean;
  /**
   * News hrdle used to send the main about other workspaces (`system` too). `content`
   * is its Markdown list, links included; the instructions to the main are
   * left out.
   */
  news?: boolean;
  /** The summary a compaction carries the conversation forward with. */
  summary?: boolean;
  /**
   * What a slash command printed, with its ANSI colors; `content` is the same
   * text without them. The person's turn in the transcript, but not words they
   * wrote.
   */
  commandOutput?: string;
  timestamp?: string;
  thinking?: string;
  toolUse?: ToolUseInfo[];
  toolResult?: ToolResultInfo[];
  /**
   * Images the person attached to their turn. `content` keeps the
   * `[Image #N]` placeholders that stand for them, for readers that show text
   * only.
   */
  images?: ToolResultImage[];
  /**
   * The directory the agent was in, on a turn that sends the person a file by
   * a relative path (Claude Code's `SendUserFile`).
   */
  cwd?: string;
}

/**
 * A part of a thread agent's conversation (`GET /api/conversations/:id` with
 * `page`, `since` or `before`). `cursor` names what the client then holds and
 * goes back as `since`. A server that does not know these parameters answers
 * with the whole conversation and no cursor.
 */
export type ConversationPart =
  | { cursor: string; unchanged: true }
  /** Replaces what is held from message `from` of the end that was sent. */
  | { cursor: string; from: number; messages: ConversationMessage[] }
  /** The conversation's end anew; `older` is where the page above is read from. */
  | { cursor: string; reset: true; messages: ConversationMessage[]; older?: number; cwd?: string }
  /** The page above the first message held. */
  | { cursor: string; messages: ConversationMessage[]; older?: number }
  /** The page asked for is of a transcript that is no longer there. */
  | { cursor: string; stale: true };

export interface ConversationResponse {
  messages: ConversationMessage[];
}

// =============================================================================
// Terminal Control Types (tmux-convention pane ids / layout rects, herdr-backed)
// =============================================================================

// Layout tree node (tmux rect conventions; produced by herdr-layout.ts)
/**
 * What a client draws over its window (the tablet's keyboard), as a rectangle
 * in its cells: columns `col0` to `col1`, and `rows` rows from its top or
 * bottom `edge`. Sent as a rectangle rather than per pane because the server
 * applies it to whatever it shows next (another tab, a zoom, a split, a closed
 * pane) before the client has seen that layout to measure it.
 */
export interface PaneCover {
  edge: 'top' | 'bottom';
  rows: number;
  col0: number;
  col1: number;
}

/**
 * The part of a pane a cover leaves it: the widest rectangle of the pane on
 * one `side` of the cover, `cols` by `rows`. The client draws the pane's grid
 * against that side of its box.
 */
export interface PaneFit {
  side: 'top' | 'bottom' | 'left' | 'right';
  cols: number;
  rows: number;
}

export interface TmuxLayoutNode {
  type: 'leaf' | 'horizontal' | 'vertical';
  width: number;
  height: number;
  x: number;
  y: number;
  // Leaf only. A number for a numeric pane token (`%3`), the whole `%N` string
  // for anything base36 (`%A`) — see paneWireId in herdr-layout.ts. Read it
  // through paneIdFromLayout rather than interpolating it: `%${blockId}` on a
  // string produces `%%A`.
  blockId?: number | string;
  // Leaf only: the size-owning client's `cover` lies over this pane, and its
  // PTY is `fit` rather than `width` x `height`, which stay the split geometry
  // so the tree's ratios are unaffected.
  fit?: PaneFit;
  // Split only: the share of the first child the server rounds the cells from,
  // so a client can tell what they will be in a window of another size.
  share?: number;
  children?: TmuxLayoutNode[];
}

/** The `%N` pane id of a layout leaf, whichever form it arrived in. */
export function paneIdFromLayout(blockId: number | string | undefined): string {
  return typeof blockId === 'string' ? blockId : `%${blockId ?? 0}`;
}

// -----------------------------------------------------------------------------
// Server-side scrollback (viewport on demand)
//
// herdr is the authoritative store for both the visible region and the
// scrollback. The frontend keeps no buffer of its own; it asks for a
// `viewport` window (offset rows above the live edge) and the server
// answers with the lines herdr currently has for that range.
// -----------------------------------------------------------------------------

export interface PaneCursor {
  x: number;          // 0-based column
  y: number;          // 0-based row within visible area (live mode only)
  visible: boolean;
}

export interface PaneModes {
  altScreen: boolean;      // alternate screen buffer active (vim, htop, etc.)
  // The client's xterm owns the paste event, and it wraps a paste in
  // ESC[200~ only when it knows the app asked for that.
  bracketedPaste?: boolean;
}

// A client's reported render size for one pane it is currently displaying.
// Part of the per-client sizing model (see `pane-demands`): instead of one
// shared session size + a shared zoom, each client reports the size at which
// it shows each visible pane, and the server reconciles a single PTY size per
// pane. A client that shows only one pane (mobile) reports just that pane.
export interface PaneDemand {
  cols: number;
  rows: number;
}

export interface PaneViewport {
  blockId: string;
  cols: number;            // pane width (cells)
  rows: number;            // pane height (cells)
  lines: string[];         // exactly `rows` entries, top-to-bottom, ANSI-encoded
  cursor: PaneCursor;      // cursor.visible=false when offset>0 (scrolled away)
  modes: PaneModes;
  // Scrollback extent at capture time (capped by herdr's read limit) above the
  // live edge — the frontend uses this to size its ScrollOverlay.
  historySize: number;
  // Echo of the request's offset (0 = live edge, N = N rows scrolled up).
  offset: number;
  atTail: boolean;         // offset === 0
}

/**
 * Ctrl+Enter as an `input` payload of its own, in xterm's modifyOtherKeys form.
 *
 * A browser cannot tell whether the pane's application has asked for extended
 * keys, and the answer decides the bytes: Claude Code reads this as its
 * send-now key, while a shell that never asked prints `;5;13~`. So the server
 * hands a payload that is exactly this to herdr as the named key, and herdr,
 * which tracks the mode the application set, encodes it for that application.
 */
export const CTRL_ENTER_INPUT = '\x1b[27;5;13~';

// Client → Server messages
export type ControlClientMessage =
  | { type: 'input'; blockId: string; data: string } // base64
  // `active` claims the session size for THIS client (tap-to-resize): the
  // active client owns the shared size, so two devices on one session don't
  // fight over it. Sent on a genuine user tap/focus; automatic (layout-driven)
  // resizes omit it and only take effect if the client is already active.
  // `cover`: the client draws something over part of its window (the
  // tablet's keyboard). See PaneCover.
  | { type: 'resize'; cols: number; rows: number; active?: boolean; cover?: PaneCover }
  | { type: 'split'; blockId: string; direction: 'h' | 'v' }
  | { type: 'close-block'; blockId: string }
  | { type: 'resize-block'; blockId: string; cols: number; rows: number }
  | { type: 'select-block'; blockId: string }
  | { type: 'ping'; timestamp: number }
  // `visible` mirrors document.visibilityState. It decides which client owns
  // the glasses focus when several are connected; re-sent on every
  // visibilitychange. Omitted by clients that predate focus follow.
  /**
   * `automated` is `navigator.webdriver`: a browser being driven by software
   * rather than looked at by a person. It exists because the glasses follow the
   * screen someone is holding, and on a machine running several agents the web
   * UI is opened headlessly all day to take screenshots - each one claimed the
   * focus and carried a wearer off mid-conversation.
   */
  // `fresh` marks the first declaration of a page load, as opposed to the same
  // page saying hello again on a new socket. Someone opened this; a reconnect
  // is nobody. Absent from clients too old to send it, which is read as "not
  // fresh": a tab open since before this shipped is exactly the one that must
  // not claim.
  | { type: 'client-info'; deviceType: 'mobile' | 'tablet' | 'desktop'; visible?: boolean; automated?: boolean; fresh?: boolean }
  // Per-client sizing (see `PaneDemand`): the sizes at which THIS client is
  // currently rendering each pane it displays. Keyed by tmux-style `%N`. The
  // server reconciles one PTY size per pane across all clients' demands. A
  // client sends only the panes it shows (mobile: one; desktop: its split
  // rects). Additive to `resize`; ignored unless per-client sizing is enabled.
  | { type: 'pane-demands'; demands: Record<string, PaneDemand> }
  | { type: 'adjust-block'; blockId: string; direction: 'L' | 'R' | 'U' | 'D'; amount: number }
  // Set the ratios of specific splits in one shot. Each entry identifies a
  // split as the lowest common ancestor of paneA and paneB (expected direction
  // `dir`). Sent when a divider drag ends: boundary-style dragging adjusts the
  // dragged split plus the same-direction splits along the boundary, so the
  // whole consistent set is applied atomically (one relayout).
  | {
      type: 'set-split-ratios';
      entries: Array<{ paneA: string; paneB: string; dir: 'h' | 'v'; ratio: number }>;
      // The cover the new ratios leave, when it changes with them (null: none
      // now), so the panes are resized once rather than to the ratios and
      // then to the cover.
      cover?: PaneCover | null;
    }
  | { type: 'equalize-blocks'; direction: 'horizontal' | 'vertical' }
  // Zoom a pane to fill the client area. `zoomed` makes the intent explicit
  // (true = zoom, false = unzoom); when omitted the server toggles (kept for
  // older clients / the glasses app). Mobile always sends an explicit value so
  // that re-issuing zoom on reconnect is idempotent rather than a toggle.
  | { type: 'zoom-block'; blockId: string; zoomed?: boolean }
  // Ask the server for a viewport `offset` rows above the live edge.
  // offset=0 means live mode; the server will also push fresh viewports
  // unsolicited when new output arrives.
  | { type: 'request-viewport'; blockId: string; offset: number }
  // Tab operations (herdr workspace > tab > pane). Hrdle renders one tab at a
  // time; these switch/create/close the workspace's tabs. `windowId` is a herdr
  // tab id echoed back from `SessionResponse.windows`.
  | { type: 'select-window'; windowId: string }
  | { type: 'create-window' }
  | { type: 'close-window'; windowId: string };

// Server → Client messages
export type ControlServerMessage =
  // The layout tree is ALWAYS the full split tree, even while a pane is zoomed —
  // zoom is carried separately as `zoomedPaneId` (tmux-style `%N`, or null when
  // nothing is zoomed). This keeps a zoomed session distinguishable from a real
  // single-pane one, so clients (esp. mobile) can render the full pane list /
  // tab bar from server truth instead of guessing.
  // `coverApplied`: this server honours a resize's `cover`. A server without it
  // sizes every pane to its full rect. `keyboardBeside`: the cover would have
  // left a pane no usable part, so the panes were laid out shorter by its rows,
  // with the keyboard to go above or below them (`coverLayout`).
  | {
      type: 'layout';
      layout: TmuxLayoutNode;
      zoomedPaneId?: string | null;
      coverApplied?: boolean;
      keyboardBeside?: boolean;
    }
  // Viewport payload. Sent in reply to `request-viewport` and pushed
  // unsolicited to live-mode (offset=0) subscribers when the pane emits output.
  | { type: 'viewport'; viewport: PaneViewport }
  | { type: 'ready' }
  | { type: 'pong'; timestamp: number }
  // `movedTo`: the session its last block was moved to, which is where a screen
  // that was showing it goes.
  | { type: 'session-exited'; reason: string; movedTo?: string }
  | { type: 'error'; message: string; blockId?: string }
  // `deliveredToGlasses`: a relay item for this event was created. Informational
  // — nothing suppresses a notification on it any more.
  //
  // It used to, on the reading that the wearer had already been told. It cannot
  // establish that. All it means is that the glasses app held a socket: on
  // 2026-07-31 the G2 returned to its home screen with the app still running
  // and still subscribed, so the flag stayed up while the panel showed nothing,
  // and glasses in a case silenced the phone for as long as the app lived.
  // Neither field that would settle it is usable — `isWearing` reads `false`
  // even on a wearer's face (the protobuf omits zero values), and `connectType`
  // has read `none` on every event recorded.
  //
  // Kept on the wire because it is true and worth seeing, and because this is
  // where suppression goes back when the glasses can say they are worn.
  | { type: 'hook-event'; event: string; cwd?: string; sessionId?: string; message?: string; data?: Record<string, unknown>; deliveredToGlasses?: boolean };

// =============================================================================
// Multiplexed WebSocket Types (single WS per client)
// =============================================================================

/**
 * The three container strings the G2 is showing right now.
 *
 * The glasses app computes these once and hands the same object to the panel
 * and to this channel, so a mirror is not a re-derivation of the screen — it
 * is the screen. Demo viewers render it with the simulator's own painter.
 */
export interface GlassesScreen {
  header: string;
  body: string;
  footer: string;
  /**
   * The glasses build that drew this frame.
   *
   * A recording is read days later to decide whether something is fixed, and
   * without this it cannot answer that: on 2026-08-08 three ehpk builds and
   * three server versions shipped between breakfast and lunch, and telling
   * which one drew a given frame meant correlating the file against a separate
   * console log that happened to print the version. The commit is here for the
   * same reason it is on the setup screen - a version says which number a
   * build claims, not which code it holds.
   *
   * Sent per frame rather than once per connection: it survives a reconnect,
   * an app update mid-recording, and a second device, none of which a
   * remembered value does.
   */
  app?: string;
  appCommit?: string;
  /**
   * Recap / waiting banner, drawn in its own strip above the body with a rule
   * between. Separate from `body` because that rule is a container border on
   * the panel, not a row of text — a mirror that concatenates the two shows a
   * screen the wearer is not looking at.
   */
  notice?: string;
  /**
   * The body is a notification card: inset, bordered, sized to its message,
   * rather than the full-width body every other screen draws. Carried because
   * it is the whole point of that screen — a notice the wearer is meant to
   * read as a notice — and a mirror that drew it flat showed a screen nobody
   * was looking at.
   */
  card?: boolean;
  /**
   * The screen has no header bar and its body owns that band too - the list
   * gives the 36px back to the rows. A mirror that assumes a header draws the
   * whole screen a bar lower than the device does.
   */
  headerless?: boolean;
  /** Which screen this is, for the mirror's status line. */
  mode: string;
  /**
   * The session under the cursor / on screen, as structured data. The header already shows a name, but analysis of a recording
   * should not have to parse display text back apart. Absent on ehpks that
   * predate the field and on screens with no session (empty list, fatal).
   */
  session?: { id: string; name?: string; blockId?: string };
  /** Epoch ms the frame was produced, so a stalled mirror is visible. */
  at: number;
}

/**
 * One ring gesture on the device, named after the controller's own
 * RingAction. Published only while the screen mirror is live, and only ever
 * recorded — a mirror viewer needs the resulting frame, not the finger.
 */
export interface GlassesInput {
  kind: 'tap' | 'doubleTap' | 'swipeUp' | 'swipeDown' | 'longPress';
  /** Epoch ms the device handled the gesture. */
  at: number;
}

/**
 * One transcription, as it was actually asked for.
 *
 * Written into the screen recording beside the frame that shows its result,
 * because the recording is the only measurement there is: audio is never
 * stored, so a model or a prompt cannot be compared after the fact by
 * re-running anything - only by reading back what was said and how well it
 * came out. Which left the comparison resting on somebody remembering when
 * the model was switched. Two hours of that memory were already spent once.
 *
 * The Groq key is not here, for the same reason it is not in the preview.
 */
export interface RecordedSttRequest {
  model: string;
  /** `null` when none was sent and Whisper detected it. */
  language: string | null;
  /** The vocabulary prompt as sent, `null` when the bias was off. */
  prompt: string | null;
  promptSource: 'composed' | 'env' | 'off';
  /** The workspace whose words led the prompt, when one was named. */
  sessionId: string | null;
  /** Seconds of audio sent. Short clips are where hallucinations live. */
  audioSeconds: number;
  /** False when the provider did not answer with a transcript. */
  ok: boolean;
  /** What came back, after `stt-corrections`. Absent when the request failed. */
  text?: string;
  /**
   * What came back before corrections, when they changed it.
   *
   * Two different questions are asked of this data - "does this model hear
   * better" and "is the correction table still earning its place" - and the
   * corrected text alone can only answer the first.
   */
  raw?: string;
}

/**
 * One relay item for the G2 glasses channel: a single piece of
 * information the user needs to make a decision, not a summary. `waiting`
 * items are created by the blocked-transition tracker (source 'auto') or by
 * an agent via `hrdle glasses` (source 'agent') and live until the blocked
 * epoch ends or they are dismissed; `info` items are agent self-reports with
 * a TTL, one latest per session.
 */
export interface GlassesRelayItem {
  id: string;
  /** Workspace id (`w5Q`) of the originating session, never its label. */
  sessionId: string;
  /** Pane id ("%N") of the blocked pane — reply routing for multi-pane. */
  blockId?: string;
  kind: 'waiting' | 'info';
  /** display-width-clamped text (≈ one G2 page, 189 Japanese chars). */
  text: string;
  /**
   * Scraped or agent-declared choices; the glasses prefer these over a
   * terminal re-scrape.
   *
   * The **label alone** since 0.3.98. It used to be the label with the option's
   * description glued on after a dash, and the picker draws one row per option
   * and cuts it at the panel edge - so every row on the glasses ended in an
   * ellipsis a few characters into the description, and no option could be read
   * to the end on either screen. What a row loses that way is exactly the part
   * that decides between the options.
   */
  choices?: string[];
  /**
   * Indices into `choices` whose row opens a text field rather than answering.
   *
   * Every agent draws one - claude's `Type something.`, kimi's `Other`,
   * opencode's `Type your own answer` - and all of them used to be dropped
   * before the item was built, on the reasoning that the ring has no keyboard.
   * It has a microphone. The row a wearer most wants when none of the options
   * fit is the one that was always taken away, so it travels now, and picking
   * it opens the pane's field and then dictation.
   */
  choiceFreeText?: number[];
  /**
   * The key each choice answers to, index-aligned with `choices`.
   *
   * Absent means the row's own position, which is every agent that numbers
   * `1.`, `2.`, `3.`. Grok Build writes the key itself - `1 (○) …` down to
   * `z (○) Type your answer here` - so its free-text row answers to `z`, and a
   * picker sending `index + 1` would send it a `4` it has no option for.
   */
  choiceKeys?: string[];
  /**
   * What each choice says about itself, index-aligned with `choices`.
   *
   * Sent separately because only the app knows how many of its eight lines are
   * spare: three options leave five, and the picker had been drawing three cut
   * rows into a screen that was more than half empty. It shows the highlighted
   * option's description in that space now, so moving the ring reads the next
   * one rather than revealing nothing.
   *
   * An entry is the empty string where its option had nothing under it, so the
   * indices always line up with `choices`. An app older than this field ignores
   * it and shows the labels alone, which is still the whole of every row.
   */
  choiceDetails?: string[];
  /**
   * How the pane takes an answer to `choices`.
   *
   * `number` (the default when absent) is claude, codex, kimi and grok: an
   * option is chosen by typing its own number, and the pane's own cursor never
   * has to be moved. `arrow` is opencode, which gives its options no keys at
   * all - answering means walking its cursor along the row and pressing Enter,
   * so the walk needs a starting point and that is `choiceSelected`.
   */
  choiceInput?: 'number' | 'arrow';
  /**
   * Index into `choices` of the option the PANE is currently sitting on.
   *
   * Deliberately not called a cursor: the app has one of those already
   * (`AppState.choiceIndex`), and it is the wearer's - which row the ring is
   * resting on, which is not where the pane is. Answering an `arrow` pane
   * means walking from this index to the wearer's, and confusing the two is
   * exactly how a pick lands on an option nobody chose.
   *
   * Only carried when it was actually measured from the pane. An `arrow` item
   * without it cannot be answered safely, so the app must not offer its
   * choices.
   */
  choiceSelected?: number;
  /**
   * The subset of `choiceFreeText` whose row is a field rather than a way to
   * one.
   *
   * Both open the microphone; they differ in where the words then go. A row
   * like `Chat about this` takes the question down and leaves a prompt open, so
   * the transcript is sent as a prompt and the picker is finished with. A field
   * is one row of a list that is still being answered: the words are typed in
   * where they stand, without an Enter - Enter on a picker row toggles it - and
   * the picker stays up, because the other options are still tickable and the
   * send row still has to be pressed.
   *
   * Claude's multi-select draws `[ ] Type something` as one. Ticking it by its
   * digit and submitting was measured on Claude Code 2.1.228 returning an
   * answer with nothing in it: the question came back answered and empty.
   *
   * How the pane's cursor gets to the row is not the app's business and is not
   * here - it is the row's `choiceKeys` entry, which is arrow keys rather than
   * a digit for exactly these rows. Keeping the walk server-side is what lets
   * the next agent that draws a field differently be handled without an ehpk.
   */
  choiceFieldRows?: number[];
  /**
   * What finishes a multi-select — for the send row the app draws, which is
   * not one of the pane's options and so has no `choiceKeys` entry of its own.
   *
   * The app used to send a Tab, on the reasoning that the picker's Submit tab
   * is a tab away. From inside the list it is not: Tab moves the pane's cursor
   * to the Submit button drawn under the rows and stops there, and pressing it
   * again changes nothing - while the app treats the send as done and leaves
   * the picker. So Send did nothing at all and the question stayed open, which
   * is where a wearer who had ticked four boxes was left on 2026-08-12.
   *
   * Walked to and pressed instead: arrow keys from where the pane's cursor
   * actually is, then Enter. Digits do not move that cursor, so ticking boxes
   * cannot invalidate the walk - only a field row's own walk does, and that
   * changes the row's label, which mints a fresh item with a fresh walk.
   *
   * Absent means the app's Tab, which is what an older server sends.
   */
  choiceSend?: string;
  /**
   * Which way the pane's own cursor walks between the options.
   *
   * Absent is `row`, which is what the first `arrow` pane was: OpenCode's
   * permission prompt, three buttons side by side, walked with left and right.
   * Its Confirm prompt is a list and walks with up and down, and sending one
   * for the other moves nothing at all - which is the harmless failure. The
   * harmful one is what happened before either travelled: the list numbers its
   * rows, so it read as a numbered pane and was sent digits, and a wearer who
   * ticked four boxes had three arrive in a different combination.
   */
  choiceAxis?: 'row' | 'column';
  source: 'auto' | 'agent';
  /**
   * How much of the wearer's attention this is worth — decided here, obeyed
   * there.
   *
   * The app used to decide it, from its own mode: a new `waiting` item took
   * the screen only from the session list, while an `info` item took it from
   * the conversation too. So the thing that needs an answer interrupted less
   * than the thing that only reports one, and on 2026-08-12 a question sat
   * behind a two-line banner for ten minutes while its wearer read the very
   * session that was asking.
   *
   * Fixing that in the app costs an ehpk build and a store review, which is
   * the reason it stayed wrong. The rule is data now: everything about *which*
   * items deserve the screen is computed server-side and travels on the item,
   * and the app is left with the one part only it can know — not to snatch the
   * panel out from under someone mid-utterance or mid-pick.
   *
   * - `takeover` — present it now, whatever is on screen
   * - `takeover-if-elsewhere` — present it unless the wearer already has that
   *   session open (a completion notice thrown over the conversation it
   *   describes says nothing the reader cannot see)
   * - `banner` — the strip and the list carry it; do not interrupt
   *
   * Absent means an app older than this field, which keeps its own rule.
   */
  present?: 'takeover' | 'takeover-if-elsewhere' | 'banner';
  /** Dismissed ("later / on PC") items stay in the store so the same blocked
   *  epoch is not re-synthesized on reconnect, but are excluded from
   *  snapshots. */
  dismissed?: boolean;
  createdAt: number;
  /** info items only. */
  expiresAt?: number;
}

/**
 * Which session the user is currently looking at, so the glasses can follow
 * the device in their hand.
 *
 * Only clients that declared themselves visible via `client-info` are
 * candidates: a phone in a pocket or a sleeping tablet drops out, which is how
 * two devices on one tailnet resolve without a fixed priority. Among visible
 * candidates the last one to open a session wins. When no candidate remains,
 * no focus is reported at all and followers keep whatever they were showing —
 * pocketing a phone must never blank the glasses.
 *
 * Claimed by opening a session (subscribe), not by typing: watching a session
 * scroll by is the common case and produces no input.
 *
 * The glasses are the one candidate that does not work this way. They follow
 * the election, so their subscriptions are the election's own output and are
 * never a claim; only `glasses-focus` is, and the app sends that solely when
 * the wearer picked a session with the ring.
 */
export interface ClientFocus {
  sessionId: string;
  deviceType: 'mobile' | 'tablet' | 'desktop' | 'glasses';
  /** Epoch ms the focus was claimed — last writer wins among visible clients. */
  at: number;
}

// Client → Server messages for /ws/mux
export type MuxClientMessage =
  /**
   * `resumed` marks a subscription the *socket* asked for, not a person: after
   * a reconnect the client replays whatever it had open. Both look identical
   * on the wire otherwise, and the glasses focus is decided by which screen
   * was most recently brought up - so a tablet left open on a desk kept
   * winning that election every time its WebSocket came back, and carried the
   * wearer off the session they were talking to. Measured on 2026-08-08: 44
   * switches to one session in a day, all from a device nobody had touched.
   */
  | {
      type: 'subscribe';
      sessionId: string;
      resumed?: boolean;
      /** Draw this session's blocks from cell frames (shared/cellwire.ts)
       *  instead of viewport JSON. A server that predates them answers
       *  `subscribed` without `cells`, and sends viewports as before. */
      cells?: boolean;
    }
  | { type: 'unsubscribe'; sessionId: string }
  /** Cell frames drawn, as [slot, seq] pairs. The server keeps at most a
   *  couple of frames unacknowledged per block, so a page that draws slowly,
   *  or not at all while hidden, is sent fewer and newer screens. */
  | { type: 'cells-ack'; acks: Array<[number, number]> }
  // `agentSessionId` names the pane's own agent session. Without it the server
  // can only resolve a workspace, and a workspace with two agent panes has two
  // conversations — it answered with whichever pane it happened to summarise
  // the workspace by, which is not the one on screen.
  | { type: 'subscribe-conversation'; sessionId: string; agentSessionId?: string }
  | { type: 'unsubscribe-conversation'; sessionId: string; agentSessionId?: string }
  // The page of a subscribed conversation above `cursor`, the `olderCursor`
  // the last page carried.
  | { type: 'load-older-conversation'; sessionId: string; agentSessionId?: string; cursor: number }
  // Glasses relay presence subscription. No sessionId: it marks the
  // whole connection as "glasses present", which gates relay assembly/send.
  //
  // `onDevice` separates a wearer from a spectator. Both get the items — the
  // simulator's whole job is to show what the panel shows — but only real
  // hardware silences the browser push, because only a wearer is actually
  // being told. Absent means device: an older ehpk that predates the field is
  // running on a face, and a simulator ships with the server that reads this.
  //
  // `instanceId` names which run of the app this is, so the server can retire
  // the previous one. The Even Realities app does not tear down a plugin's old
  // WebView when it launches a new one (everything-evenhub#16, "Ghost WebViews
  // on relaunch": two instances observed running concurrently for 16+ minutes,
  // the stale one still holding the microphone). Nothing on the glasses side can
  // see the other instance — but both of them connect here, so this is the one
  // place that can. Absent means an ehpk older than the field, which is left
  // alone rather than retired on a guess.
  | { type: 'subscribe-glasses-relay'; onDevice?: boolean; instanceId?: string }
  | { type: 'unsubscribe-glasses-relay' }
  // The wearer picked a session with the ring. The only thing on a glasses
  // connection that is a person's act rather than the focus election's own
  // output: everything else the app subscribes to, it subscribes to *because*
  // the election sent it there, and letting that claim would be a feedback
  // loop. So the app says which of the two it is doing instead of the server
  // guessing, and a ring selection then outbids a tablet left visible on a
  // desk - which until now it never did.
  | { type: 'glasses-focus'; sessionId: string }
  // The blocks a person can see on this page now, sent whenever that changes
  // and as an empty list when the page is hidden, covered or left alone. What
  // they finished counts as seen (`BlockInfo.unseen`).
  | { type: 'viewing'; blockIds: string[] }
  // Screen mirroring for demos. The device publishes; browsers subscribe.
  // Only a connection with a real Even Hub bridge publishes, so the simulator
  // never echoes its own frames back at itself.
  | { type: 'glasses-screen'; screen: GlassesScreen }
  | { type: 'subscribe-glasses-screen' }
  | { type: 'unsubscribe-glasses-screen' }
  // A ring gesture, published by the device alongside its screen frames
  //. Recording-only today: the replay player overlays them so demo
  // footage shows the wearer driving, and a debugging trail shows whether the
  // user was mid-interaction right before an app death.
  | { type: 'glasses-input'; input: GlassesInput }
  // The glasses' own state as the host reports it, for the dashboard. `linked`
  // false means the host says the glasses are not connected to the phone, which
  // makes any level beside it a leftover rather than a reading.
  | { type: 'glasses-device'; linked: boolean; batteryLevel?: number; charging?: boolean }
  | (ControlClientMessage & { sessionId: string });

// Runtime validation for client→server /ws/mux frames. The unions above are
// compile-time only; the WS handler receives untrusted JSON and interpolates
// blockId/cols/rows into backend RPC parameters, so every frame is
// validated here before dispatch. Unknown keys are stripped (zod
// default), so forward-compatible clients are unaffected.
const WsPaneDim = z.number().int().min(1).max(2000);
const WsAmount = z.number().int().min(1).max(2000);
const WsOffset = z.number().int().min(0).max(10_000_000);

const PaneCoverSchema = z.object({
  edge: z.enum(['top', 'bottom']),
  rows: z.number().int().min(0).max(2000),
  col0: z.number().int().min(0).max(2000),
  col1: z.number().int().min(0).max(2000),
});

const controlClientMessageOptions = [
  z.object({ type: z.literal('input'), blockId: PaneIdSchema, data: z.string() }),
  z.object({
    type: z.literal('resize'),
    cols: WsPaneDim,
    rows: WsPaneDim,
    active: z.boolean().optional(),
    cover: PaneCoverSchema.optional(),
  }),
  z.object({ type: z.literal('split'), blockId: PaneIdSchema, direction: z.enum(['h', 'v']) }),
  z.object({ type: z.literal('close-block'), blockId: PaneIdSchema }),
  z.object({ type: z.literal('resize-block'), blockId: PaneIdSchema, cols: WsPaneDim, rows: WsPaneDim }),
  z.object({ type: z.literal('select-block'), blockId: PaneIdSchema }),
  z.object({ type: z.literal('ping'), timestamp: z.number() }),
  z.object({
    type: z.literal('client-info'),
    deviceType: z.enum(['mobile', 'tablet', 'desktop']),
    visible: z.boolean().optional(),
    automated: z.boolean().optional(),
    fresh: z.boolean().optional(),
  }),
  z.object({ type: z.literal('adjust-block'), blockId: PaneIdSchema, direction: z.enum(['L', 'R', 'U', 'D']), amount: WsAmount }),
  z.object({
    type: z.literal('set-split-ratios'),
    entries: z
      .array(
        z.object({
          paneA: PaneIdSchema,
          paneB: PaneIdSchema,
          dir: z.enum(['h', 'v']),
          ratio: z.number().gt(0).lt(1),
        }),
      )
      .min(1)
      .max(32),
    cover: PaneCoverSchema.nullable().optional(),
  }),
  z.object({ type: z.literal('equalize-blocks'), direction: z.enum(['horizontal', 'vertical']) }),
  // `zoomed` carries the explicit zoom/unzoom intent; without it here zod
  // strips the field and the server silently falls back to toggle semantics.
  z.object({ type: z.literal('zoom-block'), blockId: PaneIdSchema, zoomed: z.boolean().optional() }),
  z.object({ type: z.literal('request-viewport'), blockId: PaneIdSchema, offset: WsOffset }),
  z.object({ type: z.literal('select-window'), windowId: TabIdSchema }),
  z.object({ type: z.literal('create-window') }),
  z.object({ type: z.literal('close-window'), windowId: TabIdSchema }),
  z.object({
    type: z.literal('pane-demands'),
    demands: z
      .record(PaneIdSchema, z.object({ cols: WsPaneDim, rows: WsPaneDim }))
      .refine((d) => Object.keys(d).length <= 64, { message: 'too many pane demands' }),
  }),
] as const;

export const MuxClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    sessionId: z.string().min(1),
    resumed: z.boolean().optional(),
    cells: z.boolean().optional(),
  }),
  z.object({ type: z.literal('unsubscribe'), sessionId: z.string().min(1) }),
  z.object({
    type: z.literal('cells-ack'),
    acks: z
      .array(z.tuple([z.number().int().min(0).max(0xffff), z.number().int().min(0)]))
      .max(256),
  }),
  z.object({
    type: z.literal('subscribe-conversation'),
    sessionId: z.string().min(1),
    agentSessionId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('unsubscribe-conversation'),
    sessionId: z.string().min(1),
    agentSessionId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('load-older-conversation'),
    sessionId: z.string().min(1),
    agentSessionId: z.string().min(1).optional(),
    cursor: z.number().int().min(0),
  }),
  z.object({
    type: z.literal('subscribe-glasses-relay'),
    onDevice: z.boolean().optional(),
    instanceId: z.string().min(1).max(64).optional(),
  }),
  z.object({ type: z.literal('unsubscribe-glasses-relay') }),
  z.object({ type: z.literal('glasses-focus'), sessionId: z.string().min(1) }),
  z.object({ type: z.literal('viewing'), blockIds: z.array(PaneIdSchema).max(64) }),
  z.object({
    type: z.literal('glasses-screen'),
    screen: z.object({
      // One G2 page each; the caps only keep a rogue client from broadcasting
      // a novel to every viewer.
      header: z.string().max(500),
      body: z.string().max(4000),
      footer: z.string().max(500),
      // The build that drew the frame. Listed here or it does not arrive: zod
      // strips what a schema does not name, silently, so the app sent its
      // version on every frame from the day the field was added and the server
      // deleted every one of them before recording it. Measured on 2026-08-12,
      // when a recording could not answer whether the app on a face had been
      // updated - the question this field exists to answer.
      app: z.string().max(40).optional(),
      appCommit: z.string().max(60).optional(),
      notice: z.string().max(1000).optional(),
      card: z.boolean().optional(),
      headerless: z.boolean().optional(),
      mode: z.string().max(40),
      session: z
        .object({
          id: z.string().max(200),
          name: z.string().max(500).optional(),
          blockId: z.string().max(50).optional(),
        })
        .optional(),
      at: z.number(),
    }),
  }),
  z.object({ type: z.literal('subscribe-glasses-screen') }),
  z.object({ type: z.literal('unsubscribe-glasses-screen') }),
  z.object({
    type: z.literal('glasses-input'),
    input: z.object({
      kind: z.enum(['tap', 'doubleTap', 'swipeUp', 'swipeDown', 'longPress']),
      at: z.number(),
    }),
  }),
  z.object({
    type: z.literal('glasses-device'),
    linked: z.boolean(),
    batteryLevel: z.number().min(0).max(100).optional(),
    charging: z.boolean().optional(),
  }),
  // Control frames carry a sessionId in the mux protocol. A ping belongs to the
  // connection, not a session: one that names none is still a keepalive, and
  // rejecting it lets the zombie sweep close a healthy socket every 90s.
  ...controlClientMessageOptions.map((o) =>
    o.extend({ sessionId: o.shape.type.value === 'ping' ? z.string().optional() : z.string() }),
  ),
]);

// Server → Client messages for /ws/mux
export type MuxServerMessage =
  | { type: 'subscribed'; sessionId: string; cells?: boolean }
  /** Names the block a binary cell frame's slot stands for, before its first frame. */
  | { type: 'cells-slot'; sessionId: string; blockId: string; slot: number }
  | { type: 'unsubscribed'; sessionId: string }
  // `focus` rides along so the glasses can follow the phone/tablet in hand
  //; absent when every client is hidden. Ordinary clients ignore it.
  /**
   * `version` is the server's, so a page can tell it is running an older build
   * than the host it is talking to. It rides here because this already arrives
   * every five seconds - the service worker's own check is on visibility and a
   * half-hourly timer, so a phone left open missed a release for up to that
   * long and the fix looked like a fix that had not worked.
   */
  | { type: 'sessions-updated'; sessions: SessionResponse[]; focus?: ClientFocus; version?: string }
  // Every one echoes the `agentSessionId` it was subscribed with, so a client
  // showing two panes of one workspace can tell whose conversation arrived.
  | { type: 'conversation-subscribed'; sessionId: string; agentSessionId?: string; ccSessionId: string | null }
  | { type: 'conversation-unsubscribed'; sessionId: string; agentSessionId?: string }
  // The end of the conversation. `olderCursor` is present when more precedes
  // it, and is what `load-older-conversation` sends back to read it.
  | { type: 'initial-conversation'; sessionId: string; agentSessionId?: string; messages: ConversationMessage[]; olderCursor?: number }
  | { type: 'older-conversation'; sessionId: string; agentSessionId?: string; cursor: number; messages: ConversationMessage[]; olderCursor?: number }
  | { type: 'conversation-update'; sessionId: string; agentSessionId?: string; messages: ConversationMessage[] }
  // Glasses relay. Sent only to connections subscribed via
  // `subscribe-glasses-relay` — never broadcast to ordinary mux clients.
  | { type: 'glasses-relay'; item: GlassesRelayItem } // upsert (create / dismiss reflection)
  | { type: 'glasses-relay-remove'; id: string } // exit-blocked / TTL expiry
  | { type: 'glasses-relay-snapshot'; items: GlassesRelayItem[] } // on subscribe: current blocked set
  // A newer run of the glasses app has arrived; this connection's run is the old
  // one and should let go of everything — panel, microphone, timers, socket.
  // `by` is the newcomer's instanceId, so the log says who retired whom.
  | { type: 'glasses-superseded'; by: string }
  // Screen mirror. `null` means no device is publishing — sent on subscribe
  // when nothing is live, and again when the publisher disconnects, so a demo
  // audience sees "Disconnected" rather than a frozen screen.
  | { type: 'glasses-screen'; screen: GlassesScreen | null }
  | (ControlServerMessage & { sessionId: string });
