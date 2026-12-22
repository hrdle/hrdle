import type { PaneViewport } from "../../../shared/types";
import { CellGrid } from "../../../shared/cell-grid";
import { FLAG_KEYFRAME, splitEnvelope } from "../../../shared/cellwire";
import { failCells } from "./renderer";

/**
 * The page's copy of every block's cells, fed by binary frames on `/ws/mux`.
 *
 * Frames are acknowledged on the animation frame after they were applied, not
 * on arrival: the server holds back once two frames are unacknowledged, so a
 * hidden page (no animation frames) stops being sent anything, and a slow
 * device is sent no faster than it draws.
 */

interface Slot {
	sessionId: string;
	blockId: string;
}

const slots = new Map<number, Slot>();
const grids = new Map<string, CellGrid>();
const watchers = new Map<string, Set<() => void>>();
const acks = new Map<number, number>();
const touched = new Map<string, string>();
let scheduled = false;

/**
 * The text frame is for readers that do not need every drawn frame (the link
 * chip, the scroll badge), and building it costs a string per row; so it goes
 * out at most this often per block, except when the scroll position moved,
 * which the scroll code waits on.
 */
const TEXT_INTERVAL_MS = 200;
const textSent = new Map<string, { at: number; offset: number }>();
let trailing: number | null = null;
/** Blocks with a frame that could not be read, until a whole screen arrives for them. */
const unread = new Set<string>();

export interface CellSink {
	sendAcks(acks: Array<[number, number]>): void;
	/** Asks for whole screens again, after a frame that could not be read. */
	resubscribe(): void;
	/** A plain-text frame for what reads rows rather than draws them: links, the scroll badge, offsets. */
	viewport(sessionId: string, blockId: string, viewport: PaneViewport): void;
}

let sink: CellSink | null = null;

export function setCellSink(s: CellSink | null): void {
	sink = s;
}

export function gridFor(blockId: string): CellGrid {
	let g = grids.get(blockId);
	if (!g) {
		g = new CellGrid();
		grids.set(blockId, g);
	}
	return g;
}

/** Called after each frame applied to the block; returns the unsubscribe. */
export function watchGrid(blockId: string, fn: () => void): () => void {
	let set = watchers.get(blockId);
	if (!set) {
		set = new Set();
		watchers.set(blockId, set);
	}
	set.add(fn);
	return () => set.delete(fn);
}

export function onCellsSlot(slot: number, sessionId: string, blockId: string): void {
	slots.set(slot, { sessionId, blockId });
	// A new slot for a block starts from a keyframe; nothing of the old copy carries over.
	// `unread` does: asking again is answered with a new slot, so forgetting it
	// here would ask for ever instead of giving up on the second bad screen.
	grids.set(blockId, new CellGrid());
	for (const fn of watchers.get(blockId) ?? []) fn();
}

export function onCellFrame(data: ArrayBuffer): void {
	const { slot, frame } = splitEnvelope(new Uint8Array(data));
	const target = slots.get(slot);
	if (!target) return;
	const whole = (frame[1] & FLAG_KEYFRAME) !== 0;
	// Sent before the server heard: changes to a screen this page does not have.
	if (unread.has(target.blockId) && !whole) return;
	const grid = gridFor(target.blockId);
	let seq: number;
	try {
		seq = grid.apply(frame).seq;
	} catch (err) {
		// The server waits for frames to be acknowledged, so one left at that
		// would leave the pane as it is for good.
		if (unread.has(target.blockId)) failCells("a whole screen could not be read", err);
		else {
			console.warn("[cellwire] bad frame, asking again:", err);
			unread.add(target.blockId);
			sink?.resubscribe();
		}
		return;
	}
	unread.delete(target.blockId);
	acks.set(slot, seq);
	touched.set(target.blockId, target.sessionId);
	for (const fn of watchers.get(target.blockId) ?? []) fn();
	schedule();
}

function schedule(): void {
	if (scheduled) return;
	scheduled = true;
	requestAnimationFrame(flush);
}

function flush(): void {
	scheduled = false;
	if (!sink) return;
	if (acks.size > 0) {
		sink.sendAcks([...acks]);
		acks.clear();
	}
	const now = performance.now();
	let wait = Number.POSITIVE_INFINITY;
	for (const [blockId, sessionId] of touched) {
		const g = grids.get(blockId);
		if (!g) {
			touched.delete(blockId);
			continue;
		}
		const last = textSent.get(blockId);
		const due = last ? last.at + TEXT_INTERVAL_MS - now : 0;
		if (last && last.offset === g.offset && due > 0) {
			wait = Math.min(wait, due);
			continue;
		}
		textSent.set(blockId, { at: now, offset: g.offset });
		touched.delete(blockId);
		sink.viewport(sessionId, blockId, textViewport(blockId, g));
	}
	if (touched.size > 0 && trailing === null) {
		trailing = window.setTimeout(() => {
			trailing = null;
			flush();
		}, wait);
	}
}

export function textViewport(blockId: string, g: CellGrid): PaneViewport {
	const lines: string[] = [];
	for (let y = 0; y < g.rows; y++) lines.push(g.rowText(y));
	return {
		blockId,
		cols: g.cols,
		rows: g.rows,
		lines,
		cursor: { ...g.cursor },
		modes: { altScreen: g.altScreen, bracketedPaste: g.bracketedPaste },
		historySize: g.history,
		offset: g.offset,
		atTail: g.offset === 0,
	};
}

/** The socket closed: slots are per connection, and the next one starts from keyframes. */
export function resetCells(): void {
	slots.clear();
	acks.clear();
	touched.clear();
	textSent.clear();
	unread.clear();
}
