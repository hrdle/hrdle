import { rowsOver } from "../../../shared/pane-cover";
import type { PaneCover } from "../../../shared/types";

/**
 * The tablet's keyboard sits over the panes at the top or bottom edge, and
 * each pane it reaches shrinks to the widest part of it the keyboard leaves
 * (the server's `coverFit`). These turn where the keyboard is drawn into the
 * `cover` a resize carries, and a drag into where it settles.
 */

export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export type KeyboardEdge = "top" | "bottom";
export type KeyboardAlign = "left" | "center" | "right";

export interface KeyboardSpot {
	edge: KeyboardEdge;
	align: KeyboardAlign;
}

export const KEYBOARD_SPOTS: readonly KeyboardSpot[] = (["bottom", "top"] as const).flatMap((edge) =>
	(["left", "center", "right"] as const).map((align) => ({ edge, align })),
);

export function spotName(spot: KeyboardSpot): string {
	return `${spot.edge}-${spot.align}`;
}

export function parseSpot(name: string | null): KeyboardSpot | null {
	return KEYBOARD_SPOTS.find((s) => spotName(s) === name) ?? null;
}

/** Round the screen from place to place, so each is beside the one before it. */
const ROUND: readonly string[] = ["bottom-left", "top-left", "top-center", "top-right", "bottom-right", "bottom-center"];

/** Where pressing the keyboard's handle takes it. `edgeOnly`: where only the edge is its own to choose. */
export function nextSpot(spot: KeyboardSpot, edgeOnly = false): KeyboardSpot {
	if (edgeOnly) return { ...spot, edge: spot.edge === "top" ? "bottom" : "top" };
	return parseSpot(ROUND[(ROUND.indexOf(spotName(spot)) + 1) % ROUND.length]) ?? spot;
}

const ALIGNS: readonly KeyboardAlign[] = ["left", "center", "right"];

/** Where an arrow key on the handle takes it: `spot` itself at the end that way, null for another key. */
export function arrowSpot(spot: KeyboardSpot, key: string, edgeOnly = false): KeyboardSpot | null {
	if (key === "ArrowUp") return { ...spot, edge: "top" };
	if (key === "ArrowDown") return { ...spot, edge: "bottom" };
	if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
	if (edgeOnly) return spot;
	const at = ALIGNS.indexOf(spot.align) + (key === "ArrowLeft" ? -1 : 1);
	return { ...spot, align: ALIGNS[at] ?? spot.align };
}

/**
 * A pane as both sides know it: its rect in the window's cells, from the
 * client's tree by the server's rounding, and the box its grid is drawn in.
 * `head` is what the pane draws above that box (its strip), which goes with
 * the grid when the grid is drawn below the keyboard.
 */
export interface PaneBoxCells {
	x: number;
	y: number;
	cols: number;
	rows: number;
	box: Box;
	head: number;
	/** What the pane keeps under its grid's box, in pixels. */
	foot: number;
	/** What it keeps left and right of its grid's box, where they were measured. */
	lead?: number;
	tail?: number;
	cellWidth: number;
	cellHeight: number;
}

/**
 * The cells `keyboard` covers in a window `cols` x `rows`, from the panes it
 * lies over. Each pane maps the keyboard's edges into its own cells, rounded
 * outwards, so a pane given the rest of its rect never draws under it. Built
 * from the boxes rather than from the cells on screen, so it does not move
 * when the panes do.
 */
export function coverFromBoxes(
	panes: readonly PaneBoxCells[],
	keyboard: Box,
	edge: KeyboardEdge,
	cols: number,
	rows: number,
): PaneCover | undefined {
	let col0 = Number.POSITIVE_INFINITY;
	let col1 = Number.NEGATIVE_INFINITY;
	let line = edge === "bottom" ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
	for (const p of panes) {
		if (p.cellWidth <= 0 || p.cellHeight <= 0) continue;
		// A pane only touching the keyboard's edge is beside it, not under it.
		if (keyboard.right <= p.box.left + 1 || keyboard.left >= p.box.right - 1) continue;
		// Under a keyboard at the top the pane's strip is part of what it must keep clear.
		const top = edge === "top" ? p.box.top - p.head : p.box.top;
		if (keyboard.bottom <= top + 1 || keyboard.top >= p.box.bottom - 1) continue;
		const inX = (c: number) => Math.min(p.x + p.cols, Math.max(p.x, c));
		const inY = (r: number) => Math.min(p.y + p.rows, Math.max(p.y, r));
		col0 = Math.min(col0, inX(p.x + Math.floor((keyboard.left - p.box.left) / p.cellWidth)));
		col1 = Math.max(col1, inX(p.x + Math.ceil((keyboard.right - p.box.left) / p.cellWidth)));
		line =
			edge === "bottom"
				? Math.min(line, inY(p.y + Math.floor((keyboard.top - p.box.top) / p.cellHeight)))
				: Math.max(line, inY(p.y + Math.ceil((keyboard.bottom + p.head - p.box.top) / p.cellHeight)));
	}
	if (!Number.isFinite(col0) || !Number.isFinite(line)) return undefined;
	const covered = edge === "bottom" ? rows - line : line;
	const c0 = Math.max(0, col0);
	const c1 = Math.min(cols, col1);
	if (covered <= 0 || c1 <= c0) return undefined;
	return { edge, rows: covered, col0: c0, col1: c1 };
}

/**
 * The panes' boxes as they will be drawn in `column`, from where a tree puts
 * them there (`paneSpans`, and `paneRanges` across): the strip above a grid
 * and the padding around it keep their pixels.
 */
export function boxesOver<P extends PaneBoxCells & { id: string }>(
	panes: readonly P[],
	spans: ReadonlyMap<string, { top: number; bottom: number }>,
	column: Box,
	across?: ReadonlyMap<string, { start: number; end: number }>,
): P[] {
	return panes.map((p) => {
		const span = spans.get(p.id);
		if (!span) return p;
		const range = across?.get(p.id);
		const sides =
			range && p.lead !== undefined && p.tail !== undefined
				? { left: column.left + range.start + p.lead, right: column.left + range.end - p.tail }
				: {};
		return { ...p, box: { ...p.box, ...sides, top: column.top + span.top + p.head, bottom: column.top + span.bottom - p.foot } };
	});
}

/**
 * The cover to send while the keyboard is beside the panes, from the boxes
 * they will have over them (`boxesOver`) in a window `cols` x `overRows`. It is
 * the one measured there, so going there sends nothing more, but the server
 * also leaves the panes beside the keyboard the window less these rows, which
 * must not be more than the `rows` they have. That is a row more at most
 * (`coverStillHolds`), except where the keyboard would leave a pane it lies
 * over no row, which is what keeps it beside them: there it is the keyboard's
 * whole height, as the least that fits now grows when the panes' rows are
 * rounded again, and each growth is one more resize. Room under a pane's grid
 * is not that, and counting it would be sent once and measured away after.
 * What it measures over them goes along as `over`, for when it gets there.
 */
export function besideCover(
	over: readonly PaneBoxCells[],
	keyboard: Box,
	edge: KeyboardEdge,
	cols: number,
	rows: number,
	overRows: number,
): PaneCover | undefined {
	const cover = coverFromBoxes(over, keyboard, edge, cols, overRows);
	if (!cover) return undefined;
	const buried = over.some((p) => {
		if (keyboard.right <= p.box.left + 1 || keyboard.left >= p.box.right - 1) return false;
		const left = edge === "bottom" ? keyboard.top - p.box.top : p.box.bottom - (keyboard.bottom + p.head);
		return left < p.cellHeight;
	});
	const whole = Math.ceil((keyboard.bottom - keyboard.top) / over[0].cellHeight);
	return { ...cover, over: cover.rows, rows: Math.max(buried ? Math.max(whole, cover.rows) : cover.rows, overRows - rows) };
}

/** Where a keyboard let go with its centre at (`x`, `y`) settles in `region`. */
export function snapSpot(x: number, y: number, region: Box): KeyboardSpot {
	const edge: KeyboardEdge = y < (region.top + region.bottom) / 2 ? "top" : "bottom";
	const third = (region.right - region.left) / 3;
	const align: KeyboardAlign =
		x < region.left + third ? "left" : x > region.right - third ? "right" : "center";
	return { edge, align };
}

/** The keyboard's left edge at `spot`, in a region `width` wide. */
export function spotLeft(spot: KeyboardSpot, width: number, keyboardWidth: number): number {
	const room = Math.max(0, width - keyboardWidth);
	return spot.align === "left" ? 0 : spot.align === "right" ? room : Math.round(room / 2);
}

/**
 * Whether the cover last sent may stand for `next`: it takes everything
 * `next` takes, and at most a cell more on any side. Panes map the keyboard
 * through their own boxes, so the same keyboard can measure a cell apart from
 * one layout to the next; resending for that would resize panes for nothing.
 * One measured over the panes (without `over`) leaves the rows sent for beside
 * them as they are.
 */
export function coverStillHolds(prev: PaneCover | undefined, next: PaneCover | undefined): boolean {
	if (!prev || !next) return false;
	return (
		prev.edge === next.edge &&
		rowsOver(prev) >= rowsOver(next) &&
		rowsOver(prev) - rowsOver(next) <= 1 &&
		(next.over === undefined || (prev.rows >= next.rows && prev.rows - next.rows <= 1)) &&
		prev.col0 <= next.col0 &&
		next.col0 - prev.col0 <= 1 &&
		prev.col1 >= next.col1 &&
		prev.col1 - next.col1 <= 1
	);
}
