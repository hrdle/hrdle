import { readFile, writeFile } from 'node:fs/promises';
import type { UsageScopedLimit, UsageSnapshot } from '../../../shared/types';
import { TMP_PATHS } from '../../../shared/identity';

const THROTTLE_MS = 30 * 1000; // 30 seconds
const MAX_AGE_MS = 8 * 24 * 60 * 60 * 1000; // 8 days

function onlySnapshots(items: unknown[]): UsageSnapshot[] {
  return items.filter(
    (s): s is UsageSnapshot =>
      !!s && typeof s === 'object' && 'timestamp' in (s as Record<string, unknown>),
  );
}

/**
 * A reading whose cycle had already reset when it was taken is a cached answer
 * from an earlier cycle, served while the usage API refuses with 429. Recorded,
 * it reads as a drop in cumulative utilization, which the chart can only take
 * for a reset - so everything before it in the cycle disappears.
 */
function predatesItself(s: UsageSnapshot, at = new Date(s.timestamp).getTime()): boolean {
  return [s.fiveHour?.resetsAt, s.sevenDay?.resetsAt].some((r) => !!r && new Date(r).getTime() < at);
}

export class UsageHistoryService {
  private lastRecordTime = 0;

  constructor(private readonly file: string = TMP_PATHS.usageHistoryFile) {}

  async getHistory(): Promise<UsageSnapshot[]> {
    try {
      const content = await readFile(this.file, 'utf-8');
      const parsed = JSON.parse(content);
      return Array.isArray(parsed) ? onlySnapshots(parsed).filter((s) => !predatesItself(s)) : [];
    } catch {
      return [];
    }
  }

  async recordSnapshot(
    fiveHour: { utilization: number; resetsAt: string },
    sevenDay: { utilization: number; resetsAt: string },
    scopedLimits?: UsageScopedLimit[],
  ): Promise<void> {
    const now = Date.now();
    if (now - this.lastRecordTime < THROTTLE_MS) {
      return;
    }
    if (predatesItself({ timestamp: new Date(now).toISOString(), fiveHour, sevenDay }, now)) {
      return;
    }
    this.lastRecordTime = now;

    const snapshots = await this.getHistory();

    const snapshot: UsageSnapshot = {
      timestamp: new Date(now).toISOString(),
      fiveHour: { utilization: fiveHour.utilization, resetsAt: fiveHour.resetsAt },
      sevenDay: { utilization: sevenDay.utilization, resetsAt: sevenDay.resetsAt },
    };

    // Omit the key entirely when there are no scoped limits, so a plan without
    // them doesn't grow every snapshot by an empty object.
    if (scopedLimits?.length) {
      snapshot.scoped = Object.fromEntries(
        scopedLimits.map((l) => [l.key, { utilization: l.utilization, resetsAt: l.resetsAt }]),
      );
    }

    snapshots.push(snapshot);

    // Prune old snapshots (older than 8 days)
    const cutoff = now - MAX_AGE_MS;
    const pruned = snapshots.filter(s => new Date(s.timestamp).getTime() > cutoff);

    try {
      await writeFile(this.file, JSON.stringify(pruned));
    } catch (err) {
      console.error('Failed to write usage history:', err);
    }
  }
}
