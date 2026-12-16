import { Hono } from 'hono';
import { StatsService } from '../services/stats-service';
import { anthropicUsageService } from '../services/anthropic-usage';
import { CodexUsageService } from '../services/codex-usage';
import { GrokUsageService } from '../services/grok-usage';
import { OpenCodeUsageService } from '../services/opencode-usage';
import { PiUsageService } from '../services/pi-usage';
import { SakanaUsageService } from '../services/sakana-usage';
import { AntigravityUsageService } from '../services/antigravity-usage';
import { HermesUsageService } from '../services/hermes-usage';
import { sttUsageService } from '../services/stt-usage';
import { glassesDeviceService } from '../services/glasses-device';
import { UsageHistoryService } from '../services/usage-history';
import { SystemMetricsService } from '../services/system-metrics';
import { hrdleUpdateService } from '../services/hrdle-update';
import { rexVersionService } from '../services/rex/rex-version';
import { getIntegrationIssues } from '../services/agent-integrations';
import { getConnectedClientCount } from './mux/connections';
import { staleWhileRevalidate } from '../utils/stale-while-revalidate';
import { VERSION } from '../cli';
import type { DashboardResponse } from '../../../shared/types';

const statsService = new StatsService();
const codexUsageService = new CodexUsageService();
const grokUsageService = new GrokUsageService();
const opencodeUsageService = new OpenCodeUsageService();
const piUsageService = new PiUsageService();
const hermesUsageService = new HermesUsageService();
const sakanaUsageService = new SakanaUsageService();
const antigravityUsageService = new AntigravityUsageService();
const usageHistoryService = new UsageHistoryService();
const systemMetricsService = new SystemMetricsService();

async function getDiskUsage(): Promise<{ total: number; used: number; available: number; mountpoint: string } | null> {
  try {
    const result = Bun.spawnSync(['df', '-B1', '--output=size,used,avail,target', '/']);
    const lines = result.stdout.toString().trim().split('\n');
    if (lines.length < 2) return null;
    const parts = lines[1].trim().split(/\s+/);
    if (parts.length < 4) return null;
    return {
      total: parseInt(parts[0], 10),
      used: parseInt(parts[1], 10),
      available: parseInt(parts[2], 10),
      mountpoint: parts[3],
    };
  } catch {
    return null;
  }
}

/**
 * One leg of the dashboard build, isolated from the others.
 *
 * The panel is a dozen independent readings gathered with `Promise.all`, and
 * that combinator rejects on the first member to reject. The cache in front of
 * this does not save it: `staleWhileRevalidate` serves a stale value only when
 * it has one, so the *first* build after a restart has nothing to fall back on
 * and the whole of `GET /api/dashboard` fails — every agent's panel dark
 * because one provider could not read one file. It then keeps failing, because
 * a failed build caches nothing.
 *
 * Each reading is already a best-effort thing that reports null or empty when
 * its source is missing; that a source can also be *malformed* had to be
 * remembered separately in every service, and any new provider inherits the
 * obligation without being told. So the isolation lives here, once: a leg that
 * throws degrades to its own fallback and the rest of the panel still renders.
 *
 * Takes a thunk rather than a promise so a synchronous throw inside the call is
 * caught too — that one would otherwise escape before `Promise.all` is even
 * formed.
 */
export async function leg<T>(label: string, work: () => T | Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    console.error(`dashboard: ${label} failed, serving fallback`, error);
    return fallback;
  }
}

export async function buildDashboard(): Promise<DashboardResponse> {
  const [usageLimits, codexUsageLimits, grokUsage, opencodeUsage, piUsage, hermesUsage, sakanaUsage, antigravityUsage, sttUsage, dailyActivity, modelUsage, hourlyActivity, usageHistory, systemMetrics, diskUsage, hrdleUpdate, rexVersion, integrations, herdrLeftovers, herdrToMigrate] = await Promise.all([
    leg('anthropic usage', () => anthropicUsageService.getUsageLimits(), null),
    leg('codex usage', () => codexUsageService.getUsageLimits(), null),
    leg('grok usage', () => grokUsageService.getUsageSummary(), null),
    leg('opencode usage', () => opencodeUsageService.getUsageSummary(), null),
    leg('pi usage', () => piUsageService.getUsageSummary(), null),
    leg('hermes usage', () => hermesUsageService.getUsageSummary(), null),
    leg('sakana usage', () => sakanaUsageService.getUsageSummary(), null),
    leg('antigravity usage', () => antigravityUsageService.getUsageSummary(), null),
    leg('stt usage', () => sttUsageService.getUsageSummary(), null),
    leg('daily activity', () => statsService.getDailyActivity(14), []),
    leg('model usage', () => statsService.getModelUsage(), []),
    leg('hourly activity', () => statsService.getHourlyActivity(), {}),
    leg('usage history', () => usageHistoryService.getHistory(), []),
    leg('system metrics', () => systemMetricsService.getMetrics(), undefined),
    leg('disk usage', () => getDiskUsage(), null),
    leg('hrdle update', () => hrdleUpdateService.getStatus(), undefined),
    leg('rex version', () => rexVersionService.getStatus(), undefined),
    leg('integrations', () => getIntegrationIssues(), undefined),
    // Migration: delete a month after 0.4.0 is released, with cleanup-herdr.ts.
    leg('herdr leftovers', async () => (await import('../commands/cleanup-herdr')).herdrLeftovers(), undefined),
    leg('herdr to migrate', async () => {
      const left = await (await import('../commands/migrate-rex')).herdrWorkspacesNotOnRex();
      if (left.length === 0) return undefined;
      return { workspaces: left, stopCommand: (await import('../commands/herdr-paths')).herdrStopCommand() };
    }, undefined),
  ]);

  // Record snapshot for history
  if (usageLimits) {
    usageHistoryService.recordSnapshot(
      { utilization: usageLimits.fiveHour.utilization, resetsAt: usageLimits.fiveHour.resetsAt },
      { utilization: usageLimits.sevenDay.utilization, resetsAt: usageLimits.sevenDay.resetsAt },
      usageLimits.scopedLimits,
    );
  }

  return {
    limits: null, // Deprecated
    usageLimits,
    usageLimitsStatus: anthropicUsageService.getStatus(),
    codexUsageLimits,
    grokUsage,
    opencodeUsage,
    piUsage,
    hermesUsage,
    sakanaUsage,
    antigravityUsage,
    sttUsage,
    usageHistory,
    dailyActivity,
    modelUsage,
    hourlyActivity,
    version: VERSION,
    systemMetrics,
    diskUsage: diskUsage || undefined,
    connectedClients: getConnectedClientCount(),
    hrdleUpdate,
    rexVersion,
    integrations,
    herdrLeftovers,
    herdrToMigrate,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * The payload is served stale-while-revalidate.
 *
 * Every leg of `buildDashboard` is a cache that *blocks* on expiry: the
 * Anthropic call alone is 60s-TTL'd and ~1.2s cold, and `Promise.all` makes the
 * slowest leg the response time. Nothing polls while the panel is closed, so
 * the TTL had always lapsed by the time it was reopened — the common case was
 * the worst case, on every single open. See `stale-while-revalidate.ts`.
 */
const FRESH_MS = 15_000;
const cache = staleWhileRevalidate(buildDashboard, FRESH_MS);

export async function getDashboard(): Promise<DashboardResponse> {
  const { value, stale } = await cache.get();
  // System metrics and the client count are synchronous reads, so a cached
  // payload can carry current ones. Without this the CPU line and client count
  // would sit at whatever the last build saw, which reads as a hung panel
  // rather than a fast one.
  // The glasses' battery likewise: an in-memory read that changes the moment
  // the app disconnects, and a level up to a build old would outlive that.
  const glassesBattery = await leg('glasses battery', () => glassesDeviceService.getStatus(), null);
  const payload: DashboardResponse = {
    ...value,
    systemMetrics: systemMetricsService.getMetrics(),
    connectedClients: getConnectedClientCount(),
    glassesBattery,
  };
  return stale ? { ...payload, stale: true } : payload;
}

/**
 * Force the next `getDashboard` to rebuild and wait.
 *
 * For the one case where a user action changes the payload and then asks for it
 * back: installing the integrations would otherwise leave the dashboard
 * showing the warning the button just resolved.
 */
export function invalidateDashboardCache(): void {
  cache.invalidate();
}

export const dashboard = new Hono();

// GET /dashboard - Get dashboard data
dashboard.get('/', async (c) => {
  return c.json(await getDashboard());
});
