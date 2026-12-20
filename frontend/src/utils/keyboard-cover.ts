import type { PaneCover } from "../../../shared/types";

/**
 * The tablet's keyboard set to the right covers the bottom of the panes under
 * it and not the others. These are the measurements that turn that into the
 * `cover` a resize carries, and into what a pane's corner moves up by.
 */

export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/**
 * Rows of a pane's grid that `cover` hides. `screenTop` is where the grid's
 * first row is drawn, `rows` the rows the pane would have uncovered. A pane
 * keeps at least one row: a cover reaching to its top still leaves the PTY a
 * size, and the layout that puts it there is the one to avoid.
 */
export function coveredRows(
	pane: Box,
	screenTop: number,
	cellHeight: number,
	rows: number,
	cover: Box | null,
): number {
	if (!cover || cellHeight <= 0 || rows <= 0) return 0;
	// A pane only touching the cover's edge is beside it, not under it.
	if (pane.right <= cover.left + 1 || pane.left >= cover.right - 1) return 0;
	if (cover.top >= screenTop + rows * cellHeight) return 0;
	if (cover.bottom <= screenTop) return 0;
	const visible = Math.max(1, Math.floor((cover.top - screenTop) / cellHeight));
	return Math.max(0, rows - visible);
}

/** A leaf's box as a share of the stage, from the split ratios. */
export interface ShareBox {
	id: string;
	left: number;
	top: number;
	right: number;
	bottom: number;
}

interface SplitLike {
	type: string;
	id: string;
	direction?: "horizontal" | "vertical";
	ratio?: number[];
	children?: SplitLike[];
}

export function leafShares(root: SplitLike): ShareBox[] {
	const out: ShareBox[] = [];
	const walk = (n: SplitLike, box: Omit<ShareBox, "id">): void => {
		if (n.type !== "split" || !n.children?.length) {
			out.push({ id: n.id, ...box });
			return;
		}
		const horizontal = n.direction === "horizontal";
		const children = n.children;
		const total = n.ratio?.reduce((a, b) => a + b, 0) || children.length;
		let at = horizontal ? box.left : box.top;
		const span = horizontal ? box.right - box.left : box.bottom - box.top;
		children.forEach((child, i) => {
			const share = (n.ratio?.[i] ?? total / children.length) / total;
			const end = at + span * share;
			walk(
				child,
				horizontal
					? { left: at, right: end, top: box.top, bottom: box.bottom }
					: { left: box.left, right: box.right, top: at, bottom: end },
			);
			at = end;
		});
	};
	walk(root, { left: 0, top: 0, right: 1, bottom: 1 });
	return out;
}

/**
 * Whether the keyboard can sit at the bottom right with the panes around it:
 * a pane reaching the bottom is clear of it, and every pane it covers keeps
 * `minHeight` pixels above it. Measured from the
 * split ratios over the whole stage, so the answer is the same whichever way
 * the keyboard is drawn when it is asked, and cannot flip the layout back and
 * forth.
 */
/**
 * The room `keyboardFitsBeside` asks of a covered pane. Leaving the right asks
 * for less than coming to it: the shares are read from the layout's cells,
 * which round differently at the window heights the two placements give, and
 * a pane on the line would otherwise send the keyboard back and forth.
 */
export function fitMinHeight(onRight: boolean): number {
	return onRight ? 128 : 160;
}

export function keyboardFitsBeside(
	root: SplitLike,
	stage: { width: number; height: number },
	keyboard: { width: number; height: number },
	minHeight: number,
): boolean {
	if (stage.width <= 0 || stage.height <= 0) return false;
	const coverLeft = stage.width - keyboard.width;
	const coverTop = stage.height - keyboard.height;
	if (coverTop < minHeight) return false;
	const boxes = leafShares(root);
	// With nothing left of it reaching the bottom, every pane is cut as much as
	// at full width, and the keys are only narrower.
	if (boxes.length > 1 && !boxes.some((b) => b.bottom >= 0.999 && b.right * stage.width <= coverLeft + 1)) {
		return false;
	}
	return boxes.every((b) => {
		const right = b.right * stage.width;
		const bottom = b.bottom * stage.height;
		if (right <= coverLeft + 1 || bottom <= coverTop) return true;
		return coverTop - b.top * stage.height >= minHeight;
	});
}

/**
 * The column, in a window `cols` wide, the server's cover rule starts at:
 * past the right edge of every bottom pane clear of the keyboard and short of
 * that of every bottom pane under it. Which panes are which is read from the
 * shares the keyboard was placed by, and the column goes halfway between the
 * two edges, so the server's rounding of the same shares cannot put it on
 * the wrong side of either. `prev` is kept while it still divides the panes
 * the same way, so a layout that moves nothing does not move the cover, and
 * a zoom or another tab keeps the column of the panes behind it.
 */
export function coverColumn(
	root: SplitLike,
	width: number,
	coverLeft: number,
	cols: number,
	prev?: number,
): number {
	const clear: number[] = [];
	const under: number[] = [];
	for (const b of leafShares(root)) {
		if (b.bottom < 0.999) continue;
		(b.right * width <= coverLeft + 1 ? clear : under).push(b.right * cols);
	}
	const divides = (col: number) => clear.every((e) => e <= col - 1) && under.every((e) => e > col + 1);
	if (prev !== undefined && divides(prev)) return prev;
	const lo = clear.length > 0 ? Math.max(...clear) : 0;
	const hi = under.length > 0 ? Math.min(...under) : cols;
	return Math.round((lo + hi) / 2);
}

/**
 * The rows the cover takes, from what it hides on the panes measured now.
 * `prev` is kept while it is no fewer than that and at most one more, so the
 * cells of the next layout rounding a pane's grid a row lower or higher do
 * not cost a resize of their own.
 */
export function coverRows(measured: number, prev?: number): number {
	return prev !== undefined && prev >= measured && prev <= measured + 1 ? prev : measured;
}

/**
 * Where the right-hand keyboard's left edge goes in a column `width` wide,
 * given its usual width: on the boundary between two panes at the bottom when
 * one is within `snap` pixels of the usual edge. A pane whose last few columns
 * ran under the keyboard would be cut by the keyboard's whole height for them,
 * so a split near the middle gives the keyboard its own line instead.
 */
export function rightKeyboardLeft(
	root: SplitLike,
	width: number,
	usualWidth: number,
	snap: number,
	minWidth: number,
): number {
	const usual = width - usualWidth;
	let best = usual;
	let bestDistance = snap + 1;
	for (const b of leafShares(root)) {
		if (b.bottom < 0.999 || b.left <= 0.001) continue;
		const x = b.left * width;
		const distance = Math.abs(x - usual);
		if (distance < bestDistance && width - x >= minWidth) {
			best = x;
			bestDistance = distance;
		}
	}
	return Math.max(0, Math.round(best));
}

export function sameCover(a: PaneCover | undefined, b: PaneCover | undefined): boolean {
	if (!a || !b) return !a && !b;
	return a.col === b.col && a.rows === b.rows;
}
