import { VERSION } from '../version';
import { userAgent } from '../../../shared/identity';
import { getClaudeAccessToken } from '../utils/claude-credentials';
import type { UsageLimitsErrorReason, UsageLimitsStatus, UsageScopedLimit } from '../../../shared/types';

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, Math.floor((date - Date.now()) / 1000));
  return null;
}

interface UsageResponse {
  five_hour: {
    utilization: number;
    resets_at: string;
  };
  seven_day: {
    utilization: number;
    resets_at: string;
  };
  limits?: unknown;
}

interface RawLimitEntry {
  group?: unknown;
  percent?: unknown;
  severity?: unknown;
  resets_at?: unknown;
  is_active?: unknown;
  scope?: {
    model?: { display_name?: unknown } | null;
    surface?: unknown;
  } | null;
}

/**
 * Extract per-model limits from the `limits[]` array of the OAuth usage
 * response. Entries whose `scope` is null are the overall cycles, which
 * `five_hour` / `seven_day` already carry — only scoped entries add anything.
 *
 * Every field is validated because `limits[]` is newer than the flat fields
 * and hrdle must never break the existing chart over an unexpected shape: an
 * entry that doesn't parse (unknown `group`, missing `percent`) is dropped
 * rather than guessed at, and an absent/malformed array yields no overlays.
 */
export function parseScopedLimits(raw: unknown): UsageScopedLimit[] {
  const entries = (raw as { limits?: unknown } | null)?.limits;
  if (!Array.isArray(entries)) return [];

  const scoped: UsageScopedLimit[] = [];
  for (const entry of entries as RawLimitEntry[]) {
    if (!entry || typeof entry !== 'object') continue;

    const modelName = entry.scope?.model?.display_name;
    const surface = entry.scope?.surface;
    const name =
      typeof modelName === 'string' && modelName
        ? modelName
        : typeof surface === 'string' && surface
          ? surface
          : null;
    if (!name) continue;

    // Anything other than the two cycles hrdle charts would have no axis to
    // sit on, so drop it instead of misplacing it.
    const group = entry.group === 'session' || entry.group === 'weekly' ? entry.group : null;
    if (!group) continue;

    if (typeof entry.percent !== 'number' || !Number.isFinite(entry.percent)) continue;
    if (typeof entry.resets_at !== 'string' || !entry.resets_at) continue;

    scoped.push({
      key: `${group}:${name}`,
      name,
      group,
      utilization: entry.percent,
      resetsAt: entry.resets_at,
      isActive: entry.is_active === true,
      severity: typeof entry.severity === 'string' ? entry.severity : undefined,
    });
  }
  return scoped;
}

export interface UsageLimits {
  fiveHour: {
    utilization: number;
    resetsAt: string;
    timeRemaining: string;
    status: 'safe' | 'warning' | 'danger' | 'exceeded'; // Overall status
  };
  sevenDay: {
    utilization: number;
    resetsAt: string;
    timeRemaining: string;
    status: 'safe' | 'warning' | 'danger' | 'exceeded';
  };
  scopedLimits?: UsageScopedLimit[];
}

/**
 * `/api/oauth/usage` is limited per account, and every Claude Code process on
 * the account calls it too, so a 429 here is routine rather than a fault. The
 * numbers move slowly (a 5-hour window), so a few minutes between requests
 * costs nothing a reader would notice.
 */
export const CACHE_TTL_MS = 5 * 60_000;
const RATE_LIMIT_MIN_BACKOFF_MS = 5 * 60_000;
const RATE_LIMIT_MAX_BACKOFF_MS = 60 * 60_000;
/**
 * How old the last good value may be before a failure is worth a warning.
 * Until then the card shows the value it has, marked as earlier, because a
 * warning every time another process spends the account's quota is noise.
 */
export const STALE_WARNING_AFTER_MS = 30 * 60_000;

export class AnthropicUsageService {
  private lastData: UsageResponse | null = null;
  private lastSuccessAt = 0;
  /**
   * When the last attempt STARTED, whatever came of it. This gates every
   * request, so the TTL is a hard floor between calls rather than a cache that
   * only exists once one has succeeded. Keying it on success instead left every
   * failure (a 500, a token mid-refresh 401ing, a network blip) with no
   * cooldown at all, and the dashboard's poll times every open client went
   * straight through to Anthropic and earned a 429. A missing token is just
   * another attempt that yielded nothing.
   */
  private lastFetchAt = 0;
  private inflight: Promise<UsageLimits | null> | null = null;
  private rateLimitedUntil = 0;
  private lastErrorReason: UsageLimitsErrorReason | undefined;

  private async getAccessToken(): Promise<string | null> {
    return getClaudeAccessToken();
  }

  getStatus(): UsageLimitsStatus {
    const now = Date.now();
    const status: UsageLimitsStatus = {};
    if (this.lastFetchAt > 0) status.lastFetchAt = new Date(this.lastFetchAt).toISOString();
    if (this.lastSuccessAt > 0) status.lastSuccessAt = new Date(this.lastSuccessAt).toISOString();

    const failing = this.lastErrorReason !== undefined || this.rateLimitedUntil > now;
    if (!failing) return status;
    if (this.lastData) status.isStale = true;

    // A recent value is still worth more than a warning about why it was not
    // refreshed; only a failure that has outlasted it is reported as one.
    if (this.lastData && now - this.lastSuccessAt < STALE_WARNING_AFTER_MS) return status;

    if (this.lastErrorReason) status.errorReason = this.lastErrorReason;
    if (this.rateLimitedUntil > now) {
      status.rateLimitedUntil = new Date(this.rateLimitedUntil).toISOString();
    }
    return status;
  }

  async getUsageLimits(): Promise<UsageLimits | null> {
    const now = Date.now();

    // At most one attempt per TTL, no matter how the last one ended.
    if (now - this.lastFetchAt < CACHE_TTL_MS || now < this.rateLimitedUntil) {
      return this.present();
    }

    if (this.inflight) {
      return this.inflight;
    }

    this.inflight = this.fetchUsageLimits();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  /**
   * Built at serve time rather than at fetch time: the value can be minutes
   * old, and the time left to a reset counts down whether it was refetched
   * or not.
   */
  private present(): UsageLimits | null {
    const data = this.lastData;
    if (!data) return null;

    const fiveHourRemaining = this.formatTimeRemaining(data.five_hour.resets_at);
    const sevenDayRemaining = this.formatTimeRemaining(data.seven_day.resets_at);

    return {
      fiveHour: {
        utilization: data.five_hour.utilization,
        resetsAt: data.five_hour.resets_at,
        timeRemaining: fiveHourRemaining,
        status: this.calculateStatus(data.five_hour.utilization, data.five_hour.resets_at, 5),
      },
      sevenDay: {
        utilization: data.seven_day.utilization,
        resetsAt: data.seven_day.resets_at,
        timeRemaining: sevenDayRemaining,
        status: this.calculateStatus(data.seven_day.utilization, data.seven_day.resets_at, 7 * 24),
      },
      scopedLimits: parseScopedLimits(data),
    };
  }

  private async fetchUsageLimits(): Promise<UsageLimits | null> {
    // Stamped up front so every exit below starts the cooldown.
    this.lastFetchAt = Date.now();

    const token = await this.getAccessToken();
    if (!token) {
      this.lastErrorReason = 'no-credentials';
      return this.present();
    }

    try {
      const response = await fetch('https://api.anthropic.com/api/oauth/usage', {
        headers: {
          'Authorization': `Bearer ${token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': userAgent(VERSION),
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        if (response.status === 429) {
          const retryAfterSec = parseRetryAfter(response.headers.get('retry-after'));
          const backoffMs = retryAfterSec != null
            ? Math.min(Math.max(retryAfterSec * 1000, RATE_LIMIT_MIN_BACKOFF_MS), RATE_LIMIT_MAX_BACKOFF_MS)
            : RATE_LIMIT_MIN_BACKOFF_MS;
          this.rateLimitedUntil = Date.now() + backoffMs;
          this.lastErrorReason = 'rate-limited';
          // Routine on a busy account; a line per occurrence buried the log.
          console.warn(`usage: rate limited, retrying in ${Math.round(backoffMs / 60_000)}m`);
        } else {
          this.lastErrorReason = response.status === 401 || response.status === 403 ? 'unauthorized' : 'fetch-failed';
          console.error('Failed to fetch usage:', response.status);
        }
        return this.present();
      }

      this.lastData = await response.json();
      this.lastSuccessAt = Date.now();
      this.lastErrorReason = undefined;
      return this.present();
    } catch (err) {
      console.error('Error fetching usage:', err);
      this.lastErrorReason = 'unknown';
      return this.present();
    }
  }

  private calculateStatus(
    utilization: number,
    resetsAt: string,
    cycleTotalHours: number,
  ): 'safe' | 'warning' | 'danger' | 'exceeded' {
    if (utilization >= 100) return 'exceeded';
    if (this.willHitLimit(utilization, resetsAt, cycleTotalHours)) return 'danger';
    return utilization >= 75 ? 'warning' : 'safe';
  }

  private formatDuration(diffMs: number): string {
    if (diffMs <= 0) return 'soon';

    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

    if (days > 0) {
      return `${days}d ${hours}h${minutes}m`;
    }
    if (hours > 0) {
      return `${hours}h${minutes}m`;
    }
    return `${minutes}m`;
  }

  private formatTimeRemaining(resetsAt: string): string {
    try {
      const resetTime = new Date(resetsAt);
      const now = new Date();
      return this.formatDuration(resetTime.getTime() - now.getTime());
    } catch {
      return '?';
    }
  }

  /**
   * Whether the limit is reached before the cycle resets, at the pace so far.
   * @param cycleTotalHours Total hours in the cycle (5 for 5h, 168 for 7d)
   */
  private willHitLimit(utilization: number, resetsAt: string, cycleTotalHours: number): boolean {
    if (utilization <= 0 || utilization >= 100) return false;
    const now = Date.now();
    const remainingMs = new Date(resetsAt).getTime() - now;
    const elapsedMs = cycleTotalHours * 60 * 60 * 1000 - remainingMs;
    if (!(elapsedMs > 0)) return false;
    const msToHit = ((100 - utilization) * elapsedMs) / utilization;
    // One that falls in the last tenth before the reset is rounding noise.
    return remainingMs > 0 && msToHit <= remainingMs * 0.9;
  }
}

/** One per server, so the dashboard and the glasses widget share the cache and its backoff. */
export const anthropicUsageService = new AnthropicUsageService();
