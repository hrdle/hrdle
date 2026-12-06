/**
 * One resume per conversation at a time.
 *
 * The resume route's open-workspace check finds a conversation by the id its
 * agent reports, and an agent reports nothing until it has started, which takes
 * seconds. Requests that arrive together (a phone waking up delivers the taps it
 * queued while frozen in one burst) or a tap repeated during that start all
 * pass the check, and each opens the same conversation in a workspace of its
 * own. So a start is shared with every request for the same conversation that
 * comes while it runs, and for `holdMs` after, by which time the agent has
 * reported its id and the open-workspace check takes over.
 */
export class ResumeOnce<T> {
  private readonly entries = new Map<string, { result: Promise<T | null>; settledAt?: number }>();

  constructor(
    private readonly holdMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * `start` resolves to null on failure, which is not shared: the next request
   * tries again. `isAlive` is asked of a finished start before it is shared,
   * since the workspace it opened may have been closed since.
   */
  async run(
    key: string,
    start: () => Promise<T | null>,
    isAlive: (value: T) => boolean | Promise<boolean>,
  ): Promise<{ value: T | null; reused: boolean }> {
    this.prune();
    const existing = this.entries.get(key);
    if (existing) {
      // Read before awaiting: the starter marks the entry settled the moment
      // its start resolves, which is before this await returns.
      const inFlight = existing.settledAt === undefined;
      const value = await existing.result;
      if (inFlight || (value !== null && (await isAlive(value)))) {
        return { value, reused: true };
      }
      if (this.entries.get(key) === existing) this.entries.delete(key);
      // Another request may have started a fresh one while isAlive was awaited.
      const fresh = this.entries.get(key);
      if (fresh) return { value: await fresh.result, reused: true };
    }

    const entry: { result: Promise<T | null>; settledAt?: number } = {
      result: start().catch(() => null),
    };
    this.entries.set(key, entry);
    const value = await entry.result;
    if (value === null) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    } else {
      entry.settledAt = this.now();
    }
    return { value, reused: false };
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.settledAt !== undefined && now - entry.settledAt >= this.holdMs) {
        this.entries.delete(key);
      }
    }
  }
}
