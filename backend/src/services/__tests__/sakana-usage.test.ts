import { expect, test } from 'bun:test';
import { usageTurnsFromTranscript } from '../sakana-usage';

const usage = (ts: number, input: number, output: number, cached: number) =>
  JSON.stringify({ type: 'token_usage', ts, context_tokens: 1, total_input_tokens: input, total_output_tokens: output, total_cached_input_tokens: cached });

test('a turn is what the running totals grew by, and a resumed session counts from zero', () => {
  const turns = usageTurnsFromTranscript(
    [usage(1, 1000, 10, 0), usage(2, 5000, 50, 3500), '{"type":"message"}', usage(3, 1200, 30, 1000)].join('\n'),
    's1',
    'fugu-max',
  );
  expect(turns.map((t) => [t.at, t.totalTokens, t.inputTokens, t.cacheReadTokens, t.outputTokens])).toEqual([
    [1, 1010, 1000, 0, 10],
    [2, 4040, 500, 3500, 40],
    [3, 1230, 200, 1000, 30],
  ]);
  expect(turns[0]).toMatchObject({ sessionId: 's1', models: ['fugu-max'] });
  expect(turns[0]?.costUsd).toBeUndefined();
});
