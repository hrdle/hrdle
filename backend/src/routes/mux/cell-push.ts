import type { ServerWebSocket } from 'bun';
import { captureViewport, cellScreenOf } from '../../services/control-session';
import { CellEncoder, type CellScreen } from '../../services/terminal-mirror/cells';
import { viewportCells } from '../../services/terminal-mirror/viewport-cells';
import { loadVt } from '../../services/terminal-mirror/vt';
import type { MuxData, MuxSubscription } from './connections';
import { envVar } from '../../../../shared/identity';

/**
 * Cell frames go out deflated, over a compressor kept per connection: the
 * next frame of a screen repeats the styles and text of the last, which a
 * window carried between messages finds and one reset each time does not.
 * `<BINARY>_WS_DEFLATE=0` turns it off, to measure the difference.
 */
export const CELL_DEFLATE = process.env[envVar('WS_DEFLATE')] !== '0';

/**
 * Shortest time between two frames of one block. A frame is the cells that
 * changed, so a fast-redrawing program costs what it changes rather than a
 * whole screen each time, and the acknowledgement window below is what keeps
 * a slow page from being sent more than it draws.
 */
const CELL_MIN_INTERVAL_MS = 16;
/** Frames of one block sent and not yet acknowledged before the server waits. */
const CELL_WINDOW = 2;

export interface CellView {
  slot: number;
  sessionId: string;
  blockId: string;
  sub: MuxSubscription;
  encoder: CellEncoder;
  sent: number;
  acked: number;
  timer: Timer | null;
  lastSend: number;
}

function viewOf(ws: ServerWebSocket<MuxData>, sessionId: string, sub: MuxSubscription, blockId: string): CellView {
  let view = sub.cellViews.get(blockId);
  if (view) return view;
  // Slots are per connection and only grow, so a frame for a slot the page
  // has dropped can never be taken for another block's.
  const slot = ws.data.nextCellSlot;
  ws.data.nextCellSlot = (slot + 1) & 0xffff;
  view = { slot, sessionId, blockId, sub, encoder: new CellEncoder(), sent: 0, acked: 0, timer: null, lastSend: 0 };
  sub.cellViews.set(blockId, view);
  ws.data.cellSlots.set(slot, view);
  ws.send(JSON.stringify({ type: 'cells-slot', sessionId, blockId, slot }));
  return view;
}

function send(ws: ServerWebSocket<MuxData>, view: CellView, screen: CellScreen, offset: number, keyframe = false): void {
  const frame = view.encoder.encode(screen, offset, keyframe);
  if (!frame) return;
  const msg = new Uint8Array(frame.length + 2);
  msg[0] = view.slot & 0xff;
  msg[1] = view.slot >> 8;
  msg.set(frame, 2);
  try {
    ws.send(msg, CELL_DEFLATE);
  } catch {
    return;
  }
  view.sent++;
  view.lastSend = performance.now();
  view.sub.knownPanes.add(view.blockId);
}

/**
 * Sends the block's live screen: the copy kept of its stream, else its
 * viewport read once. Everything after the last await is synchronous, since
 * a viewport's cells sit in a scratch screen the next caller writes over.
 */
async function sendLive(ws: ServerWebSocket<MuxData>, view: CellView): Promise<void> {
  const { sub, blockId } = view;
  const kept = cellScreenOf(sub.controlSession, blockId);
  if (kept) {
    kept.sync();
    send(ws, view, kept, 0);
    return;
  }
  const [vt, viewport] = await Promise.all([loadVt(), captureViewport(sub.controlSession, blockId, 0)]);
  if (viewport && (sub.liveOffset.get(blockId) ?? 0) === 0) send(ws, view, viewportCells(vt, viewport), 0);
}

async function flush(ws: ServerWebSocket<MuxData>, view: CellView): Promise<void> {
  const { sub, blockId } = view;
  if (sub.controlSession.isDestroyed || (sub.liveOffset.get(blockId) ?? 0) !== 0) return;
  if (view.sent - view.acked >= CELL_WINDOW) return;
  await sendLive(ws, view);
}

/** Output arrived for a block this client shows live. */
export function scheduleCells(ws: ServerWebSocket<MuxData>, sessionId: string, sub: MuxSubscription, blockId: string): void {
  const view = viewOf(ws, sessionId, sub, blockId);
  if (view.timer || view.sent - view.acked >= CELL_WINDOW) return;
  const wait = Math.max(0, CELL_MIN_INTERVAL_MS - (performance.now() - view.lastSend));
  view.timer = setTimeout(() => {
    view.timer = null;
    void flush(ws, view).catch((err) => console.warn(`[mux] cell frame failed for ${blockId}:`, err));
  }, wait);
}

/**
 * The client asked for the block at `offset` (0 = the live edge): sent at
 * once, past the pacing, because someone is waiting on it. A scrolled view is
 * read from the scrollback and sent as cells like the live one.
 */
export async function pushCells(
  ws: ServerWebSocket<MuxData>,
  sessionId: string,
  sub: MuxSubscription,
  blockId: string,
  offset: number,
): Promise<void> {
  if (sub.controlSession.isDestroyed) return;
  const view = viewOf(ws, sessionId, sub, blockId);
  if (offset <= 0) return sendLive(ws, view);
  const [vt, viewport] = await Promise.all([loadVt(), captureViewport(sub.controlSession, blockId, offset)]);
  if (!viewport || (sub.liveOffset.get(blockId) ?? 0) === 0) return;
  send(ws, view, viewportCells(vt, viewport), viewport.offset);
}

/** Every block's next frame is a keyframe, as a page that has just (re)subscribed needs. */
export function resetCells(sub: MuxSubscription): void {
  for (const view of sub.cellViews.values()) {
    if (view.timer) clearTimeout(view.timer);
    view.timer = null;
    view.encoder = new CellEncoder();
    view.sent = view.acked = 0;
  }
}

export function dropCells(ws: ServerWebSocket<MuxData>, sub: MuxSubscription): void {
  for (const view of sub.cellViews.values()) {
    if (view.timer) clearTimeout(view.timer);
    ws.data.cellSlots.delete(view.slot);
  }
  sub.cellViews.clear();
}

export function handleCellsAck(ws: ServerWebSocket<MuxData>, acks: Array<[number, number]>): void {
  for (const [slot, seq] of acks) {
    const view = ws.data.cellSlots.get(slot);
    if (!view || seq > view.sent) continue;
    view.acked = Math.max(view.acked, seq);
    if ((view.sub.liveOffset.get(view.blockId) ?? 0) === 0) scheduleCells(ws, view.sessionId, view.sub, view.blockId);
  }
}
