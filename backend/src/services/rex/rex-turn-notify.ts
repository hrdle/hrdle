import type { AgentProvider } from '../../../../shared/types';
import { rexBackend } from '../backend/rex';
import { rexClient, type RexEvent } from './rex-client';

/**
 * A turn's end, or a question, as the hook event it would have been. On Rex
 * every agent reports its own state, so there is nothing to install in any of
 * them: a pane going to `done` is a `Stop`, and one going to `blocked` is the
 * `PostToolUse`/`AskUserQuestion` that marks a question. The agent's own
 * one-line `msg` is the notification text. The body is handed to
 * `/api/notify` in-process, so the indicator, the glasses relay and the push
 * treat it like any hook.
 */

export interface StatusChange {
  blockId: string;
  sessionId?: string;
  state?: string;
  msg?: string;
}

export type HookBody = Record<string, unknown>;

/** The hook body for a pane that has just finished or stopped on a question. */
export function hookBodyFor(
  change: StatusChange,
  pane: { agent?: AgentProvider; agentSessionId?: string; path?: string } | undefined,
): HookBody | null {
  if (!pane?.agent) return null;
  const base = {
    session_id: pane.agentSessionId,
    cwd: pane.path,
    agent: pane.agent,
    ...(change.msg ? { turn_summary: change.msg } : {}),
  };
  if (change.state === 'done') return { hook_event_name: 'Stop', ...base };
  if (change.state === 'blocked') return { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', ...base };
  return null;
}

export function statusChangeOf(ev: RexEvent): StatusChange | null {
  if (ev.type !== 'block_event' || ev.name !== 'program_status_changed' || !ev.blockId) return null;
  const record = ev.payload.record as { state?: string; msg?: string } | undefined;
  return { blockId: ev.blockId, sessionId: ev.sessionId, state: record?.state, msg: record?.msg };
}

// An agent reports the state first and its one-line summary a moment later
// (Claude Code's `done`, Grok's question), as two records. The notification
// waits this long for the second so it carries the words.
const SETTLE_MS = 1000;

export function startRexTurnNotify(post: (body: HookBody) => Promise<unknown>, settleMs = SETTLE_MS): () => void {
  const last = new Map<string, string | undefined>();
  const pending = new Map<string, { change: StatusChange; timer: ReturnType<typeof setTimeout> }>();
  const deliver = async (change: StatusChange) => {
    rexBackend.invalidate();
    const sessions = await rexBackend.listSessions();
    const pane = sessions.find((s) => s.id === change.sessionId)?.blocks?.find((p) => p.blockId === change.blockId);
    const body = hookBodyFor(change, pane);
    if (body) await post(body);
  };
  return rexClient.onEvent((ev) => {
    const change = statusChangeOf(ev);
    if (!change) return;
    const previous = last.get(change.blockId);
    last.set(change.blockId, change.state);
    const held = pending.get(change.blockId);
    if (held && held.change.state !== change.state) {
      clearTimeout(held.timer);
      pending.delete(change.blockId);
    }
    // OpenCode reports `idle`, not `done`, when a turn ends.
    if (change.state === 'idle' && previous === 'working') change.state = 'done';
    if (change.state !== 'done' && change.state !== 'blocked') return;
    // The same state again is news only while its first report is still held.
    if (change.state === previous && !pending.has(change.blockId)) return;
    const merged = { ...change, msg: change.msg ?? pending.get(change.blockId)?.change.msg };
    if (pending.has(change.blockId)) clearTimeout(pending.get(change.blockId)?.timer);
    const timer = setTimeout(() => {
      pending.delete(change.blockId);
      deliver(merged).catch((err: unknown) => console.warn('[rex] turn notify failed:', err));
    }, settleMs);
    pending.set(change.blockId, { change: merged, timer });
  });
}
