import { describe, expect, test } from 'bun:test';
import { aggregateUsage } from '../agent-usage';
import { usageTurnsFromRows } from '../hermes-usage';

const NOW = Date.UTC(2026, 10, 29, 12);
const hoursAgo = (h: number) => (NOW - h * 3_600_000) / 1000;

function row(over: Record<string, unknown>): Record<string, unknown> {
  return {
    session_id: 's1', model: 'deepseek/deepseek-v4.1-flash', task: '', api_call_count: 1,
    input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0,
    estimated_cost_usd: 0, actual_cost_usd: 0, last_seen: hoursAgo(1), parent_session_id: null, ...over,
  };
}

describe('Hermes usage', () => {
  test('a row counts its requests, its tokens and its cost', () => {
    const turns = usageTurnsFromRows([row({
      api_call_count: 85, input_tokens: 174467, cache_write_tokens: 10, cache_read_tokens: 10536832,
      output_tokens: 93803, reasoning_tokens: 68915, estimated_cost_usd: 0.25,
    })], NOW - 7 * 86_400_000);
    const summary = aggregateUsage(turns, NOW);
    expect(summary?.last24h).toEqual({
      turns: 85, inputTokens: 174477, cacheReadTokens: 10536832, outputTokens: 93803,
      totalTokens: 174477 + 10536832 + 93803, reasoningTokens: 68915, costUsd: 0.25,
    });
  });

  test('a reported cost wins over the estimate, and a reported 0 does not', () => {
    const turns = usageTurnsFromRows([
      row({ session_id: 'a', estimated_cost_usd: 0.3, actual_cost_usd: 0.2 }),
      row({ session_id: 'b', estimated_cost_usd: 0.1, actual_cost_usd: 0 }),
    ], 0);
    expect(turns.map((t) => t.costUsd)).toEqual([0.2, 0.1]);
  });

  test('a row is dated by its last use, and older than a week is dropped', () => {
    const turns = usageTurnsFromRows([
      row({ session_id: 'recent', last_seen: hoursAgo(30) }),
      row({ session_id: 'old', last_seen: hoursAgo(24 * 8) }),
    ], NOW - 7 * 86_400_000);
    const summary = aggregateUsage(turns, NOW);
    expect(summary?.last24h.turns).toBe(0);
    expect(summary?.last7d.turns).toBe(1);
  });

  test('background tasks count, and a subagent counts as its parent session', () => {
    const turns = usageTurnsFromRows([
      row({ session_id: 'p', task: '' }),
      row({ session_id: 'p', task: 'title_generation' }),
      row({ session_id: 'child', parent_session_id: 'p' }),
    ], 0);
    const summary = aggregateUsage(turns, NOW);
    expect(summary?.last7d.turns).toBe(3);
    expect(summary?.sessions7d).toBe(1);
  });
});
