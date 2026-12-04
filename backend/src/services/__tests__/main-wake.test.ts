import { describe, expect, test } from 'bun:test';
import {
  BATCH_MS,
  composeWakePrompt,
  diffSnapshots,
  labelOutcome,
  MAX_ITEMS,
  type MainState,
  MainWaker,
  readWakeNews,
  type WorkspaceSnapshot,
} from '../main-wake';
import { composeGreeting } from '../main-wake-prompt';
import { createConversationLineParser } from '../session-history';

const ws = (id: string, label: string, blocked = false): WorkspaceSnapshot => ({ id, label, blocked });

describe('labelOutcome', () => {
  test('reads the naming convention suffixes', () => {
    expect(labelOutcome('見出しに日時と天気 — 完了済')).toBe('done');
    expect(labelOutcome('耳で聞く機能 — 中断（確認待ち）')).toBe('interrupted');
    expect(labelOutcome('メイン実装 — 作業中')).toBeNull();
    expect(labelOutcome('完了済の一覧を作る — 作業中')).toBeNull();
  });
});

describe('diffSnapshots', () => {
  const prev = new Map([
    ['w1', ws('w1', 'a — 作業中')],
    ['w2', ws('w2', 'b — 作業中')],
    ['m', ws('m', 'main')],
  ]);

  test('a new question and a finished label are news', () => {
    const items = diffSnapshots(prev, [ws('w1', 'a — 作業中', true), ws('w2', 'b — 完了済'), ws('m', 'main')], 'm');
    expect(items).toEqual([
      { workspaceId: 'w1', label: 'a — 作業中', kind: 'blocked' },
      { workspaceId: 'w2', label: 'b — 完了済', kind: 'done' },
    ]);
  });

  test('the main, a workspace seen for the first time and an unchanged label are not', () => {
    const items = diffSnapshots(
      new Map([['w2', ws('w2', 'b — 完了済')], ['m', ws('m', 'main')]]),
      [ws('m', 'main', true), ws('w2', 'b — 完了済'), ws('w9', 'new — 完了済', true)],
      'm',
    );
    expect(items).toEqual([]);
  });
});

describe('composeWakePrompt', () => {
  test('caps the list and says how many more there were', () => {
    const items = Array.from({ length: MAX_ITEMS + 2 }, (_, i) => ({
      workspaceId: `w${i}`,
      label: `t${i}`,
      kind: 'done' as const,
    }));
    const text = composeWakePrompt(items);
    expect(text.split('\n').filter((l) => l.startsWith('- ['))).toHaveLength(MAX_ITEMS);
    expect(text).toContain('- and 2 more');
  });
});

function harness() {
  let clock = 0;
  let main: MainState = { id: 'm', target: 'm:p1', busy: false };
  let workspaces = [ws('m', 'main'), ws('w1', 'a — 作業中'), ws('w2', 'b — 作業中')];
  const sent: string[] = [];
  let off = false;
  const waker = new MainWaker({
    scan: async () => (off ? null : { main, workspaces }),
    prompt: async (_target, text) => {
      sent.push(text);
    },
    now: () => clock,
  });
  return {
    waker,
    sent,
    advance: (ms: number) => {
      clock += ms;
    },
    switchOff: (value: boolean) => {
      off = value;
    },
    set: (next: { main?: Partial<MainState>; workspaces?: WorkspaceSnapshot[] }) => {
      if (next.main) main = { ...main, ...next.main };
      if (next.workspaces) workspaces = next.workspaces;
    },
  };
}

describe('MainWaker', () => {
  test('the first look is a baseline, news waits for the batch, then goes out once', async () => {
    const h = harness();
    expect(await h.waker.tick()).toBe('idle');
    h.set({ workspaces: [ws('m', 'main'), ws('w1', 'a — 完了済'), ws('w2', 'b — 作業中')] });
    expect(await h.waker.tick()).toBe('held');
    h.advance(BATCH_MS);
    expect(await h.waker.tick()).toBe('delivered');
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toContain('- [a — 完了済](/?workspace=w1): marked its task done');
    expect(await h.waker.tick()).toBe('idle');
  });

  test('held while the main is busy, delivered when it is free', async () => {
    const h = harness();
    await h.waker.tick();
    h.set({ workspaces: [ws('m', 'main'), ws('w1', 'a', true), ws('w2', 'b — 作業中')], main: { busy: true } });
    await h.waker.tick();
    h.advance(BATCH_MS * 3);
    expect(await h.waker.tick()).toBe('held');
    h.set({ main: { busy: false } });
    expect(await h.waker.tick()).toBe('delivered');
  });

  test('a question answered before delivery is dropped', async () => {
    const h = harness();
    await h.waker.tick();
    h.set({ workspaces: [ws('m', 'main'), ws('w1', 'a', true), ws('w2', 'b — 作業中')] });
    await h.waker.tick();
    h.set({ workspaces: [ws('m', 'main'), ws('w1', 'a', false), ws('w2', 'b — 作業中')] });
    h.advance(BATCH_MS);
    expect(await h.waker.tick()).toBe('idle');
    expect(h.sent).toEqual([]);
  });

  test('switching the main off forgets the backlog', async () => {
    const h = harness();
    await h.waker.tick();
    h.set({ workspaces: [ws('m', 'main'), ws('w1', 'a — 完了済'), ws('w2', 'b — 作業中')] });
    await h.waker.tick();
    h.switchOff(true);
    expect(await h.waker.tick()).toBe('idle');
    h.switchOff(false);
    h.advance(BATCH_MS);
    expect(await h.waker.tick()).toBe('idle');
    expect(h.sent).toEqual([]);
  });
});

describe('reading a wake back out of the transcript', () => {
  const item = { workspaceId: 'w1', label: 'a — 完了済', kind: 'done' as const };

  test('the news lines round-trip, the instructions do not', () => {
    expect(readWakeNews(composeWakePrompt([item]))).toBe('- [a — 完了済](/?workspace=w1): marked its task done');
    expect(readWakeNews('hello')).toBeNull();
  });

  test('a wake typed into the terminal is unwrapped and shown as news', () => {
    const parse = createConversationLineParser();
    const pasted = `<pasted_content id="3ed8">${composeWakePrompt([item])}</pasted_content id="3ed8">`;
    const line = JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: pasted } });
    expect(parse(line)).toMatchObject({ role: 'user', system: true, news: true, content: expect.stringContaining('/?workspace=w1') });
  });

  test('a person\'s own paste loses only the wrapper', () => {
    const parse = createConversationLineParser();
    const line = JSON.stringify({
      type: 'user',
      uuid: 'u2',
      message: { role: 'user', content: '<pasted_content>line one\nline two</pasted_content>' },
    });
    const message = parse(line);
    expect(message?.content).toBe('line one\nline two');
    expect(message?.news).toBeUndefined();
  });
});

test('the greeting a new main is sent is left out of the chat', () => {
  const parse = createConversationLineParser();
  const pasted = `<pasted_content id="1">${composeGreeting('Introduce yourself.')}</pasted_content id="1">`;
  const line = JSON.stringify({ type: 'user', uuid: 'g1', message: { role: 'user', content: pasted } });
  expect(parse(line)).toBeNull();
});
