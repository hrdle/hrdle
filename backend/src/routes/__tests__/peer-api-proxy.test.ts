import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { IDENTITY } from '../../../../shared/identity';

/**
 * `/api/peers/:peerId/<path>` is `/api/<path>` on that peer. The peer registry
 * is a file in the data directory, so a temp one is taken before the import.
 */
process.env[IDENTITY.dataDirEnv] = mkdtempSync(join(tmpdir(), 'peer-api-'));

const { peers, setLocalApi } = await import('../peers');
const { issueMediaTicket, validMediaTicket } = await import('../../services/media-ticket');
const { createPeer, deletePeer } = await import('../../services/peer-registry');

const realFetch = globalThis.fetch;
const created: string[] = [];

interface Seen {
  url: string;
  method: string;
  headers: Headers;
}

function stubFetch(response: () => Response = () => Response.json({ ok: true })): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers) });
    return response();
  }) as typeof fetch;
  return seen;
}

async function addPeer() {
  const peer = await createPeer({ nickname: 'MAC', url: 'https://mac.example.ts.net', wsToken: 'tok' });
  created.push(peer.id);
  return peer;
}

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const id of created.splice(0)) await deletePeer(id);
});

describe('the peer proxy', () => {
  test('a file request reaches the same path on the peer, with its token', async () => {
    const peer = await addPeer();
    const seen = stubFetch();
    const res = await peers.request(`/${peer.id}/files/git-changes?dir=%2Fhome%2Fu%2Fp`);
    expect(res.status).toBe(200);
    expect(seen[0].url).toBe('https://mac.example.ts.net/api/files/git-changes?dir=%2Fhome%2Fu%2Fp');
    expect(seen[0].headers.get('Authorization')).toBe('Bearer tok');
  });

  test('a range request keeps its Range, so media on a peer can be seeked', async () => {
    const peer = await addPeer();
    const seen = stubFetch(() => new Response('ab', { status: 206 }));
    const res = await peers.request(`/${peer.id}/files/raw?path=%2Fv.mp4`, { headers: { Range: 'bytes=0-1' } });
    expect(res.status).toBe(206);
    expect(seen[0].headers.get('Range')).toBe('bytes=0-1');
  });

  test('a ticket for a file on a peer reaches the peer as the same path', async () => {
    const peer = await addPeer();
    const seen = stubFetch();
    const path = '/tmp/動画 a+b&c=d#e?100%.mp4';
    const url = `/api/peers/${peer.id}/files/raw?path=${encodeURIComponent(path)}`;
    const request = new Request(`http://localhost${url}&ticket=${issueMediaTicket(url, 'secret')}`);
    expect(validMediaTicket(request, 'secret')).toBe(true);
    await new Hono().route('/api/peers', peers).fetch(request);
    const peerApp = new Hono().get('/api/files/raw', (c) => c.text(c.req.query('path') ?? ''));
    expect(await (await peerApp.request(seen[0].url)).text()).toBe(path);
  });

  test('the peer\'s own status comes back, failures included', async () => {
    const peer = await addPeer();
    stubFetch(() => Response.json({ error: 'nope' }, { status: 409 }));
    const res = await peers.request(`/${peer.id}/files/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/x' }),
    });
    expect(res.status).toBe(409);
  });

  test('only the API areas a peer serves are forwarded', async () => {
    const peer = await addPeer();
    const seen = stubFetch();
    expect((await peers.request(`/${peer.id}/auth/login`, { method: 'POST' })).status).toBe(404);
    expect((await peers.request(`/${peer.id}/peers`)).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  test('an unknown peer is 404, and an unreachable one 502', async () => {
    expect((await peers.request('/nope/files/browse')).status).toBe(404);
    const peer = await addPeer();
    stubFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    expect((await peers.request(`/${peer.id}/dashboard`)).status).toBe(502);
  });

  test('this server, asked as the local peer, answers through its own API', async () => {
    const asked: string[] = [];
    setLocalApi((req) => {
      asked.push(new URL(req.url).pathname + new URL(req.url).search);
      return Response.json({ agents: {} });
    });
    const res = await peers.request('/local/agents/availability?x=1');
    expect(res.status).toBe(200);
    expect(asked).toEqual(['/api/agents/availability?x=1']);
  });
});
