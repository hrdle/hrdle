import type { TerminalRef } from "../components/Terminal";
import type { Box } from "./keyboard-cover";
import { PANE_RAIL_PX, paneInsetPx } from "./pane-boxes";

type Refs = ReadonlyMap<string, TerminalRef | null>;
type Cell = { width: number; height: number };

export interface PaneGrid {
	/** Where the pane's grid is drawn, in viewport pixels. */
	box: Box;
	cell: Cell;
}

function drawnBox(ref: TerminalRef | null | undefined): Box | null {
	const box = ref?.getGridBox();
	return box && box.right > box.left && box.bottom > box.top ? box : null;
}

/** A cell's size, from a terminal on screen where there is one: a hidden one cannot be measured, or keeps the font it was hidden with. */
export function cellSize(refs: Refs): Cell | null {
	let hidden: Cell | null = null;
	for (const ref of refs.values()) {
		const cell = ref?.getCellDimensions();
		if (cell && drawnBox(ref)) return cell;
		hidden ??= cell ?? null;
	}
	return hidden;
}

/**
 * The grid of pane `id`, or null while it cannot be told. A pane showing its
 * chat hides its terminal, whose own size is then the one it had when it was
 * last drawn; its grid is the one its box (`paneBox`) would hold.
 */
export function paneGrid(id: string, refs: Refs, paneBox: (id: string) => Box | null): PaneGrid | null {
	const ref = refs.get(id);
	if (!ref) return null;
	const drawn = drawnBox(ref);
	if (drawn) {
		const cell = ref.getCellDimensions();
		return cell && { box: drawn, cell };
	}
	const pane = paneBox(id);
	const cell = cellSize(refs);
	if (!pane || !cell) return null;
	const side = paneInsetPx("horizontal") / 2;
	const pad = (paneInsetPx("vertical") - PANE_RAIL_PX) / 2;
	const box = { left: pane.left + side, right: pane.right - side, top: pane.top + PANE_RAIL_PX + pad, bottom: pane.bottom - pad };
	return box.right > box.left && box.bottom > box.top ? { box, cell } : null;
}
