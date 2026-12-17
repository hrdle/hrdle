import { backend } from './backend';
import type { SessionPane } from './backend/types';

const PROGRAM_KEY = '#program';

/**
 * When each pane entered the status it is in.
 *
 * herdr reports a status and a sequence number for its changes, never a time,
 * so the only clock available is this process noticing that a status differs
 * from the one it saw last. A pane's first sighting therefore has no time: it
 * was already in that state when the server started, for an unknown while.
 */
export class PaneStatusClock {
  private seen = new Map<string, { status: string; since: number | null }>();

  /** Milliseconds since the epoch, or null when the change was not witnessed. */
  observe(key: string, status: string | undefined, now: number): number | null {
    if (!status) return null;
    const prev = this.seen.get(key);
    if (prev && prev.status === status) return prev.since;
    const since = prev ? now : null;
    this.seen.set(key, { status, since });
    return since;
  }

  /**
   * The same for a pane as the backend lists it. A program that is not an agent
   * is remembered beside the agent's entry and also while it reports nothing:
   * it comes and goes with its process, so its next state is a change this
   * clock did see, and not a continuation of the last run's.
   */
  observePane(ref: string, pane: Pick<SessionPane, 'agent' | 'agentStatus' | 'programStatus'>, now: number): number | null {
    if (pane.agent) return this.observe(ref, pane.agentStatus, now);
    const since = this.observe(`${ref}${PROGRAM_KEY}`, pane.programStatus?.status ?? 'none', now);
    return pane.programStatus ? since : null;
  }

  /** Carry a pane's time along when the pane goes to another session. */
  move(fromRef: string, toRef: string): void {
    for (const suffix of ['', PROGRAM_KEY]) {
      const entry = this.seen.get(fromRef + suffix);
      if (!entry) continue;
      this.seen.delete(fromRef + suffix);
      this.seen.set(toRef + suffix, entry);
    }
  }

  /**
   * Forget panes that are gone. herdr hands a closed workspace's id to the next
   * one it creates, so a remembered entry would otherwise date a new pane from
   * an old pane's last change.
   */
  retain(liveKeys: Set<string>): void {
    for (const key of this.seen.keys()) {
      const ref = key.endsWith(PROGRAM_KEY) ? key.slice(0, -PROGRAM_KEY.length) : key;
      if (!liveKeys.has(ref)) this.seen.delete(key);
    }
  }
}

export const paneStatusClock = new PaneStatusClock();

async function stamp(): Promise<void> {
  try {
    const sessions = await backend.listSessions();
    const now = Date.now();
    for (const s of sessions) {
      if (!s.instanceId) continue;
      for (const p of s.blocks ?? []) paneStatusClock.observePane(backend.paneRefIn(s.instanceId, p.blockId), p, now);
    }
  } catch {
    // herdr away: the next change, or the next list build, catches up
  }
}

/**
 * Date changes as herdr reports them, whether or not anyone is connected.
 *
 * The session list also feeds the clock, but it is only built while a client
 * is there to receive it. Left to that alone, an agent that finished overnight
 * is dated from the moment somebody opened the page the next morning.
 */
export function startPaneStatusClock(): void {
  void stamp();
  backend.onPanesChanged(() => void stamp());
}
