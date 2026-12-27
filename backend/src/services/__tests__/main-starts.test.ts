import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { MainStarts } from '../main-starts';

const WAIT = 300;
const idle = [{ id: 's1' }];

let skipped = 0;
let now: { mockRestore(): void };
beforeEach(() => {
  skipped = 0;
  now = spyOn(Date, 'now').mockImplementation(() => Math.round(performance.now()) + skipped);
});
afterEach(() => now.mockRestore());

describe('MainStarts', () => {
  test('a start is forgotten after a minute without a report', async () => {
    const starts = new MainStarts();
    const turn = await starts.take(() => 0);
    turn.claim({ sessionId: 's1', conversationId: 'c1', guessed: true });
    turn.release();
    skipped = 59_000;
    expect(starts.pending(idle).length).toBe(1);
    skipped = 61_000;
    expect(starts.pending(idle)).toEqual([]);
  });

  test('another block of the session reporting is not the report', async () => {
    const starts = new MainStarts();
    const turn = await starts.take(() => 0);
    turn.claim({ sessionId: 's1', blockId: 'b2', conversationId: 'c1', guessed: true });
    expect(starts.pending([{ id: 's1', blocks: [{ blockId: 'b1', agentSessionId: 'x' }, { blockId: 'b2' }] }]).length).toBe(1);
    expect(starts.pending([{ id: 's1', blocks: [{ blockId: 'b2', agentSessionId: 'c1' }] }])).toEqual([]);
  });

  test('a turn taken over cannot claim, and its release leaves the new one alone', async () => {
    const starts = new MainStarts();
    const first = await starts.take(() => 0);
    const second = await starts.take(() => 0);
    expect(first.held()).toBe(false);
    expect(first.claim({ sessionId: 's1', guessed: false })).toBe(false);
    first.release();
    expect(second.held()).toBe(true);
  });

  test('holders stuck one after the other do not add up their full waits', async () => {
    const starts = new MainStarts();
    await starts.take(() => 0);
    const stuck = starts.resume('c1', WAIT, async () => idle, () => new Promise<string>(() => {}));
    void stuck;
    const began = performance.now();
    await Bun.sleep(10);
    expect(await starts.resume('c2', WAIT, async () => idle, async () => 'ok')).toEqual({ started: 'ok' });
    expect(performance.now() - began).toBeLessThan(WAIT * 1.7);
  });
});
