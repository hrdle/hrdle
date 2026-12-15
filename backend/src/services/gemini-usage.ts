import { readFile } from 'node:fs/promises';
import type { AgentUsageSummary } from '../../../shared/types';
import { numberOrUndefined } from '../utils/number';
import { aggregateUsage, CachedUsage, USAGE_WINDOW_7D_MS, type UsageTurn } from './agent-usage';
import { GeminiSessionStore } from './gemini';
import { parseGeminiRecord } from './gemini-transcript';

/**
 * Gemini CLI token consumption for the dashboard, from the `tokens` each answer
 * is written with. The lines are read as written rather than replayed: an
 * answer rolled back or compressed away was still paid for. An answer is
 * written again as its tool calls run, so the last line under an id counts.
 *
 * The prompt count includes what the cache served, and the output leaves out
 * the thinking. What Gemini asks besides the conversation (routing, titles,
 * compression) is in no transcript. No cost is recorded.
 */
export function usageTurnsFromTranscript(text: string, sessionId: string): UsageTurn[] {
  const turns = new Map<string, UsageTurn>();
  for (const line of text.split('\n')) {
    if (!line.includes('"tokens"')) continue;
    const record = parseGeminiRecord(line);
    if (record?.type !== 'gemini' || !record.id || !record.tokens) continue;
    const at = Date.parse(record.timestamp ?? '');
    if (!Number.isFinite(at)) continue;
    const count = (value: unknown) => numberOrUndefined(value) ?? 0;
    const cached = count(record.tokens.cached);
    const prompt = count(record.tokens.input) + count(record.tokens.tool);
    const thoughts = count(record.tokens.thoughts);
    const output = count(record.tokens.output) + thoughts;
    turns.set(record.id, {
      at,
      sessionId,
      models: record.model ? [record.model] : [],
      totalTokens: numberOrUndefined(record.tokens.total) ?? prompt + output,
      inputTokens: Math.max(0, prompt - cached),
      cacheReadTokens: cached,
      outputTokens: output,
      reasoningTokens: thoughts,
    });
  }
  return [...turns.values()];
}

export class GeminiUsageService {
  private readonly cached = new CachedUsage('gemini', () => this.build());

  constructor(private readonly store = new GeminiSessionStore()) {}

  getUsageSummary(): Promise<AgentUsageSummary | null> {
    return this.cached.get();
  }

  private async build(): Promise<AgentUsageSummary | null> {
    const now = Date.now();
    const turns: UsageTurn[] = [];
    for (const session of await this.store.listSessions()) {
      if (Date.parse(session.updatedAt) < now - USAGE_WINDOW_7D_MS) continue;
      for (const path of [session.path, ...this.store.subagentTranscripts(session)]) {
        turns.push(...usageTurnsFromTranscript(await readFile(path, 'utf8').catch(() => ''), session.sessionId));
      }
    }
    return aggregateUsage(turns, now);
  }
}
