import type { PaneViewport } from "../../../shared/types";
import { CellGrid } from "../../../shared/cell-grid";
import { splitEnvelope } from "../../../shared/cellwire";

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

export interface CellSink {
	sendAcks(acks: Array<[number, number]>): void;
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
	grids.set(blockId, new CellGrid());
	for (const fn of watchers.get(blockId) ?? []) fn();
}

export function onCellFrame(data: ArrayBuffer): void {
	const { slot, frame } = splitEnvelope(new Uint8Array(data));
	const target = slots.get(slot);
	if (!target) return;
	const grid = gridFor(target.blockId);
	let seq: number;
	try {
		seq = grid.apply(frame).seq;
	} catch (err) {
		console.error("[cellwire] bad frame:", err);
		return;
	}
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
	for (const [blockId, sessionId] of touched) {
		const g = grids.get(blockId);
		if (g) sink.viewport(sessionId, blockId, textViewport(blockId, g));
	}
	touched.clear();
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
}
