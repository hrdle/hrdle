import type { ServerWebSocket } from 'bun';
import { ConversationWatcher } from '../../services/conversation-watcher';
import { findSessionByAddress } from '../../services/session-address';
import { backend } from '../../services/backend';
import type { ConversationMessage } from '../../../../shared/types';
import { externalizeImages } from '../../services/conversation-images';
import { activeMuxConnections, type MuxData } from './connections';


/**
 * Watcher key.
 *
 * A workspace is not a conversation: two agent panes in one workspace are two,
 * and keying the watcher by workspace alone meant the second subscription
 * silently tore down the first.
 */
function conversationKey(sessionId: string, agentSessionId?: string): string {
  return agentSessionId ? `${sessionId}\u0000${agentSessionId}` : sessionId;
}

/**
 * The latest subscribe or unsubscribe per connection and key. A subscribe
 * reads the session list and the transcript before it registers its watcher,
 * and a page re-subscribing sends subscribe, unsubscribe and subscribe within
 * a millisecond: the unsubscribe found nothing to stop, both subscribes
 * registered, and the one overwritten in the map kept sending every update,
 * so the chat showed each turn two or three times.
 */
const generations = new WeakMap<ServerWebSocket<MuxData>, Map<string, number>>();

function nextGeneration(ws: ServerWebSocket<MuxData>, key: string): number {
  let byKey = generations.get(ws);
  if (!byKey) {
    byKey = new Map();
    generations.set(ws, byKey);
  }
  const n = (byKey.get(key) ?? 0) + 1;
  byKey.set(key, n);
  return n;
}

const isLatest = (ws: ServerWebSocket<MuxData>, key: string, n: number) => generations.get(ws)?.get(key) === n;

export interface ConversationDeps {
  listSessions: () => ReturnType<typeof backend.listSessions>;
  createWatcher: () => ConversationWatcher;
}

const defaultDeps: ConversationDeps = {
  listSessions: () => backend.listSessions(),
  createWatcher: () => new ConversationWatcher(),
};

export async function handleSubscribeConversation(
  ws: ServerWebSocket<MuxData>,
  sessionId: string,
  agentSessionId?: string,
  deps: ConversationDeps = defaultDeps,
) {
  console.log(`[mux] subscribe-conversation: ${sessionId}${agentSessionId ? ` agent=${agentSessionId}` : ''}`);
  const key = conversationKey(sessionId, agentSessionId);
  const generation = nextGeneration(ws, key);

  const existing = ws.data.conversationWatchers.get(key);
  if (existing) {
    try { existing.stop(); } catch { /* ignore */ }
    ws.data.conversationWatchers.delete(key);
  }

  let workingDir: string | undefined;
  try {
    const sessions = await deps.listSessions();
    const { session } = findSessionByAddress(sessions, sessionId);
    // The pane's own directory, not the workspace's. `currentPath` is the
    // first agent pane's, so a second pane working elsewhere would have been
    // read against a project directory it has no transcript in.
    const pane = agentSessionId
      ? session?.blocks?.find(p => p.agentSessionId === agentSessionId)
      : undefined;
    workingDir = pane?.path || session?.currentPath;
  } catch (err) {
    console.warn(`[mux] subscribe-conversation: failed to list sessions: ${err}`);
  }

  if (!isLatest(ws, key, generation)) return;

  if (!workingDir) {
    try {
      ws.send(JSON.stringify({ type: 'conversation-subscribed', sessionId, agentSessionId, ccSessionId: null }));
      ws.send(JSON.stringify({ type: 'initial-conversation', sessionId, agentSessionId, messages: [] }));
    } catch { /* disconnected */ }
    return;
  }

  const watcher = deps.createWatcher();
  let initialMessages: ConversationMessage[] = [];
  try {
    initialMessages = await watcher.start(workingDir, agentSessionId);
  } catch (err) {
    console.warn(`[mux] subscribe-conversation start failed for ${sessionId}:`, err);
  }

  // The client can disconnect while watcher.start() is in flight. muxClose
  // has already run at that point and didn't see this watcher, so its
  // FSWatcher would keep running forever.
  if (!activeMuxConnections.has(ws)) {
    console.log(`[mux] client disconnected during subscribe-conversation to ${sessionId}; stopping watcher`);
    try { watcher.stop(); } catch { /* ignore */ }
    return;
  }
  if (!isLatest(ws, key, generation)) {
    try { watcher.stop(); } catch { /* ignore */ }
    return;
  }

  watcher.onFound((ccSessionId) => {
    try {
      ws.send(JSON.stringify({ type: 'conversation-subscribed', sessionId, agentSessionId, ccSessionId }));
    } catch { /* disconnected */ }
  });
  watcher.onUpdate((newMessages) => {
    try {
      ws.send(JSON.stringify({ type: 'conversation-update', sessionId, agentSessionId, messages: externalizeImages(newMessages) }));
    } catch { /* disconnected */ }
  });

  ws.data.conversationWatchers.set(key, watcher);

  try {
    ws.send(JSON.stringify({
      type: 'conversation-subscribed',
      sessionId,
      agentSessionId,
      ccSessionId: watcher.getCcSessionId(),
    }));
    ws.send(JSON.stringify({
      type: 'initial-conversation',
      sessionId,
      agentSessionId,
      messages: externalizeImages(initialMessages),
      olderCursor: watcher.getOlderCursor(),
    }));
  } catch { /* disconnected */ }
}

/**
 * The page of a subscribed conversation above `cursor`. Answered whatever
 * happens, so the page never waits on a read that is not coming: with no
 * watcher (unsubscribed meanwhile) the answer is an empty page with nothing
 * above it.
 */
export async function handleLoadOlderConversation(
  ws: ServerWebSocket<MuxData>,
  sessionId: string,
  agentSessionId: string | undefined,
  cursor: number,
) {
  const watcher = ws.data.conversationWatchers.get(conversationKey(sessionId, agentSessionId));
  const page = watcher ? await watcher.readOlder(cursor) : { messages: [] };
  try {
    ws.send(JSON.stringify({
      type: 'older-conversation',
      sessionId,
      agentSessionId,
      cursor,
      messages: externalizeImages(page.messages),
      olderCursor: page.olderCursor,
    }));
  } catch { /* disconnected */ }
}

export function handleUnsubscribeConversation(
  ws: ServerWebSocket<MuxData>,
  sessionId: string,
  agentSessionId?: string,
) {
  console.log(`[mux] unsubscribe-conversation: ${sessionId}${agentSessionId ? ` agent=${agentSessionId}` : ''}`);
  const key = conversationKey(sessionId, agentSessionId);
  nextGeneration(ws, key);
  const watcher = ws.data.conversationWatchers.get(key);
  if (watcher) {
    try { watcher.stop(); } catch { /* ignore */ }
    ws.data.conversationWatchers.delete(key);
  }
  try {
    ws.send(JSON.stringify({ type: 'conversation-unsubscribed', sessionId, agentSessionId }));
  } catch { /* disconnected */ }
}
