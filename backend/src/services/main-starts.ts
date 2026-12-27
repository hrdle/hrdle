/**
 * One start of Claude Code at a time in the main's folder.
 *
 * Two things start it there without a person looking: the repair, which types
 * `--continue`, and a resume, which names the conversation. Claude Code reports
 * the conversation it opened seconds after it is typed, so for those seconds
 * the session list cannot tell either of them that the other has it open.
 *
 * So each takes a turn to look and to start, and a start is remembered until
 * Claude Code reports, or for `HOLD_MS`.
 *
 * A turn is not waited for without end. One held for too long is taken over,
 * and its holder learns so from `claim`, which it has to ask right before it
 * types.
 */

export interface StartedIn {
  sessionId: string;
  /** Absent when the session is new, with only one block in it. */
  blockId?: string;
  conversationId?: string;
  /** `--continue`: Claude Code picks the conversation and `conversationId` is a guess. */
  guessed: boolean;
}

export interface ListedForStarts {
  id: string;
  agentSessionId?: string;
  blocks?: ReadonlyArray<{ blockId?: string; agentSessionId?: string }>;
}

export interface StartTurn {
  /** Remembers the start. False when the turn was taken over: do not start. */
  claim(started: StartedIn): boolean;
  /** Whether the turn is still this one's. */
  held(): boolean;
  /** The claimed start did not go through, as far as its caller can tell. */
  failed(): void;
  release(): void;
}

interface Start extends StartedIn {
  at: number;
  failed?: boolean;
}

const HOLD_MS = 60_000;
const POLL_MS = 300;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function reported(start: Start, session: ListedForStarts): boolean {
  if (!start.blockId) return !!session.agentSessionId || !!session.blocks?.some((b) => b.agentSessionId);
  return !!session.blocks?.some((b) => b.blockId === start.blockId && b.agentSessionId);
}

export class MainStarts {
  private holder: { since: number; done: Promise<void> } | null = null;
  private starts: Start[] = [];

  /**
   * The next turn, at the latest when its holder has had it for `stuckAfterMs`.
   * Asked again for each holder, since one may follow another.
   */
  async take(stuckAfterMs: () => number): Promise<StartTurn> {
    while (this.holder) {
      const left = this.holder.since + stuckAfterMs() - Date.now();
      if (left <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.holder.done,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, left);
        }),
      ]);
      clearTimeout(timer);
    }
    let finish = () => {};
    const holder = {
      since: Date.now(),
      done: new Promise<void>((resolve) => {
        finish = resolve;
      }),
    };
    this.holder = holder;
    let claimed: Start | undefined;
    return {
      held: () => this.holder === holder,
      claim: (started) => {
        if (this.holder !== holder) return false;
        claimed = { ...started, at: Date.now() };
        this.starts.push(claimed);
        return true;
      },
      failed: () => {
        if (claimed) claimed.failed = true;
      },
      release: () => {
        if (this.holder === holder) this.holder = null;
        finish();
      },
    };
  }

  /** Every list built is shown here, so that a report is seen even if Claude Code quits soon after. */
  observe(sessions: readonly ListedForStarts[]): void {
    this.unreported(sessions);
  }

  /** Starts whose session is still there and has not reported a conversation yet. */
  pending(sessions: readonly ListedForStarts[]): readonly StartedIn[] {
    return this.unreported(sessions).filter((s) => !s.failed);
  }

  private unreported(sessions: readonly ListedForStarts[]): Start[] {
    const byId = new Map(sessions.map((s) => [s.id, s]));
    // Dropped for good once reported: Claude Code may quit within the hold, and
    // its session is then an idle one like any other.
    this.starts = this.starts.filter((s) => {
      const session = byId.get(s.sessionId);
      return Date.now() - s.at < HOLD_MS && !(session && reported(s, session));
    });
    return this.starts.filter((s) => byId.has(s.sessionId));
  }

  /**
   * Resume `conversationId` unless a session has it open or is opening it, in
   * which case the answer is that session. `waitMs` is how long to wait for a
   * report, and how long another may hold the turn. Past it, another still gets
   * a third of it: that one may be starting a conversation in good order.
   */
  async resume<S extends ListedForStarts, T>(
    conversationId: string,
    waitMs: number,
    list: () => Promise<S[]>,
    start: (turn: StartTurn) => Promise<T>,
  ): Promise<{ open: S } | { started: T }> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const turn = await this.take(() => Math.max(waitMs / 3, deadline - Date.now()));
      try {
        const sessions = await list();
        const starting = this.unreported(sessions);
        const open = sessions.find(
          (s) => s.agentSessionId === conversationId || s.blocks?.some((b) => b.agentSessionId === conversationId),
        );
        if (open) return { open };
        const waiting = starting.some((s) => s.guessed) && Date.now() < deadline;
        if (!waiting) {
          const same = starting.find((s) => s.conversationId === conversationId && !s.failed);
          const session = same && sessions.find((s) => s.id === same.sessionId);
          if (session) return { open: session };
          try {
            return { started: await start(turn) };
          } catch (err) {
            turn.failed();
            throw err;
          }
        }
      } finally {
        turn.release();
      }
      await sleep(POLL_MS);
    }
  }
}
