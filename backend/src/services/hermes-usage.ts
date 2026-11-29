import type { AgentUsageSummary } from '../../../shared/types';
import { numberOrUndefined } from '../utils/number';
import { aggregateUsage, CachedUsage, USAGE_WINDOW_7D_MS, type UsageTurn } from './agent-usage';
import { hermesDbPaths, readHermesDb } from './hermes';

type Row = Record<string, unknown>;

/**
 * Hermes token consumption for the dashboard, from `session_model_usage`:
 * one row per session, model and task, with that combination's request count,
 * token totals, cost and the time it was first and last used. There is no
 * per-request record, so each row counts at its `last_seen` - a row whose
 * calls straddle the 24-hour boundary lands wholly inside it.
 *
 * Every task is counted, not only the conversation: title generation, the
 * approval check and the background review are calls the provider bills for.
 * Subagent sessions are folded into their parent for the session count, since
 * nobody opened them. The cost is Hermes's own - what the provider reported,
 * else its estimate from the provider's price list.
 */
export function usageTurnsFromRows(rows: Row[], cutoffMs: number): UsageTurn[] {
  const turns: UsageTurn[] = [];
  for (const row of rows) {
    const at = (numberOrUndefined(row.last_seen) ?? 0) * 1000;
    const sessionId = typeof row.session_id === 'string' ? row.session_id : undefined;
    if (!sessionId || at < cutoffMs) continue;
    const input = (numberOrUndefined(row.input_tokens) ?? 0) + (numberOrUndefined(row.cache_write_tokens) ?? 0);
    const cacheRead = numberOrUndefined(row.cache_read_tokens) ?? 0;
    const output = numberOrUndefined(row.output_tokens) ?? 0;
    const actual = numberOrUndefined(row.actual_cost_usd);
    const parent = typeof row.parent_session_id === 'string' && row.parent_session_id ? row.parent_session_id : undefined;
    turns.push({
      at,
      sessionId: parent ?? sessionId,
      count: numberOrUndefined(row.api_call_count) ?? 1,
      models: typeof row.model === 'string' && row.model ? [row.model] : [],
      totalTokens: input + cacheRead + output,
      inputTokens: input,
      cacheReadTokens: cacheRead,
      outputTokens: output,
      reasoningTokens: numberOrUndefined(row.reasoning_tokens),
      costUsd: actual ? actual : numberOrUndefined(row.estimated_cost_usd),
    });
  }
  return turns;
}

export class HermesUsageService {
  private readonly cached = new CachedUsage('hermes', () => this.build());

  constructor(private readonly dbPaths: () => string[] = () => hermesDbPaths()) {}

  getUsageSummary(): Promise<AgentUsageSummary | null> {
    return this.cached.get();
  }

  private build(): AgentUsageSummary | null {
    const now = Date.now();
    const cutoffSeconds = (now - USAGE_WINDOW_7D_MS) / 1000;
    const turns: UsageTurn[] = [];
    for (const dbPath of this.dbPaths()) {
      const rows = readHermesDb(dbPath, (db) =>
        db.query<Row, [number]>(`
          SELECT u.*, s.parent_session_id
          FROM session_model_usage u LEFT JOIN sessions s ON s.id = u.session_id
          WHERE u.last_seen >= ?
        `).all(cutoffSeconds), [] as Row[]);
      turns.push(...usageTurnsFromRows(rows, now - USAGE_WINDOW_7D_MS));
    }
    return aggregateUsage(turns, now);
  }
}
