import { backend } from '../../services/backend';
import { seenState } from '../../services/seen-state';
import { FOCUS_HEARTBEAT_MS } from './client-focus';
import { activeMuxConnections, type MuxData } from './connections';
import { pushSessionsNow } from './sessions-push';

/**
 * The blocks on a screen a person is at.
 *
 * Each page says which of its blocks are showing and stops saying so when it is
 * hidden or nobody has touched it for a while (`utils/viewing.ts` in the
 * frontend), because only the page knows. What it cannot say is that it has
 * stopped running, so a page whose heartbeat is late counts for nothing.
 */
export function viewedBlocks(clients: Iterable<Pick<MuxData, 'viewing' | 'lastPingAt'>>, now: number): Set<string> {
  const out = new Set<string>();
  for (const d of clients) {
    if (!d.viewing || now - d.lastPingAt > FOCUS_HEARTBEAT_MS) continue;
    for (const blockId of d.viewing) out.add(blockId);
  }
  return out;
}

seenState.viewed = () => viewedBlocks([...activeMuxConnections].map((ws) => ws.data), Date.now());

async function settle(blockIds: ReadonlySet<string>, until: number): Promise<void> {
  if (blockIds.size === 0) return;
  try {
    if (seenState.settle(await backend.listSessions(), blockIds, until)) pushSessionsNow();
  } catch {
    // Rex away: what is still on screen is settled with the next list
  }
}

/**
 * A page shows these blocks from now on. The ones it showed until now are
 * settled too: an agent may have finished in front of the person a moment
 * before they left.
 */
export function setViewing(data: MuxData, blockIds: string[]): Promise<void> {
  const now = Date.now();
  const showed = viewedBlocks([data], now);
  data.viewing = blockIds;
  return settle(new Set([...showed, ...blockIds]), now);
}

/**
 * The wearer opened a session with the ring. The message names the session
 * alone, so it says which pane is on the lens only where one agent runs.
 */
export async function seenOnGlasses(sessionId: string): Promise<void> {
  const now = Date.now();
  const sessions = await backend.listSessions().catch(() => []);
  const agents = sessions.find((s) => s.id === sessionId)?.blocks?.filter((p) => p.agent) ?? [];
  if (agents.length === 1) await settle(new Set([agents[0].blockId]), now);
}
