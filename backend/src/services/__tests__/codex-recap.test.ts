import { describe, expect, test } from 'bun:test';
import { readRolloutTail } from '../codex';

const line = (record: unknown) => JSON.stringify(record);
const complete = (text: unknown, timestamp: string) =>
  line({ timestamp, type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', last_agent_message: text } });
const context = line({ timestamp: '2026-12-13T00:00:00Z', type: 'turn_context', payload: { model: 'gpt-x' } });

describe('reading the end of a Codex rollout', () => {
  test('the recap is the answer that ended the latest turn', () => {
    const tail = readRolloutTail(
      [context, complete('first answer', '2026-12-13T00:00:01Z'), complete('second answer', '2026-12-13T00:00:02Z')].join('\n'),
    );
    expect(tail.recap).toBe('second answer');
    expect(tail.recapAt).toBe('2026-12-13T00:00:02Z');
    expect(tail.tokenUsage?.model).toBe('gpt-x');
  });

  test('an interrupted turn keeps the answer before it', () => {
    const aborted = line({ type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted' } });
    const tail = readRolloutTail([complete('done before', '2026-12-13T00:00:01Z'), aborted].join('\n'));
    expect(tail.recap).toBe('done before');
  });

  test('a turn that ended without words leaves the earlier recap', () => {
    const tail = readRolloutTail([complete('kept', '2026-12-13T00:00:01Z'), complete(null, '2026-12-13T00:00:02Z')].join('\n'));
    expect(tail.recap).toBe('kept');
  });

  test('a long answer is cut', () => {
    const tail = readRolloutTail(complete('x'.repeat(800), '2026-12-13T00:00:01Z'));
    expect(tail.recap).toHaveLength(503);
  });

  test('a rollout with no finished turn has no recap', () => {
    expect(readRolloutTail(context)).toEqual({ tokenUsage: { model: 'gpt-x' } });
  });
});
