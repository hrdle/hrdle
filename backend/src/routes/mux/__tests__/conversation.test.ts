import { afterEach, describe, expect, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import type { ConversationWatcher } from '../../../services/conversation-watcher';
import { activeMuxConnections, type MuxData } from '../connections';
import {
  type ConversationDeps,
  handleLoadOlderConversation,
  handleSubscribeConversation,
  handleUnsubscribeConversation,
} from '../conversation';

/** A watcher whose transcript read finishes when the test says so. */
function fakeWatcher() {
  let finish: (messages: unknown[]) => void = () => {};
  const w = {
    stopped: false,
    updates: [] as Array<(m: unknown[]) => void>,
    start: () => new Promise<unknown[]>((r) => { finish = r; }),
    finish: (messages: unknown[] = []) => finish(messages),
    stop() { w.stopped = true; },
    onFound: () => () => {},
    onUpdate(l: (m: unknown[]) => void) { w.updates.push(l); return () => {}; },
    getCcSessionId: () => 'cc',
    getOlderCursor: () => 500 as number | undefined,
    readOlder: async (cursor: number) =>
      cursor === 500 ? { messages: [{ id: 'old', role: 'user', content: 'older' }], olderCursor: 200 } : { messages: [] },
  };
  return w;
}

function setup() {
  const sent: Array<{ type: string }> = [];
  const ws = {
    data: { conversationWatchers: new Map() },
    send: (s: string) => sent.push(JSON.parse(s)),
  } as unknown as ServerWebSocket<MuxData>;
  activeMuxConnections.add(ws);
  const watchers: Array<ReturnType<typeof fakeWatcher>> = [];
  const deps: ConversationDeps = {
    listSessions: async () =>
      [{ id: 's1', name: 's1', currentPath: '/work', blocks: [{ agentSessionId: 'a1', path: '/work' }] }] as never,
    createWatcher: () => {
      const w = fakeWatcher();
      watchers.push(w);
      return w as unknown as ConversationWatcher;
    },
  };
  return { ws, sent, watchers, deps };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => activeMuxConnections.clear());

describe('conversation subscriptions', () => {
  test('subscribe, unsubscribe and subscribe again in a burst leave one watcher sending', async () => {
    const { ws, sent, watchers, deps } = setup();
    const first = handleSubscribeConversation(ws, 's1', 'a1', deps);
    await flush();
    handleUnsubscribeConversation(ws, 's1', 'a1');
    const second = handleSubscribeConversation(ws, 's1', 'a1', deps);
    await flush();
    watchers[0].finish();
    watchers[1].finish();
    await Promise.all([first, second]);

    expect(watchers).toHaveLength(2);
    expect(watchers[0].stopped).toBe(true);
    expect(watchers[0].updates).toHaveLength(0);
    expect(watchers[1].stopped).toBe(false);
    expect(watchers[1].updates).toHaveLength(1);
    expect(ws.data.conversationWatchers.size).toBe(1);
    expect(sent.filter((m) => m.type === 'initial-conversation')).toHaveLength(1);
  });

  test('an unsubscribe while the transcript is still being read keeps nothing running', async () => {
    const { ws, sent, watchers, deps } = setup();
    const pending = handleSubscribeConversation(ws, 's1', 'a1', deps);
    await flush();
    handleUnsubscribeConversation(ws, 's1', 'a1');
    watchers[0].finish();
    await pending;

    expect(watchers[0].stopped).toBe(true);
    expect(ws.data.conversationWatchers.size).toBe(0);
    expect(sent.filter((m) => m.type === 'initial-conversation')).toHaveLength(0);
  });

  test('two panes of one session keep a watcher each', async () => {
    const { ws, watchers, deps } = setup();
    const a = handleSubscribeConversation(ws, 's1', 'a1', deps);
    const b = handleSubscribeConversation(ws, 's1', 'a2', deps);
    await flush();
    for (const w of watchers) w.finish();
    await Promise.all([a, b]);

    expect(watchers.every((w) => !w.stopped)).toBe(true);
    expect(ws.data.conversationWatchers.size).toBe(2);
  });

  test('the end of the conversation says where the page above it is read from', async () => {
    const { ws, sent, watchers, deps } = setup();
    const pending = handleSubscribeConversation(ws, 's1', 'a1', deps);
    await flush();
    watchers[0].finish();
    await pending;
    expect(sent.find((m) => m.type === 'initial-conversation')).toMatchObject({ olderCursor: 500 });

    await handleLoadOlderConversation(ws, 's1', 'a1', 500);
    expect(sent.at(-1)).toEqual({
      type: 'older-conversation',
      sessionId: 's1',
      agentSessionId: 'a1',
      cursor: 500,
      messages: [{ id: 'old', role: 'user', content: 'older' }],
      olderCursor: 200,
    } as never);
  });

  test('a page asked for without a subscription is answered with nothing above it', async () => {
    const { ws, sent } = setup();
    await handleLoadOlderConversation(ws, 's1', 'a1', 500);
    expect(sent.at(-1)).toEqual({ type: 'older-conversation', sessionId: 's1', agentSessionId: 'a1', cursor: 500, messages: [] } as never);
  });
});
