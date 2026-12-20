import { usablePart } from "../../../shared/pane-cover";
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

// How much more room it takes to go back over the panes than to stay there,
// so a keyboard at the edge of fitting does not move back and forth.
const ROOM_SLACK = 2;

interface SplitLike {
	type: string;
	id: string;
	direction?: "horizontal" | "vertical";
	ratio?: number[];
	children?: SplitLike[];
}

/** Each pane's box as a share of the stage, from the split ratios. */
export function leafShares(root: SplitLike): Array<{ id: string } & Box> {
	const out: Array<{ id: string } & Box> = [];
	const walk = (n: SplitLike, box: Box): void => {
		if (n.type !== "split" || !n.children?.length) {
			out.push({ id: n.id, ...box });
			return;
		}
		const ratio = n.ratio ?? [];
		const total = n.children.reduce((sum, _c, i) => sum + (ratio[i] ?? 1), 0) || 1;
		let at = 0;
		n.children.forEach((child, i) => {
			const share = (ratio[i] ?? 1) / total;
			if (n.direction === "horizontal") {
				const w = box.right - box.left;
				walk(child, { ...box, left: box.left + w * at, right: box.left + w * (at + share) });
			} else {
				const h = box.bottom - box.top;
				walk(child, { ...box, top: box.top + h * at, bottom: box.top + h * (at + share) });
			}
			at += share;
		});
	};
	walk(root, { left: 0, top: 0, right: 1, bottom: 1 });
	return out;
}

/**
 * Whether the keyboard, drawn over the panes at `keyboard` (pixels from the
 * stage's corner), leaves every pane it reaches a usable part above, below,
 * left or right of it: the server gives it that part (`pickPart`). When not, the keyboard
 * goes above or below the panes, which then shrink whole, rather than hide a
 * pane. `chrome` is what a pane spends outside its grid (strip and padding).
 * `over` is whether it is over the panes now: going back takes a little more
 * room than staying.
 */
export function keyboardLeavesRoom(
	root: SplitLike,
	stage: { width: number; height: number },
	keyboard: Box,
	cell: { width: number; height: number },
	chrome: { x: number; y: number },
	over: boolean,
): boolean {
	for (const share of leafShares(root)) {
		const p = {
			left: share.left * stage.width,
			right: share.right * stage.width,
			top: share.top * stage.height,
			bottom: share.bottom * stage.height,
		};
		if (keyboard.right <= p.left + 1 || keyboard.left >= p.right - 1) continue;
		if (keyboard.bottom <= p.top + 1 || keyboard.top >= p.bottom - 1) continue;
		const rows = (h: number) => Math.floor((h - chrome.y) / cell.height);
		const cols = (w: number) => Math.floor((w - chrome.x) / cell.width);
		const width = p.right - p.left;
		const height = p.bottom - p.top;
		const options = [
			{ cols: cols(width), rows: rows(keyboard.top - p.top) },
			{ cols: cols(width), rows: rows(p.bottom - keyboard.bottom) },
			{ cols: cols(keyboard.left - p.left), rows: rows(height) },
			{ cols: cols(p.right - keyboard.right), rows: rows(height) },
		].filter((o) => o.cols > 0 && o.rows > 0);
		if (!options.some((o) => usablePart(o, over ? 0 : ROOM_SLACK))) return false;
	}
	return true;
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
 */
export function coverStillHolds(prev: PaneCover | undefined, next: PaneCover | undefined): boolean {
	if (!prev || !next) return false;
	return (
		prev.edge === next.edge &&
		prev.rows >= next.rows &&
		prev.rows - next.rows <= 1 &&
		prev.col0 <= next.col0 &&
		next.col0 - prev.col0 <= 1 &&
		prev.col1 >= next.col1 &&
		prev.col1 - next.col1 <= 1
	);
}

export function sameCover(a: PaneCover | undefined, b: PaneCover | undefined): boolean {
	const ra = a && a.rows > 0 ? a : undefined;
	const rb = b && b.rows > 0 ? b : undefined;
	if (!ra || !rb) return !ra && !rb;
	return ra.edge === rb.edge && ra.rows === rb.rows && ra.col0 === rb.col0 && ra.col1 === rb.col1;
}
