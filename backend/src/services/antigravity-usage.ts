import type { AgentUsageSummary } from '../../../shared/types';
import { numberOrUndefined } from '../utils/number';
import { aggregateUsage, CachedUsage, USAGE_WINDOW_7D_MS, type UsageTurn } from './agent-usage';
import { AntigravitySessionStore } from './antigravity';
import { parseStep } from './antigravity-transcript';

/**
 * Antigravity CLI token consumption for the dashboard, from the usage on each
 * of the model's responses. What a rewind took back was still used, and is
 * counted. No cost is recorded, and a subagent's conversation, which is not
 * listed, is left out.
 */
export function usageTurnsFromTranscript(text: string, sessionId: string): UsageTurn[] {
  const turns: UsageTurn[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"input_tokens"')) continue;
    const step = parseStep(line);
    const at = Date.parse(step?.created_at ?? '');
    const inputTokens = numberOrUndefined(step?.input_tokens);
    if (!step || Number.isNaN(at) || inputTokens === undefined) continue;
    const cacheReadTokens = numberOrUndefined(step.cache_read_tokens) ?? 0;
    const outputTokens = numberOrUndefined(step.output_tokens) ?? 0;
    turns.push({
      at,
      sessionId,
      models: step.model ? [step.model] : [],
      totalTokens: inputTokens + cacheReadTokens + outputTokens,
      inputTokens,
      cacheReadTokens,
      outputTokens,
    });
  }
  return turns;
}

export class AntigravityUsageService {
  private readonly cached = new CachedUsage('antigravity', () => this.build());

  constructor(private readonly store = new AntigravitySessionStore()) {}

  getUsageSummary(): Promise<AgentUsageSummary | null> {
    return this.cached.get();
  }

  private async build(): Promise<AgentUsageSummary | null> {
    const now = Date.now();
    const turns: UsageTurn[] = [];
    for (const session of await this.store.listSessions()) {
      if (Date.parse(session.updatedAt) < now - USAGE_WINDOW_7D_MS) continue;
      const text = await this.store.readTranscript(session.sessionId).catch(() => '');
      turns.push(...usageTurnsFromTranscript(text, session.sessionId));
    }
    return aggregateUsage(turns, now);
  }
}
