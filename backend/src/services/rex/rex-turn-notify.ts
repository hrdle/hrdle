import type { AgentProvider } from '../../../../shared/types';
import { rexBackend } from '../backend/rex';
import type { SessionPane } from '../backend/types';
import { programNameOf } from './program-status';
import { agentOfApp, stateOfStatus } from './rex-ids';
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
  agent?: AgentProvider;
  /** The reporting program, when it is not one of our agents. */
  program?: string;
  /** The program ended its work with `error`. */
  failed?: boolean;
  /** The reporting process, which tells one run of a program from the next. */
  pid?: number;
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
    // Which pane it was is known here; without it /api/notify can only guess
    // from the directory, and two agents in one directory leave it unsure.
    ...(change.sessionId ? { workspace_id: change.sessionId, block_id: change.blockId } : {}),
    cwd: pane.path,
    agent: pane.agent,
    ...(change.msg ? { turn_summary: change.msg } : {}),
  };
  if (change.state === 'done') return { hook_event_name: 'Stop', ...base };
  if (change.state === 'blocked') return { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', ...base };
  return null;
}

const PROGRAM_MESSAGE_MAX = 200;

/**
 * The same for a program that is not one of our agents. Its name leads the
 * text, since nothing else in the notification says what finished, and the
 * words are its own: untrusted, so one line of them and no more.
 *
 * A finish is announced even when the program is already gone - reporting
 * `done` is the last thing a build does - but a question only while it stands.
 */
export function programHookBodyFor(
  change: StatusChange,
  pane: Pick<SessionPane, 'agent' | 'path' | 'programStatus'> | undefined,
): HookBody | null {
  if (!pane || pane.agent || !change.program) return null;
  const said = change.msg?.trim().split('\n')[0].slice(0, PROGRAM_MESSAGE_MAX);
  const base = { workspace_id: change.sessionId, block_id: change.blockId, cwd: pane.path };
  if (change.state === 'done') {
    const outcome = change.failed ? `failed${said ? ` - ${said}` : ''}` : said || 'finished';
    return { hook_event_name: 'Stop', ...base, turn_summary: `${change.program}: ${outcome}` };
  }
  if (change.state === 'blocked' && pane.programStatus?.status === 'blocked') {
    return {
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion',
      ...base,
      turn_summary: `${change.program}: ${said || 'waiting for your input'}`,
    };
  }
  return null;
}

export function statusChangeOf(ev: RexEvent): StatusChange | null {
  if (ev.type !== 'block_event' || ev.name !== 'program_status_changed' || !ev.blockId) return null;
  const record = ev.payload.record as
    | { id?: string; app?: string; effective_app?: string; state?: string; msg?: string; owner?: { pid?: number; name?: string } }
    | undefined;
  const program = programNameOf(record);
  if (program) {
    // Its subtasks have records of their own, and its own record is what sums
    // them up: one thing finishing is one notification.
    if (record?.id) return null;
    const failed = record?.state === 'error';
    return {
      blockId: ev.blockId,
      sessionId: ev.sessionId,
      state: failed ? 'done' : record?.state,
      msg: record?.msg,
      program,
      failed,
      pid: record?.owner?.pid,
    };
  }
  return { blockId: ev.blockId, sessionId: ev.sessionId, state: stateOfStatus(record), msg: record?.msg, agent: agentOfApp(record?.app) };
}

// An agent reports the state first and its one-line summary a moment later
// (Claude Code's `done`, Grok's question), as two records. The notification
// waits this long for the second so it carries the words.
const SETTLE_MS = 1000;

export function startRexTurnNotify(post: (body: HookBody) => Promise<unknown>, settleMs = SETTLE_MS): () => void {
  const last = new Map<string, string | undefined>();
  // `raw` is the state as reported, before OpenCode's `idle` is read as `done`:
  // a second `idle` is the same report again, not a change that cancels it.
  const pending = new Map<string, { change: StatusChange; raw?: string; timer: ReturnType<typeof setTimeout> }>();
  const deliver = async (change: StatusChange) => {
    rexBackend.invalidate();
    const sessions = await rexBackend.listSessions();
    const pane = sessions.find((s) => s.id === change.sessionId)?.blocks?.find((p) => p.blockId === change.blockId);
    const body = change.program ? programHookBodyFor(change, pane) : hookBodyFor(change, pane);
    if (body) await post(body);
  };
  return rexClient.onEvent((ev) => {
    const change = statusChangeOf(ev);
    if (!change) return;
    const previous = last.get(change.blockId);
    const raw = change.program ? `${change.state}@${change.pid}` : change.state;
    last.set(change.blockId, raw);
    const held = pending.get(change.blockId);
    if (held && held.raw !== raw) {
      clearTimeout(held.timer);
      pending.delete(change.blockId);
    }
    // OpenCode reports `idle`, not `done`, when a turn ends. Antigravity
    // reports it only for one the person stopped, and so does any program that
    // follows the specification.
    if (!change.program && change.state === 'idle' && previous === 'working' && change.agent !== 'antigravity') change.state = 'done';
    if (change.state !== 'done' && change.state !== 'blocked') return;
    // The same state again is news only while its first report is still held.
    if (raw === previous && !pending.has(change.blockId)) return;
    const merged = { ...change, msg: change.msg ?? pending.get(change.blockId)?.change.msg };
    if (pending.has(change.blockId)) clearTimeout(pending.get(change.blockId)?.timer);
    const timer = setTimeout(() => {
      pending.delete(change.blockId);
      deliver(merged).catch((err: unknown) => console.warn('[rex] turn notify failed:', err));
    }, settleMs);
    pending.set(change.blockId, { change: merged, raw, timer });
  });
}
