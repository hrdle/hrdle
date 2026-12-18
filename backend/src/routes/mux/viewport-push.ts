import type { ServerWebSocket } from 'bun';
import { captureViewport, type ControlSession } from '../../services/control-session';
import { pushCells, scheduleCells } from './cell-push';
import type { MuxData, MuxSubscription } from './connections';

// Output → push debounce. Wait this long after the last %output for a pane
// before recapturing. Shorter = lower latency; longer = fewer captures.
const PUSH_DEBOUNCE_MS = 50;

// Hard rate limit per pane per subscription. Live-mode clients receive at
// most one unsolicited viewport push per this window. Each push runs
// display-message + capture-pane + ~10KB JSON, so removing the cap let a
// continuously-redrawing pane consume runaway CPU.
// 200ms = 5/sec/pane.
const PUSH_MIN_INTERVAL_MS = 200;

const DEBUG_MUX = process.env.DEBUG_MUX === '1' || process.env.DEBUG_MUX === 'true';

export function schedulePush(
  ws: ServerWebSocket<MuxData>,
  sessionId: string,
  sub: MuxSubscription,
  blockId: string,
) {
  if (sub.cells) return scheduleCells(ws, sessionId, sub, blockId);
  if (sub.pushTimers.has(blockId)) return;
  const lastAt = sub.lastPushAt.get(blockId) ?? 0;
  const sinceLast = Date.now() - lastAt;
  const delay = Math.max(PUSH_DEBOUNCE_MS, PUSH_MIN_INTERVAL_MS - sinceLast);
  const timer = setTimeout(() => {
    sub.pushTimers.delete(blockId);
    void pushViewport(ws, sessionId, sub, blockId, 0);
  }, delay);
  sub.pushTimers.set(blockId, timer);
}

export async function pushViewport(
  ws: ServerWebSocket<MuxData>,
  sessionId: string,
  sub: MuxSubscription,
  blockId: string,
  offset: number,
) {
  if (sub.cells) return pushCells(ws, sessionId, sub, blockId, offset);
  if (sub.controlSession.isDestroyed) return;
  let viewport: Awaited<ReturnType<typeof captureViewport>> = null;
  try {
    viewport = await captureViewport(sub.controlSession, blockId, offset);
  } catch (err) {
    console.warn(`[mux] captureViewport failed for ${blockId}:`, err);
    return;
  }
  if (!viewport) return;

  sub.knownPanes.add(blockId);
  if (DEBUG_MUX) {
    console.log(`[mux] viewport pane=${blockId} offset=${viewport.offset}/${viewport.historySize} rows=${viewport.rows}`);
  }
  try {
    ws.send(JSON.stringify({ type: 'viewport', sessionId, viewport }));
  } catch { return; }
  sub.lastPushAt.set(blockId, Date.now());
}

export async function emitInitialViewports(
  ws: ServerWebSocket<MuxData>,
  sessionId: string,
  sub: MuxSubscription,
) {
  let blocks: Awaited<ReturnType<ControlSession['listPanes']>> = [];
  try {
    blocks = await sub.controlSession.listPanes();
  } catch (err) {
    console.warn(`[mux] listPanes failed for ${sessionId}:`, err);
    return;
  }
  for (const pane of blocks) {
    sub.liveOffset.set(pane.blockId, 0);
    await pushViewport(ws, sessionId, sub, pane.blockId, 0);
  }
}
