import type { AgentUsageSummary } from '../../../shared/types';
import { numberOrUndefined } from '../utils/number';
import { aggregateUsage, CachedUsage, USAGE_WINDOW_7D_MS, type UsageTurn } from './agent-usage';
import { parseSakanaRecord, SakanaSessionStore } from './sakana';

/**
 * Sakana Code token consumption for the dashboard, from the `token_usage`
 * record each turn ends with. Its totals run from the start of the process, so
 * a turn is the difference from the record before it, and a total that went
 * down is a resumed session counting from zero again. Nothing marks a resume
 * otherwise: one whose first turn already outgrew everything before it is read
 * as a continuation, and counts short by what came before.
 *
 * A turn that was stopped or failed writes no record; what it used is in the
 * next one's, unless the session ended there. No cost is recorded.
 */
export function usageTurnsFromTranscript(text: string, sessionId: string, model?: string): UsageTurn[] {
  const turns: UsageTurn[] = [];
  let before = { input: 0, output: 0, cached: 0 };
  for (const line of text.split('\n')) {
    if (!line.includes('"token_usage"')) continue;
    const record = parseSakanaRecord(line);
    if (record?.type !== 'token_usage' || typeof record.ts !== 'number') continue;
    const now = {
      input: numberOrUndefined(record.total_input_tokens) ?? 0,
      output: numberOrUndefined(record.total_output_tokens) ?? 0,
      cached: numberOrUndefined(record.total_cached_input_tokens) ?? 0,
    };
    const restarted = now.input < before.input || now.output < before.output || now.cached < before.cached;
    const from = restarted ? { input: 0, output: 0, cached: 0 } : before;
    before = now;
    const input = now.input - from.input;
    const output = now.output - from.output;
    const cached = now.cached - from.cached;
    turns.push({
      at: record.ts,
      sessionId,
      models: model ? [model] : [],
      totalTokens: input + output,
      inputTokens: Math.max(0, input - cached),
      cacheReadTokens: cached,
      outputTokens: output,
    });
  }
  return turns;
}

export class SakanaUsageService {
  private readonly cached = new CachedUsage('sakana', () => this.build());

  constructor(private readonly store = new SakanaSessionStore()) {}

  getUsageSummary(): Promise<AgentUsageSummary | null> {
    return this.cached.get();
  }

  private async build(): Promise<AgentUsageSummary | null> {
    const now = Date.now();
    const turns: UsageTurn[] = [];
    for (const session of await this.store.listSessions()) {
      if (Date.parse(session.updatedAt) < now - USAGE_WINDOW_7D_MS) continue;
      const text = await this.store.readTranscript(session).catch(() => '');
      turns.push(...usageTurnsFromTranscript(text, session.sessionId, session.model));
    }
    return aggregateUsage(turns, now);
  }
}
