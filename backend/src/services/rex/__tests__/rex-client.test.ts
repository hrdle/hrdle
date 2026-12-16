import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerWebSocket } from 'bun';
import { RexCallError, RexClient, type RexEvent, unwrapEvent } from '../rex-client';
import { randomCases, randomSource } from './random';

/**
 * A stand-in for the Rex server's control endpoint on a Unix socket: it
 * answers `hello` with `welcome`, then every request through `answer`.
 */
interface Request {
  id: string;
  method: string;
  payload: Record<string, unknown>;
}

type Answer = (req: Request) => { payload?: unknown; error?: { code?: string; message?: string } } | 'silent';

function fakeRex(answer: Answer = () => ({ payload: {} })) {
  const dir = mkdtempSync(join(tmpdir(), 'rex-'));
  const socket = join(dir, 's.sock');
  const requests: Request[] = [];
  const clients = new Set<ServerWebSocket<unknown>>();
  const state = { answer, connections: 0, welcome: true };
  const server = Bun.serve({
    unix: socket,
    fetch(req, srv) {
      if (srv.upgrade(req, { headers: { 'Sec-WebSocket-Protocol': 'rex.control.v1' } })) return undefined;
      return new Response('no', { status: 400 });
    },
    websocket: {
      open(ws) {
        clients.add(ws);
        state.connections++;
      },
      close(ws) {
        clients.delete(ws);
      },
      message(ws, raw) {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'hello') {
          if (!state.welcome) return;
          ws.send(JSON.stringify({ type: 'welcome' }));
          return;
        }
        if (msg.type !== 'request') return;
        requests.push(msg);
        const a = state.answer(msg);
        if (a === 'silent') return;
        ws.send(JSON.stringify({ type: 'response', id: msg.id, ...a }));
      },
    },
  });
  return {
    socket,
    requests,
    state,
    get connections() {
      return state.connections;
    },
    event(payload: unknown) {
      for (const c of clients) c.send(JSON.stringify({ type: 'event', payload }));
    },
    dropAll() {
      for (const c of clients) c.close();
    },
    stop() {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const servers: Array<ReturnType<typeof fakeRex>> = [];
const clients: RexClient[] = [];

function setup(answer?: Answer, timeoutMs = 2000) {
  const server = fakeRex(answer);
  servers.push(server);
  const client = new RexClient(() => server.socket, timeoutMs);
  clients.push(client);
  return { server, client };
}

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  for (const s of servers.splice(0)) s.stop();
});

describe('RexClient', () => {
  test('bootstraps with every event in scope before the first call goes out', async () => {
    const { server, client } = setup((req) => ({ payload: req.method === 'server.version' ? { rex_version: '1.0.1' } : {} }));
    expect(await client.call<unknown>('server.version')).toEqual({ rex_version: '1.0.1' });
    expect(server.requests.map((r) => r.method)).toEqual(['session.bootstrap', 'server.version']);
    expect(server.requests[0].payload).toEqual({ event_scope: 'all', attach_session_ids: [] });
  });

  test('keeps one connection for many calls', async () => {
    const { server, client } = setup();
    await Promise.all([client.call('a'), client.call('b'), client.call('c')]);
    await client.call('d');
    expect(server.connections).toBe(1);
  });

  test('a block method goes through block.method with its args', async () => {
    const { server, client } = setup();
    await client.blockCall('s1', 'block:b1', 'write', { data: 'x' });
    expect(server.requests.at(-1)).toMatchObject({
      method: 'block.method',
      payload: { session_id: 's1', block_id: 'block:b1', method: 'write', args: { data: 'x' } },
    });
  });

  test('an error answer names the method that failed', async () => {
    const { client } = setup((req) => (req.method === 'session.destroy' ? { error: { code: 'not_found', message: 'no such session' } } : { payload: {} }));
    const err = await client.call('session.destroy', { session_id: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RexCallError);
    expect((err as RexCallError).method).toBe('session.destroy');
    expect((err as RexCallError).error.code).toBe('not_found');
  });

  test('a call with no answer times out, and the next one still works', async () => {
    const { client } = setup((req) => (req.method === 'slow' ? 'silent' : { payload: { ok: true } }), 100);
    const err = await client.call('slow').catch((e: unknown) => e);
    expect((err as RexCallError).error.code).toBe('timeout');
    expect(await client.call<unknown>('fast')).toEqual({ ok: true });
  });

  test('a failed bootstrap is not remembered: the next call connects again', async () => {
    let fail = true;
    const { server, client } = setup((req) => {
      if (req.method === 'session.bootstrap' && fail) return { error: { code: 'unavailable', message: 'starting' } };
      return { payload: { ok: true } };
    });
    await expect(client.call('server.version')).rejects.toThrow();
    fail = false;
    expect(await client.call<unknown>('server.version')).toEqual({ ok: true });
    expect(server.connections).toBe(2);
  });

  test('a bootstrap that never answers is not remembered either', async () => {
    let silent = true;
    const { client } = setup((req) => (req.method === 'session.bootstrap' && silent ? 'silent' : { payload: { ok: true } }), 100);
    await expect(client.call('server.version')).rejects.toThrow();
    silent = false;
    expect(await client.call<unknown>('server.version')).toEqual({ ok: true });
  });

  test('a dropped connection fails what was waiting, tells listeners, and reconnects', async () => {
    const { server, client } = setup((req) => (req.method === 'hang' ? 'silent' : { payload: {} }));
    const events: RexEvent[] = [];
    client.onEvent((ev) => events.push(ev));
    await client.call('server.version');
    const hanging = client.call('hang').catch((e: unknown) => e);
    await until(() => server.requests.some((r) => r.method === 'hang'));
    server.dropAll();
    expect(await hanging).toBeInstanceOf(Error);
    await until(() => events.some((e) => e.type === 'connection_lost'));
    await client.call('server.version');
    expect(server.connections).toBe(2);
  });

  test('while someone listens, a dropped connection is reopened with no call made', async () => {
    const { server, client } = setup();
    const events: RexEvent[] = [];
    client.onEvent((ev) => events.push(ev));
    await client.call('server.version');
    server.dropAll();
    await until(() => events.some((e) => e.type === 'connection_restored'), 3000);
    expect(server.connections).toBe(2);
  });

  test('a reconnect that fails is tried again', async () => {
    const { server, client } = setup(undefined, 300);
    const events: RexEvent[] = [];
    client.onEvent((ev) => events.push(ev));
    await client.call('server.version');
    server.state.welcome = false;
    server.dropAll();
    await until(() => server.connections >= 3, 5000);
    server.state.welcome = true;
    await until(() => events.some((e) => e.type === 'connection_restored'), 8000);
  }, 15000);

  test('with nobody listening, a drop is not retried on its own', async () => {
    const { server, client } = setup();
    await client.call('server.version');
    server.dropAll();
    await new Promise((r) => setTimeout(r, 1300));
    expect(server.connections).toBe(1);
  });

  test('a server that never says welcome fails the call instead of holding it', async () => {
    const { server, client } = setup(undefined, 300);
    server.state.welcome = false;
    expect(await client.call('server.version').catch((e: unknown) => e)).toBeInstanceOf(RexCallError);
  });

  test('whatever went wrong before, once the server is well events arrive with no call made, and calls work', async () => {
    const { below, pick } = randomSource();
    const steps = Array.from({ length: randomCases(40) }, () => [
      ...(below(4) ? [] : ['refuse' as const]),
      'call' as const,
      ...Array.from({ length: below(4) }, () => pick(['refuse', 'accept', 'drop', 'call'] as const)),
    ]);
    const recovers = async (plan: (typeof steps)[number]): Promise<string[]> => {
      let well = true;
      const { server, client } = setup(() => (well ? { payload: {} } : { error: { message: 'down' } }), 500);
      let heard = false;
      client.onEvent((ev) => {
        if (ev.type === 'window_created') heard = true;
      });
      for (const step of plan) {
        if (step === 'call') await client.call('x').catch(() => {});
        else if (step === 'drop') {
          server.dropAll();
          await new Promise((r) => setTimeout(r, 15));
        } else well = step === 'accept';
      }
      well = true;
      // Retries back off 1s, 2s, 4s: a plan this short leaves the next one within that.
      const arrived = await until(() => {
        server.event({ type: 'window_created' });
        return heard;
      }, 9000).then(() => true, () => false);
      const answered = await client.call('x').then(() => true, () => false);
      return [...(arrived ? [] : [`no event after ${plan.join(' -> ')}`]), ...(answered ? [] : [`no answer after ${plan.join(' -> ')}`])];
    };
    const broken = (await Promise.all(steps.map(recovers))).flat();
    expect(broken.sort((a, b) => a.length - b.length).slice(0, 5)).toEqual([]);
  }, 20_000);

  test('attach joins a session once, and again after a reconnect', async () => {
    const { server, client } = setup();
    await client.attach('s1');
    await client.attach('s1');
    expect(server.requests.filter((r) => r.method === 'session.attach')).toHaveLength(1);
    server.dropAll();
    const lost = new Promise<void>((r) => client.onEvent((ev) => ev.type === 'connection_lost' && r()));
    await lost;
    await client.attach('s1');
    expect(server.requests.filter((r) => r.method === 'session.attach')).toHaveLength(2);
  });

  test('events reach listeners unwrapped, and a throwing listener does not stop the others', async () => {
    const { server, client } = setup();
    const seen: RexEvent[] = [];
    client.onEvent(() => {
      throw new Error('listener bug');
    });
    const off = client.onEvent((ev) => seen.push(ev));
    await client.call('server.version');
    server.event({
      type: 'session_event',
      payload: { session_id: 's1', event: { type: 'block_event', payload: { block_id: 'block:b', name: 'child_exited', payload: { code: 0 } } } },
    });
    await until(() => seen.length === 1);
    expect(seen[0]).toEqual({ type: 'block_event', sessionId: 's1', blockId: 'block:b', name: 'child_exited', payload: { code: 0 } });
    off();
    server.event({ type: 'server_event', payload: {} });
    await client.call('server.version');
    expect(seen).toHaveLength(1);
  });

  test('a throwing listener does not stop connection_lost reaching the others', async () => {
    const { server, client } = setup();
    const seen: RexEvent[] = [];
    client.onEvent(() => {
      throw new Error('listener bug');
    });
    client.onEvent((ev) => seen.push(ev));
    await client.call('server.version');
    server.dropAll();
    await until(() => seen.some((e) => e.type === 'connection_lost'));
  });
});

describe('unwrapEvent', () => {
  test('a server-level event keeps its own type', () => {
    expect(unwrapEvent({ payload: { type: 'session_created', payload: { session_id: 's' } } })).toEqual({
      type: 'session_created',
      payload: { session_id: 's' },
    });
  });

  test('a session event is unwrapped to the event inside it', () => {
    expect(
      unwrapEvent({ payload: { type: 'session_event', payload: { session_id: 's', event: { type: 'window_created', payload: { window_id: 'w' } } } } }),
    ).toEqual({ type: 'window_created', sessionId: 's', payload: { window_id: 'w' } });
  });

  test('anything without a type is dropped', () => {
    expect(unwrapEvent({})).toBeNull();
    expect(unwrapEvent({ payload: { type: 'session_event', payload: { session_id: 's' } } })).toBeNull();
  });
});
