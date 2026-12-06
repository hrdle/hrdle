import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { IDENTITY } from '../../../../shared/identity';

/**
 * A peer's spaces are read through this server, because the chat that links
 * them is a peer's chat shown here. Asked of this server's own `/api/main`,
 * the answer is a different machine's spaces, with nothing to say so.
 *
 * The peer registry is a file in the data dir, so the temp dir is taken
 * before the import.
 */
process.env[IDENTITY.dataDirEnv] = mkdtempSync(join(tmpdir(), 'peer-main-proxy-'));

const { peers } = await import('../peers');
const { createPeer, deletePeer } = await import('../../services/peer-registry');

const app = new Hono().route('/api/peers', peers);
const realFetch = globalThis.fetch;
const created: string[] = [];

interface SeenRequest {
  url: string;
  method: string;
  auth: string | null;
}

function stubFetch(response: () => Response): SeenRequest[] {
  const seen: SeenRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input instanceof Request ? input.url : input),
      method: init?.method ?? 'GET',
      auth: new Headers(init?.headers).get('Authorization'),
    });
    return response();
  }) as typeof fetch;
  return seen;
}

async function addPeer() {
  const peer = await createPeer({ nickname: 'MAC', url: 'https://mac.example.ts.net', wsToken: 'token' });
  created.push(peer.id);
  return peer;
}

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const id of created.splice(0)) await deletePeer(id);
});

describe('peer main and spaces proxy', () => {
  test('the spaces list is the peer one, asked with its token', async () => {
    const peer = await addPeer();
    const seen = stubFetch(() => Response.json({ spaces: [], hidden: [] }));

    const res = await app.request(`/api/peers/${peer.id}/main/spaces`);

    expect(res.status).toBe(200);
    expect(seen).toEqual([{ url: 'https://mac.example.ts.net/api/main/spaces', method: 'GET', auth: 'Bearer token' }]);
  });

  test('a space screenshot keeps its query', async () => {
    const peer = await addPeer();
    const seen = stubFetch(() => new Response('png', { headers: { 'content-type': 'image/png' } }));

    const res = await app.request(`/api/peers/${peer.id}/main/spaces/habits/screenshot?v=2026-12-06`);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(seen[0].url).toBe('https://mac.example.ts.net/api/main/spaces/habits/screenshot?v=2026-12-06');
  });

  test('opening a space hands back the peer own spaces URL untouched', async () => {
    const peer = await addPeer();
    const answer = { url: 'https://mac.example.ts.net:5926/spaces/habits/', page: 'https://mac.example.ts.net:5926/spaces/habits/' };
    stubFetch(() => Response.json(answer));

    const res = await app.request(`/api/peers/${peer.id}/main/spaces/habits/open`);

    expect(await res.json()).toEqual(answer);
  });

  test('changes to the list go to the peer with their method', async () => {
    const peer = await addPeer();
    const seen = stubFetch(() => Response.json({ spaces: [], hidden: [] }));

    await app.request(`/api/peers/${peer.id}/main/spaces/habits/hidden`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden: true }),
    });
    await app.request(`/api/peers/${peer.id}/main/spaces/habits`, { method: 'DELETE' });

    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'PUT https://mac.example.ts.net/api/main/spaces/habits/hidden',
      'DELETE https://mac.example.ts.net/api/main/spaces/habits',
    ]);
  });

  test('the peer main settings, for its workspace id', async () => {
    const peer = await addPeer();
    const seen = stubFetch(() => Response.json({ available: true, enabled: true, workspaceId: 'w5Q' }));

    const res = await app.request(`/api/peers/${peer.id}/main`);

    expect((await res.json()).workspaceId).toBe('w5Q');
    expect(seen[0].url).toBe('https://mac.example.ts.net/api/main');
  });

  test('an unknown peer is a 404, not this server', async () => {
    const seen = stubFetch(() => Response.json({}));

    const res = await app.request('/api/peers/p_missing/main/spaces');

    expect(res.status).toBe(404);
    expect(seen).toHaveLength(0);
  });
});
