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
