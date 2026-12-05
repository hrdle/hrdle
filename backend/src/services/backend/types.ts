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

/**
 * The terminal backend, as everything outside its own implementation sees it.
 * Grown one caller at a time: a method is here because something outside the
 * backend needs it, not because the backend happens to offer it.
 */
export interface TerminalBackend {
  readonly kind: 'herdr';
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
}
