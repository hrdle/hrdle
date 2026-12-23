import { afterEach, describe, expect, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import { subscribeGlassesRelay, unsubscribeGlassesRelay } from '../../services/glasses-relay';
import { activeMuxConnections, type MuxData } from '../mux/connections';
import { muxMessage } from '../terminal-mux';

/**
 * Pages and glasses apps outlive a server update, and some still send message
 * types the server no longer knows. Such a message changes nothing and gets no
 * answer, and the connection goes on.
 */
const RETIRED = [
  // Sent by a page after every resize.
  { type: 'pane-demands', sessionId: 's', demands: { '%1': { cols: 80, rows: 24 } } },
  { type: 'resize-block', sessionId: 's', blockId: '%1', cols: 80, rows: 24 },
  { type: 'select-window', sessionId: 's', windowId: 'w1:t1' },
  { type: 'create-window', sessionId: 's' },
  { type: 'close-window', sessionId: 's', windowId: 'w1:t1' },
  // Present in the published glasses app, which never sends it.
  { type: 'unsubscribe-glasses-relay' },
];

let ws: ServerWebSocket<MuxData>;
let sent: Array<{ type: string }>;

function connect(): void {
  sent = [];
  ws = {
    data: { mux: true, visitorId: 'v', subscriptions: new Map(), conversationWatchers: new Map(), lastPingAt: Date.now(), glassesFocusSessionId: 's', glassesFocusAt: 1 } as unknown as MuxData,
    send: (s: string) => sent.push(JSON.parse(s)),
    close: () => {
      throw new Error('closed');
    },
  } as unknown as ServerWebSocket<MuxData>;
  activeMuxConnections.add(ws);
}

afterEach(() => {
  unsubscribeGlassesRelay(ws);
  activeMuxConnections.delete(ws);
});

describe('a message type the server no longer knows', () => {
  for (const frame of RETIRED) {
    test(`${frame.type} is dropped and the connection goes on`, async () => {
      connect();
      await subscribeGlassesRelay(ws, true, 'run-1');
      sent.length = 0;

      await muxMessage(ws, JSON.stringify(frame));
      expect(sent).toEqual([]);
      expect(ws.data.glassesFocusSessionId).toBe('s');

      await muxMessage(ws, JSON.stringify({ type: 'ping', timestamp: 7 }));
      expect(sent.map((m) => m.type)).toEqual(['pong']);
      // Still on the relay: only the socket closing takes it off.
      expect(unsubscribeGlassesRelay(ws)).toEqual({ onDevice: true, instanceId: 'run-1' });
    });
  }
});
