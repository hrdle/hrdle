import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../../shared/identity';
import { backend } from '../../../services/backend';
import { blockMoves } from '../../../services/block-moves';
import { activeMuxConnections, type MuxData } from '../connections';
// Loaded for what it registers, as terminal-mux.ts does in the server.
import '../sessions-push';

const savedDir = process.env[IDENTITY.dataDirEnv];
const savedMain = process.env.HRDLE_MAIN;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'push-after-move-'));
  process.env[IDENTITY.dataDirEnv] = dir;
  process.env.HRDLE_MAIN = '0';
});
afterAll(() => {
  if (savedDir === undefined) delete process.env[IDENTITY.dataDirEnv];
  else process.env[IDENTITY.dataDirEnv] = savedDir;
  if (savedMain === undefined) delete process.env.HRDLE_MAIN;
  else process.env.HRDLE_MAIN = savedMain;
  rmSync(dir, { recursive: true, force: true });
});

test('a finished move pushes the session list, read after the cache is dropped', async () => {
  const order: string[] = [];
  const invalidate = spyOn(backend, 'invalidate').mockImplementation(() => { order.push('invalidate'); });
  const list = spyOn(backend, 'listSessions').mockImplementation(async () => { order.push('list'); return []; });
  const pushed = Promise.withResolvers<string>();
  const ws = {
    data: { subscriptions: new Map(), conversationWatchers: new Map(), lastPingAt: Date.now() } as unknown as MuxData,
    send: (raw: string) => pushed.resolve(JSON.parse(raw).type),
  } as unknown as ServerWebSocket<MuxData>;
  activeMuxConnections.add(ws);
  try {
    // Recovering an empty journal ends the way every move does, without a Rex server.
    await Bun.write(join(dir, 'block-moves.json'), JSON.stringify({ inflight: [], emptied: [] }));
    await blockMoves.recover();
    expect(await pushed.promise).toBe('sessions-updated');
    expect(order).toEqual(['invalidate', 'list']);
  } finally {
    activeMuxConnections.delete(ws);
    invalidate.mockRestore();
    list.mockRestore();
  }
});
