import { describe, expect, test } from 'bun:test';
import { relayOutcome } from '../glasses';

const taken = (glasses?: number) => ({ ok: true, status: 200, glasses });

describe('hrdle glasses', () => {
  test('is done only when a server had glasses to send to', () => {
    expect(relayOutcome([taken(0), taken(1)], 'info')).toEqual({ code: 0 });
    expect(relayOutcome([taken(0)], 'info')).toMatchObject({ code: 4, message: expect.stringContaining('dropped in 5 minutes') });
    expect(relayOutcome([taken(0)], 'waiting')).toMatchObject({ code: 4, message: expect.stringContaining('kept for a day') });
  });

  test('does not call an older server a failure', () => {
    expect(relayOutcome([taken()], 'info')).toMatchObject({ code: 0, message: expect.stringContaining('not known') });
  });

  test('says when no server took the note', () => {
    expect(relayOutcome([], 'info').code).toBe(1);
    expect(relayOutcome([{ ok: false, status: 409 }, taken(0)], 'waiting')).toMatchObject({
      code: 1,
      message: expect.stringContaining('unanswered'),
    });
  });
});
