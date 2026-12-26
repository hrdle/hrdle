import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../../shared/identity';
import { backend } from '../../../services/backend';
import type { SessionInfo } from '../../../services/backend/types';
import { blockMoves } from '../../../services/block-moves';
import { buildSessionsList } from '../../../services/session-list';
import { removeLastKnownSession } from '../../../services/session-metadata';
import { activeMuxConnections, type MuxData } from '../connections';
// Loaded for what it registers, as terminal-mux.ts does in the server.
import '../sessions-push';

const savedDir = process.env[IDENTITY.dataDirEnv];
const savedMain = process.env.HRDLE_MAIN;
const READ_AFTER_THE_MOVE = 'session:00000000-0000-7000-8000-00000000aaaa';
let dir: string;
let dropped = false;
let invalidate: ReturnType<typeof spyOn>;
let list: ReturnType<typeof spyOn>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'push-after-move-'));
  process.env[IDENTITY.dataDirEnv] = dir;
  process.env.HRDLE_MAIN = '0';
  invalidate = spyOn(backend, 'invalidate').mockImplementation(() => { dropped = true; });
  list = spyOn(backend, 'listSessions').mockImplementation(async () =>
    dropped ? [{ id: READ_AFTER_THE_MOVE, name: 'moved' } as SessionInfo] : []);
  // Another file's push may still be building, and there is one queue of builds
  // per process: its frame must not be taken for the move's.
  await buildSessionsList();
});
afterAll(async () => {
  // A build saves what it saw without waiting for it. That has to land in the
  // temporary directory, so wait behind it on the same lock.
  await removeLastKnownSession('none');
  invalidate.mockRestore();
  list.mockRestore();
  if (savedDir === undefined) delete process.env[IDENTITY.dataDirEnv];
  else process.env[IDENTITY.dataDirEnv] = savedDir;
  if (savedMain === undefined) delete process.env.HRDLE_MAIN;
  else process.env.HRDLE_MAIN = savedMain;
  rmSync(dir, { recursive: true, force: true });
});

test('a finished move pushes the session list, read after the cache is dropped', async () => {
  const pushed = Promise.withResolvers<{ type: string; sessions: Array<{ id: string }> }>();
  const ws = {
    data: { subscriptions: new Map(), conversationWatchers: new Map(), lastPingAt: Date.now() } as unknown as MuxData,
    send: (raw: string) => pushed.resolve(JSON.parse(raw)),
  } as unknown as ServerWebSocket<MuxData>;
  activeMuxConnections.add(ws);
  try {
    // Recovering an empty journal ends the way every move does, without a Rex server.
    await Bun.write(join(dir, 'block-moves.json'), JSON.stringify({ inflight: [], emptied: [] }));
    await blockMoves.recover();
    const frame = await pushed.promise;
    expect(frame.type).toBe('sessions-updated');
    expect(frame.sessions.map((s) => s.id)).toContain(READ_AFTER_THE_MOVE);
  } finally {
    activeMuxConnections.delete(ws);
  }
});
