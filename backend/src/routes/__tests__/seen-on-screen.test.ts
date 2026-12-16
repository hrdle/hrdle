import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardGroupOf } from '../../../../shared/board-groups';
import { IDENTITY } from '../../../../shared/identity';
import { backend } from '../../services/backend';
import type { SessionInfo, SessionPane } from '../../services/backend/types';
import { buildSessionsList } from '../../services/session-list';
import { activeMuxConnections, type MuxData } from '../mux/connections';
import { muxClose, muxMessage } from '../terminal-mux';

/**
 * What a page shows decides what is unseen, end to end: the message a page
 * sends in, the session list every device and the glasses read out.
 */

const savedDir = process.env[IDENTITY.dataDirEnv];
const savedMain = process.env.HRDLE_MAIN;
let dir: string;
let listed: SessionInfo[] = [];
let list: ReturnType<typeof spyOn>;
let blocks = 0;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'seen-on-screen-'));
  process.env[IDENTITY.dataDirEnv] = dir;
  process.env.HRDLE_MAIN = '0';
  list = spyOn(backend, 'listSessions').mockImplementation(async () => listed);
});
afterAll(() => {
  list.mockRestore();
  if (savedDir === undefined) delete process.env[IDENTITY.dataDirEnv];
  else process.env[IDENTITY.dataDirEnv] = savedDir;
  if (savedMain === undefined) delete process.env.HRDLE_MAIN;
  else process.env.HRDLE_MAIN = savedMain;
  rmSync(dir, { recursive: true, force: true });
});

/** Ids are never reused, so one test's marks say nothing about another's. */
function blockId(): string {
  blocks++;
  return `block:00000000-0000-7000-8000-${String(blocks).padStart(12, '0')}`;
}

const claude = (id: string, over: Partial<SessionPane> = {}): SessionPane => ({
  blockId: id,
  command: 'claude',
  path: '/nowhere',
  agent: 'claude',
  agentStatus: 'done',
  finishedAt: Date.now() - 1000,
  isActive: true,
  ...over,
});

const session = (id: string, ...panes: SessionPane[]): SessionInfo =>
  ({ id, name: id, instanceId: id, createdAt: '2026-12-17T00:00:00.000Z', agent: panes[0].agent, agentStatus: panes[0].agentStatus, blocks: panes }) as SessionInfo;

function connect(over: Partial<MuxData> = {}): ServerWebSocket<MuxData> {
  const ws = {
    data: { mux: true, visitorId: 'v', subscriptions: new Map(), conversationWatchers: new Map(), lastPingAt: Date.now(), ...over } as MuxData,
    send: () => {},
    close: () => {},
  } as unknown as ServerWebSocket<MuxData>;
  activeMuxConnections.add(ws);
  return ws;
}

const say = async (ws: ServerWebSocket<MuxData>, msg: Record<string, unknown>) => {
  await muxMessage(ws, JSON.stringify(msg));
  await Bun.sleep(5);
};
const shows = (ws: ServerWebSocket<MuxData>, ...blockIds: string[]) => say(ws, { type: 'viewing', blockIds });

const groups = async () => Object.fromEntries((await buildSessionsList()).filter((s) => s.state !== 'lost').map((s) => [s.id, boardGroupOf(s)]));

beforeEach(() => {
  listed = [];
});
afterEach(() => activeMuxConnections.clear());

describe('a finish on a screen', () => {
  test('opening the pane moves its session from unseen to idle, and the next finish moves it back', async () => {
    const a = blockId();
    listed = [session('s1', claude(a))];
    expect(await groups()).toEqual({ s1: 'unseen' });

    const phone = connect();
    await shows(phone, a);
    expect(await groups()).toEqual({ s1: 'idle' });
    await shows(phone);
    expect(await groups()).toEqual({ s1: 'idle' });

    listed = [session('s1', claude(a, { finishedAt: Date.now() + 10 * 60_000 }))];
    expect(await groups()).toEqual({ s1: 'unseen' });
  });

  test('another pane of the session keeps it unseen', async () => {
    const [a, b] = [blockId(), blockId()];
    listed = [session('s1', claude(a), claude(b))];
    await shows(connect(), a);
    const [s] = await buildSessionsList();
    expect(s.blocks?.map((p) => p.unseen)).toEqual([undefined, true]);
    expect(boardGroupOf(s)).toBe('unseen');
  });

  test('a finish in front of someone is never unseen, even when they leave at once', async () => {
    const a = blockId();
    const phone = connect();
    listed = [session('s1', claude(a, { agentStatus: 'working', finishedAt: undefined }))];
    await shows(phone, a);
    listed = [session('s1', claude(a, { finishedAt: Date.now() }))];
    await shows(phone);
    expect(await groups()).toEqual({ s1: 'idle' });
  });

  test('a finish after the page was put away is unseen', async () => {
    const a = blockId();
    const phone = connect();
    listed = [session('s1', claude(a, { agentStatus: 'working', finishedAt: undefined }))];
    await shows(phone, a);
    await shows(phone);
    listed = [session('s1', claude(a, { finishedAt: Date.now() }))];
    expect(await groups()).toEqual({ s1: 'unseen' });
  });

  test('a page that stopped answering sees nothing', async () => {
    const a = blockId();
    const phone = connect();
    await shows(phone, a);
    phone.data.lastPingAt = Date.now() - 60_000;
    listed = [session('s1', claude(a))];
    expect(await groups()).toEqual({ s1: 'unseen' });
    muxClose(phone, 1006, '');
    await Bun.sleep(5);
    expect(await groups()).toEqual({ s1: 'unseen' });
  });

  test('looking at a question does not answer it', async () => {
    const a = blockId();
    listed = [session('s1', claude(a, { agentStatus: 'blocked', finishedAt: undefined }))];
    await shows(connect(), a);
    expect(await groups()).toEqual({ s1: 'needsYou' });
  });

  test('a program that is not an agent is seen the same way', async () => {
    const a = blockId();
    const finishedAt = Date.now() - 1000;
    const kimi = { agent: undefined, agentStatus: undefined, finishedAt, programStatus: { app: 'kimi-code', status: 'done' as const, finishedAt } };
    listed = [{ ...session('s1', claude(a, kimi)), programStatus: kimi.programStatus }];
    expect(await groups()).toEqual({ s1: 'unseen' });
    await shows(connect(), a);
    expect(await groups()).toEqual({ s1: 'idle' });
  });
});

describe('the glasses', () => {
  const glasses = () => connect({ isGlasses: true, onGlasses: true });

  test('a session picked with the ring is seen where one agent runs', async () => {
    const [a, b, c] = [blockId(), blockId(), blockId()];
    listed = [session('s1', claude(a)), session('s2', claude(b), claude(c))];
    const ws = glasses();
    await say(ws, { type: 'glasses-focus', sessionId: 's1' });
    await say(ws, { type: 'glasses-focus', sessionId: 's2' });
    expect(await groups()).toEqual({ s1: 'idle', s2: 'unseen' });
  });

  test('the simulator is nobody', async () => {
    const a = blockId();
    listed = [session('s1', claude(a))];
    await say(connect({ isGlasses: true, onGlasses: false }), { type: 'glasses-focus', sessionId: 's1' });
    expect(await groups()).toEqual({ s1: 'unseen' });
  });
});
