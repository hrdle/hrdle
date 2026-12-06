import type { AgentProvider, AgentSessionMissing, TabInfo } from '../../../../shared/types';

/**
 * The vocabulary the rest of the server uses for the terminal backend, kept
 * free of any one backend's names so that herdr can be swapped for
 * herdr-core without the callers changing.
 */

/**
 * An agent's state as the backend reports it. Known values plus `string`: a
 * backend may add states, and an unknown one must fall through to the
 * caller's default rather than be mapped to a wrong state.
 */
export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown' | (string & {});

/**
 * A failed backend call, carrying the backend's error `code` for callers that
 * branch on it. `agent_blocked` (a prompt refused because the agent is waiting
 * on a question) is the one every backend must report under that name.
 */
export class BackendError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = 'BackendError';
  }
}

export function isAgentBlocked(error: unknown): boolean {
  return error instanceof BackendError && error.code === 'agent_blocked';
}

/**
 * A pane as the backend addresses it - herdr's `w1:p3`, or whatever another
 * backend uses. Opaque to callers: they get one from `paneRef` and hand it
 * back, and may key per-pane state by it, but never take it apart.
 */
export type PaneRef = string;

export type ReadSource = 'visible' | 'recent' | 'recent_unwrapped';

export interface ReadOptions {
  lines?: number;
  /** Keep the SGR attributes (faint, colors) rather than plain text. */
  ansi?: boolean;
}

/** One pane the backend recognises an agent in. */
export interface AgentPane {
  ref: PaneRef;
  agent?: string;
  status?: AgentStatus;
}

/** The pane details callers read outside the session list. */
export interface PaneDetails {
  cwd?: string;
}

/** One pane of a session as the session list reports it. */
export interface SessionPane {
  paneId: string;
  command: string;
  path: string;
  agent?: AgentProvider;
  agentSessionId?: string;
  agentSessionMissing?: AgentSessionMissing;
  agentStatus?: AgentStatus;
  isActive: boolean;
  /** Tab the pane belongs to. `panes` spans every tab of the workspace. */
  tabId?: string;
  /** User-given name from `herdr pane rename`, absent until they set one. */
  label?: string;
  pid?: number;
}

/** A session: a group of panes the person works in as one (a herdr workspace). */
export interface SessionInfo {
  id: string;
  name: string;
  instanceId?: string;
  createdAt: string;
  currentCommand?: string;
  agent?: AgentProvider;
  currentPath?: string;
  preview?: string;
  panes?: SessionPane[];
  /** Native agent session id (e.g. Claude conversation UUID) reported by the
   *  herdr agent integration hook. Authoritative for .jsonl matching — two
   *  sessions in the same workingDir stay distinguishable. */
  agentSessionId?: string;
  /** herdr's own agent detection, verified against Claude 2.x on herdr 0.7.3:
   *  `working` while it responds, `blocked` while a TUI prompt waits on the
   *  user (AskUserQuestion / permission), `idle` before a turn, `done` after
   *  one, `unknown` when no agent is on the pane. Drives the indicator, so
   *  hooks no longer have to report every state transition. */
  agentStatus?: AgentStatus;
  /** Tabs of this workspace, present only when it has more than one tab. */
  tabs?: TabInfo[];
  activeTabId?: string;
}

/**
 * The terminal backend, as everything outside its own implementation sees it.
 * Grown one caller at a time: a method is here because something outside the
 * backend needs it, not because the backend happens to offer it.
 */
export interface TerminalBackend {
  readonly kind: 'herdr' | 'rex';
  /** The server's version, or null when it is not reachable. */
  ping(): Promise<{ version?: string; protocol?: number } | null>;
  /** The ref of a session's pane, or null when the session is gone. */
  paneRef(sessionId: string, paneId: string): Promise<PaneRef | null>;
  /** The same, for a session already resolved to its backend id. */
  paneRefIn(backendSessionId: string, paneId: string): PaneRef;
  /** A pane's screen, or null when it cannot be read. Never throws. */
  read(ref: PaneRef, source: ReadSource, options?: ReadOptions): Promise<string | null>;
  sendKeys(ref: PaneRef, keys: string[]): Promise<void>;
  paneDetails(ref: PaneRef): Promise<PaneDetails | null>;
  /** Every pane with an agent in it. Throws when the backend is away. */
  agentPanes(): Promise<AgentPane[]>;

  /** Every session, in the person's order. Cached briefly. */
  listSessions(): Promise<SessionInfo[]>;
  /** Drop the cached list, after a change made elsewhere. */
  invalidate(): void;
  /** A session id or a label that names exactly one session. */
  sessionExists(sessionId: string): Promise<boolean>;
  addressStatus(sessionId: string): Promise<'ok' | 'ambiguous' | 'missing'>;
  /** The shell command that starts an agent, on its conversation when one is named. */
  agentCommand(agent: AgentProvider, sessionId?: string): string;
  /** On Rex the agent is started with the session; herdr starts it separately. */
  createSession(name: string, cwd?: string, agentCommand?: string): Promise<{ sessionId: string; rootPaneId?: string }>;
  /** Returns the session's id, which a rename does not change. */
  renameSession(sessionId: string, name: string): Promise<string>;
  /** False when the session is not there. */
  moveSession(sessionId: string, index: number): Promise<boolean>;
  closeSession(sessionId: string): Promise<void>;
  /** Submit a prompt to the agent in a pane, images pasted first. */
  prompt(sessionId: string, paneId: string, text: string, images?: string[]): Promise<'ok' | 'missing' | 'no-agent'>;
  /** Press keys in a pane one at a time. */
  pressKeys(sessionId: string, paneId: string, keys: string[]): Promise<'ok' | 'missing'>;

  /**
   * Call `listener` (debounced) when an agent's status changes or a pane comes
   * or goes, until the returned function is called. It says *when* to look
   * again, never what changed: a missed event costs latency, not correctness.
   */
  onPanesChanged(listener: () => void): () => void;
}
