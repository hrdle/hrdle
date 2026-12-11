import { describe, expect, test } from 'bun:test';
import type { ExtendedSessionResponse } from '../../../../shared/types';
import { describeHeaders } from '../../routes/even-agent';
import { type AskDeps, askMain, createDeduper, createSingleFlight, latestUtterance, tokenMatches } from '../even-agent';

function mainWith(state: string, agentSessionId = 'conv-1'): ExtendedSessionResponse[] {
  return [
    {
      id: 'w1',
      name: 'main',
      main: true,
      blocks: [{ blockId: '%1', agent: 'claude', agentSessionId, isActive: true, indicatorState: state }],
    } as unknown as ExtendedSessionResponse,
  ];
}

function fakeDeps(script: { states: string[]; replies: ({ text: string; at: string } | undefined)[] }) {
  let clock = Date.parse('2026-12-05T09:00:00Z');
  let poll = 0;
  const prompts: string[] = [];
  const deps: AskDeps = {
    listSessions: async () => mainWith(script.states[Math.min(poll, script.states.length - 1)]),
    prompt: async (_s, _p, text) => {
      prompts.push(text);
      return 'ok';
    },
    lastReply: async () => script.replies[Math.min(poll, script.replies.length - 1)],
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      poll += 1;
    },
  };
  return { deps, prompts };
}

const old = { text: 'old answer', at: '2026-12-05T08:00:00Z' };
const fresh = { text: 'new answer', at: '2026-12-05T09:00:05Z' };

describe('askMain', () => {
  test('answers with the reply that comes after the prompt, once the turn ends', async () => {
    const { deps, prompts } = fakeDeps({
      states: ['idle', 'processing', 'processing', 'completed'],
      replies: [old, old, fresh, fresh],
    });
    expect(await askMain('hello', deps)).toEqual({ kind: 'answer', text: 'new answer' });
    expect(prompts).toEqual(['hello']);
  });

  test('a reply written mid-turn is not the answer while the main still works', async () => {
    const { deps } = fakeDeps({ states: ['idle', 'processing'], replies: [old, fresh] });
    expect(await askMain('hello', deps, 10_000)).toEqual({ kind: 'still-working' });
  });

  test('no main, no prompt', async () => {
    const { deps, prompts } = fakeDeps({ states: ['idle'], replies: [old] });
    deps.listSessions = async () => [];
    expect(await askMain('hello', deps)).toEqual({ kind: 'no-main' });
    expect(prompts).toEqual([]);
  });

  test('a main waiting on its screen says so', async () => {
    const { deps } = fakeDeps({ states: ['waiting_input'], replies: [old] });
    deps.prompt = async () => 'blocked';
    expect(await askMain('hello', deps)).toEqual({ kind: 'blocked' });
  });
});

describe('createDeduper', () => {
  test('the duplicate request shares the first one and prompts nothing', async () => {
    const dedupe = createDeduper(() => 0);
    let asks = 0;
    const ask = async () => {
      asks += 1;
      return { kind: 'answer', text: 'x' } as const;
    };
    const [a, b] = await Promise.all([dedupe('same', ask), dedupe('same', ask)]);
    expect(asks).toBe(1);
    expect(a).toEqual(b);
  });

  test('the same words after the window are a new question', async () => {
    let now = 0;
    const dedupe = createDeduper(() => now);
    let asks = 0;
    const ask = async () => {
      asks += 1;
      return { kind: 'still-working' } as const;
    };
    await dedupe('same', ask);
    now = 31_000;
    await dedupe('same', ask);
    expect(asks).toBe(2);
  });
});

describe('latestUtterance', () => {
  test('the last user message, string or parts', () => {
    expect(latestUtterance({ messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: ' c ' }] })).toBe('c');
    expect(latestUtterance({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).toBe('hi');
    expect(latestUtterance({ messages: [] })).toBeUndefined();
    expect(latestUtterance(null)).toBeUndefined();
  });
});

describe('tokenMatches', () => {
  test('exact only', () => {
    expect(tokenMatches('abc', 'abc')).toBe(true);
    expect(tokenMatches('abd', 'abc')).toBe(false);
    expect(tokenMatches(undefined, 'abc')).toBe(false);
  });
});

describe('guards', () => {
  test('a reply with no timestamp is never taken as the answer', async () => {
    const { deps } = fakeDeps({ states: ['idle', 'completed'], replies: [old, { text: 'whose?' } as never] });
    expect(await askMain('hello', deps, 5000)).toEqual({ kind: 'still-working' });
  });

  test('a cancelled request stops polling', async () => {
    const { deps } = fakeDeps({ states: ['idle', 'processing'], replies: [old] });
    let polls = 0;
    const list = deps.listSessions;
    deps.listSessions = async () => {
      polls += 1;
      return list();
    };
    const controller = new AbortController();
    controller.abort();
    expect(await askMain('hello', deps, 280_000, controller.signal)).toEqual({ kind: 'still-working' });
    expect(polls).toBe(1);
  });

  test('a second ask while one is in flight is refused, not queued', async () => {
    const single = createSingleFlight();
    let release: () => void = () => {};
    const first = single(() => new Promise((r) => (release = () => r({ kind: 'answer', text: 'a' }))));
    expect(await single(async () => ({ kind: 'answer', text: 'b' }))).toEqual({ kind: 'busy' });
    release();
    expect(await first).toEqual({ kind: 'answer', text: 'a' });
    expect(await single(async () => ({ kind: 'answer', text: 'c' }))).toEqual({ kind: 'answer', text: 'c' });
  });
});

describe('describeHeaders', () => {
  test('every header but the secrets, values quoted', () => {
    const line = describeHeaders(
      new Headers({ Authorization: 'Bearer secret', 'User-Agent': 'Dart/3.5', 'X-EvenHub-Device-SN': 'G2-1', Cookie: 'a=b' }),
    );
    expect(line).toBe('user-agent="Dart/3.5" x-evenhub-device-sn="G2-1"');
    expect(line).not.toContain('secret');
  });
});
