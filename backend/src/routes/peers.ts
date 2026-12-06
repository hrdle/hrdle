import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import {
  PeerCreateSchema,
  PeerUpdateSchema,
  PeerOrderSchema,
  LOCAL_PEER_ID,
  SELF_PEER_URL,
  type PeerClientView,
  type PeerStatus,
  type PeerSession,
  type PeerSessionsResponse,
  type ExtendedSessionResponse,
  type PeerHistoryProject,
  type PeerHistoryProjectsResponse,
} from '../../../shared/types';
import {
  listPeers,
  createPeer,
  updatePeer,
  deletePeer,
  setPeerOrder,
  type StoredPeer,
} from '../services/peer-registry';
import { loginToPeer, verifyPeer, peerFetch, PeerAuthError } from '../services/peer-auth';
import { isSafePeerUrl } from '../services/peer-url';
import { isPeerSessionId } from '../services/peer-sessions';
import { discoverPeers } from '../services/peer-discovery';
import { buildSessionsList } from '../services/session-list';
import { agentHistoryProviders, sessionHistoryService } from './conversations';

export const peers = new Hono();

function toClientView(peer: StoredPeer & {
  wsToken?: string;
  lastSeenAt?: string;
  lastErrorAt?: string;
  lastErrorMessage?: string;
}): PeerClientView {
  const status: PeerStatus = peer.id === LOCAL_PEER_ID
    ? 'online'
    : peer.lastErrorMessage
      ? (peer.lastErrorMessage === 'unauthorized' ? 'unauthorized' : 'offline')
      : peer.lastSeenAt
        ? 'online'
        : 'unknown';

  return {
    id: peer.id,
    nickname: peer.nickname,
    url: peer.url,
    color: peer.color,
    order: peer.order,
    wsToken: peer.id === LOCAL_PEER_ID ? undefined : peer.wsToken,
    status,
    lastSeenAt: peer.lastSeenAt,
    errorMessage: peer.lastErrorMessage,
  };
}

// GET /api/peers - list peers (including self)
peers.get('/', async (c) => {
  const all = await listPeers();
  return c.json({ peers: all.map(toClientView) });
});

// GET /api/peers/discover - find peers running hrdle on the Tailscale tailnet
peers.get('/discover', async (c) => {
  const discovered = await discoverPeers();
  return c.json({ discovered });
});

// POST /api/peers - add a peer
peers.post('/', zValidator('json', PeerCreateSchema), async (c) => {
  const { nickname, url, password, color } = c.req.valid('json');

  // Always probe connectivity and log in before registering
  let token: string;
  try {
    token = await loginToPeer(url, password);
  } catch (err) {
    if (err instanceof PeerAuthError) {
      return c.json({ error: err.message, code: 'PEER_AUTH_FAILED' }, 400);
    }
    return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
  }

  const peer = await createPeer({ nickname, url, color, wsToken: token });
  return c.json({ peer: toClientView(peer) });
});

// PATCH /api/peers/:id - update nickname/color/password
peers.patch('/:id', zValidator('json', PeerUpdateSchema), async (c) => {
  const id = c.req.param('id');
  const { nickname, color, password } = c.req.valid('json');

  let wsToken: string | undefined;
  if (password) {
    const peer = (await listPeers()).find(p => p.id === id);
    if (!peer || peer.id === LOCAL_PEER_ID) {
      return c.json({ error: 'Peer not found or is local' }, 404);
    }
    try {
      wsToken = await loginToPeer(peer.url, password);
    } catch (err) {
      if (err instanceof PeerAuthError) {
        return c.json({ error: err.message, code: 'PEER_AUTH_FAILED' }, 400);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  }

  const peer = await updatePeer(id, { nickname, color, wsToken });
  if (!peer) return c.json({ error: 'Peer not found' }, 404);
  return c.json({ peer: toClientView(peer) });
});

// DELETE /api/peers/:id
peers.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (id === LOCAL_PEER_ID) {
    return c.json({ error: 'Cannot delete local peer' }, 400);
  }
  const deleted = await deletePeer(id);
  if (!deleted) return c.json({ error: 'Peer not found' }, 404);
  return c.json({ success: true });
});

// PUT /api/peers/order - reorder peers
peers.put('/order', zValidator('json', PeerOrderSchema), async (c) => {
  const { order } = c.req.valid('json');
  await setPeerOrder(order);
  return c.json({ success: true });
});

// POST /api/peers/:id/verify - check connectivity
peers.post('/:id/verify', async (c) => {
  const id = c.req.param('id');
  const peer = await listPeers().then(ps => ps.find(p => p.id === id));
  if (!peer) return c.json({ error: 'Peer not found' }, 404);
  if (peer.id === LOCAL_PEER_ID) {
    return c.json({ status: 'online', latencyMs: 0 });
  }
  const result = await verifyPeer(peer.id, peer.url, peer.wsToken);
  if (result.ok) {
    return c.json({ status: 'online', latencyMs: result.latencyMs });
  }
  return c.json({
    status: result.status === 401 ? 'unauthorized' : 'offline',
    message: result.message,
  });
});

// -----------------------------------------------------------------------------
// Project aggregation
// Fetches every peer's `/api/projects` in parallel and merges them.
// dirName can collide across peers, so the peer info always rides along and the
// client identifies a project by the composite (peerId, dirName) key.
// -----------------------------------------------------------------------------

interface HistoryProjectsResp {
  projects: Array<{
    dirName: string;
    projectPath: string;
    projectName: string;
    sessionCount: number;
    latestModified?: string;
  }>;
}

async function buildLocalHistoryProjects(): Promise<HistoryProjectsResp['projects']> {
  const [claudeProjects, ...agentProjects] = await Promise.all([
    sessionHistoryService.getProjects(),
    ...Object.values(agentHistoryProviders).map(p => p.getProjects()),
  ]);
  const byDir = new Map<string, HistoryProjectsResp['projects'][number]>();
  for (const p of claudeProjects) byDir.set(p.dirName, p);
  for (const p of agentProjects.flat()) {
    const existing = byDir.get(p.dirName);
    if (existing) {
      existing.sessionCount += p.sessionCount;
      if (!existing.latestModified || (p.latestModified && p.latestModified > existing.latestModified)) {
        existing.latestModified = p.latestModified;
      }
    } else {
      byDir.set(p.dirName, p);
    }
  }
  return Array.from(byDir.values()).sort((a, b) => a.projectName.localeCompare(b.projectName));
}

// A peer that errored within this window is skipped on the next fanout so a
// single offline peer doesn't make every history load wait the full peerFetch
// timeout. An explicit verify (recordPeerSuccess) or the cooldown expiring lets
// it back in.
const PEER_ERROR_COOLDOWN_MS = 60_000;
const PEER_LIST_TIMEOUT_MS = 2_500;

function peerRecentlyFailed(peer: { lastErrorAt?: string }): boolean {
  if (!peer.lastErrorAt) return false;
  const ts = new Date(peer.lastErrorAt).getTime();
  return !Number.isNaN(ts) && Date.now() - ts < PEER_ERROR_COOLDOWN_MS;
}

// GET /api/peers/projects - merge the projects of every peer
peers.get('/projects', async (c) => {
  const allPeers = await listPeers();
  const errors: { peerId: string; message: string }[] = [];

  const results = await Promise.all(allPeers.map(async (peer): Promise<PeerHistoryProject[]> => {
    try {
      let projects: HistoryProjectsResp['projects'];
      if (peer.url === SELF_PEER_URL) {
        projects = await buildLocalHistoryProjects();
      } else if (peerRecentlyFailed(peer)) {
        // Known-down peer: don't block the local list on its timeout.
        errors.push({ peerId: peer.id, message: peer.lastErrorMessage || 'offline (skipped)' });
        return [];
      } else {
        // Short timeout: the project list is interactive and must not hang on a
        // peer that's gone unreachable since the cooldown window.
        const res = await peerFetch(
          peer.id,
          peer.url,
          peer.wsToken,
          '/api/projects',
          undefined,
          PEER_LIST_TIMEOUT_MS,
        );
        if (!res.ok) {
          errors.push({ peerId: peer.id, message: `HTTP ${res.status}` });
          return [];
        }
        const data = (await res.json()) as HistoryProjectsResp;
        if (!Array.isArray(data.projects)) {
          errors.push({ peerId: peer.id, message: 'Invalid response' });
          return [];
        }
        projects = data.projects;
      }
      return projects.map(p => ({
        ...p,
        peerId: peer.id,
        peerNickname: peer.nickname,
        peerColor: peer.color,
      }));
    } catch (err) {
      errors.push({ peerId: peer.id, message: err instanceof Error ? err.message : 'Fetch failed' });
      return [];
    }
  }));

  const merged = results.flat();
  const response: PeerHistoryProjectsResponse = errors.length > 0
    ? { projects: merged, errors }
    : { projects: merged };
  return c.json(response);
});

// GET /api/peers/sessions - merge and return the session list of every peer
peers.get('/sessions', async (c) => {
  const allPeers = await listPeers();
  const errors: { peerId: string; message: string }[] = [];

  const results = await Promise.all(allPeers.map(async (peer): Promise<PeerSession[]> => {
    const enrich = (s: ExtendedSessionResponse): PeerSession => ({
      ...s,
      peerId: peer.id,
      peerNickname: peer.nickname,
      peerColor: peer.color,
    });

    if (peer.url === SELF_PEER_URL) {
      try {
        const local = await buildSessionsList();
        return local.map(enrich);
      } catch (err) {
        errors.push({ peerId: peer.id, message: err instanceof Error ? err.message : 'Local sessions failed' });
        return [];
      }
    }

    try {
      // `?local=1`: that host's own sessions. `/api/sessions` answers with the
      // peers' sessions too by default (for the glasses), so without it the
      // peer would hand back this server's own sessions and they would show twice.
      const res = await peerFetch(peer.id, peer.url, peer.wsToken, '/api/sessions?local=1');
      if (!res.ok) {
        errors.push({ peerId: peer.id, message: `HTTP ${res.status}` });
        return [];
      }
      const data = (await res.json()) as { sessions?: ExtendedSessionResponse[] };
      if (!data || !Array.isArray(data.sessions)) {
        errors.push({ peerId: peer.id, message: 'Invalid response' });
        return [];
      }
      // A peer from before `?local=1` still answers with a merged list; its
      // borrowed sessions are not this server's to show.
      return data.sessions.filter(s => !isPeerSessionId(s.id)).map(enrich);
    } catch (err) {
      errors.push({ peerId: peer.id, message: err instanceof Error ? err.message : 'Fetch failed' });
      return [];
    }
  }));

  const merged = results.flat();
  const response: PeerSessionsResponse = errors.length > 0
    ? { sessions: merged, errors }
    : { sessions: merged };
  return c.json(response);
});

// -----------------------------------------------------------------------------
// One proxy for everything else
// -----------------------------------------------------------------------------
// `/api/peers/:peerId/<path>` is `/api/<path>` on that peer, with its token:
// the same API, wherever the session or the files live. This server itself is
// a peer too (`local`), and is asked the same way, through its own API with
// the caller's own credentials.

// We bypass peerFetch (5s timeout) so that streamed responses such as
// /files/raw on a large image or video don't get cut off mid-flight.

const PROXIED_AREAS = new Set(['sessions', 'conversations', 'projects', 'prompts', 'files', 'images', 'dashboard', 'agents', 'main']);

type LocalApi = (req: Request) => Response | Promise<Response>;
let localApi: LocalApi | null = null;

/** The app itself, for a request addressed to this server as a peer. */
export function setLocalApi(api: LocalApi): void {
  localApi = api;
}

function normalizePeerBaseUrl(u: string): string {
  return u.replace(/\/+$/, '');
}

async function proxyPeerApi(c: Context): Promise<Response> {
  const peerId = c.req.param('peerId');
  const peer = (await listPeers()).find(p => p.id === peerId);
  if (!peer) return c.json({ error: 'Peer not found' }, 404);

  const incoming = new URL(c.req.url);
  // Whatever follows the peer id, under whatever prefix this router is mounted at.
  const segments = incoming.pathname.split('/');
  const rest = segments.slice(segments.findIndex((seg) => decodeURIComponent(seg) === peerId) + 1).join('/');
  if (!PROXIED_AREAS.has(rest.split('/')[0] ?? '')) return c.json({ error: 'Not found' }, 404);
  const targetPath = `/api/${rest}${incoming.search}`;

  const headers = new Headers();
  const ct = c.req.header('Content-Type');
  if (ct) headers.set('Content-Type', ct);
  // Forward range/conditional headers so peer-hosted media (video/audio) can be
  // seeked and large files stream as ranged 206s instead of full-body 200s.
  for (const h of ['Range', 'If-Range', 'If-None-Match', 'If-Modified-Since']) {
    const v = c.req.header(h);
    if (v) headers.set(h, v);
  }
  const init: RequestInit = { method: c.req.method, headers };
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    init.body = c.req.raw.body;
    // Bun requires duplex: 'half' when streaming a request body.
    (init as RequestInit & { duplex?: string }).duplex = 'half';
  }

  if (peer.url === SELF_PEER_URL) {
    if (!localApi) return c.json({ error: 'Not ready' }, 503);
    const auth = c.req.header('Authorization');
    if (auth) headers.set('Authorization', auth);
    return localApi(new Request(new URL(targetPath, incoming.origin), init));
  }
  if (!isSafePeerUrl(peer.url)) {
    return c.json({ error: 'Unsafe peer URL' }, 400);
  }
  if (peer.wsToken) headers.set('Authorization', `Bearer ${peer.wsToken}`);

  let upstream: Response;
  try {
    upstream = await fetch(`${normalizePeerBaseUrl(peer.url)}${targetPath}`, init);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Peer unreachable';
    return c.json({ error: message }, 502);
  }

  // Strip hop-by-hop headers but keep Content-Type / Content-Length etc.
  const respHeaders = new Headers();
  for (const [k, v] of upstream.headers) {
    const lk = k.toLowerCase();
    if (lk === 'connection' || lk === 'transfer-encoding' || lk === 'keep-alive') continue;
    respHeaders.set(k, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
}

peers.all('/:peerId/*', proxyPeerApi);
