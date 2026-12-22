import { clampSplitShare } from "../../../shared/split-share";
import type { PaneNode } from "../components/PaneContainer";

export interface SplitCells {
	/** Cells the split divides between its sides: its extent less the 1-cell separator. */
	usable: number;
	/** Cells the first side gets. */
	first: number;
}

export interface PaneCells {
	panes: Map<string, { cols: number; rows: number }>;
	/** Where each pane sits in the window, in cells. */
	rects: Map<string, { x: number; y: number; cols: number; rows: number }>;
	splits: Map<string, SplitCells>;
}

function firstShare(node: Extract<PaneNode, { type: "split" }>): number {
	if (node.share !== undefined && node.children.length === 2) return clampSplitShare(node.share);
	const total = node.ratio.reduce((sum, r) => sum + r, 0);
	const share = total > 0 ? (node.ratio[0] ?? 0) / total : 0.5;
	return clampSplitShare(share);
}

/**
 * The cells each pane gets for a tree's ratios, by the server's own rule
 * (`computeRects` in `backend/src/services/pane-layout.ts`): a split gives its
 * first side `round(usable * share)` and the rest to the second. A size shown
 * while a divider is dragged is only true if it is computed this way, since
 * the client measures pixels and the server rounds cells.
 *
 * Server splits are binary. A split with more children is read as the first
 * child against the rest, which is how the server would nest it.
 */
export function layoutCells(root: PaneNode, cols: number, rows: number): PaneCells {
	const panes = new Map<string, { cols: number; rows: number }>();
	const rects = new Map<string, { x: number; y: number; cols: number; rows: number }>();
	const splits = new Map<string, SplitCells>();
	const assign = (node: PaneNode, width: number, height: number, x = 0, y = 0): void => {
		if (node.type === "terminal") {
			panes.set(node.id, { cols: width, rows: height });
			rects.set(node.id, { x, y, cols: width, rows: height });
			return;
		}
		if (node.children.length === 1) {
			assign(node.children[0], width, height, x, y);
			return;
		}
		const [first, ...rest] = node.children;
		const second: PaneNode =
			rest.length === 1 ? rest[0] : { ...node, id: `${node.id}+`, children: rest, ratio: node.ratio.slice(1), share: undefined };
		const horizontal = node.direction === "horizontal";
		const usable = (horizontal ? width : height) - 1;
		const a = Math.max(1, Math.round(usable * firstShare(node)));
		const b = Math.max(1, usable - a);
		splits.set(node.id, { usable, first: a });
		if (horizontal) {
			assign(first, a, height, x, y);
			assign(second, b, height, x + a + 1, y);
		} else {
			assign(first, width, a, x, y);
			assign(second, width, b, x, y + a + 1);
		}
	};
	assign(root, cols, rows);
	return { panes, rects, splits };
}

/**
 * The share to send for a split so that the server gives its first side
 * exactly `first` cells: `round(usable * first / usable)` is `first`.
 */
export function shareForCells({ usable, first }: SplitCells): number {
	if (usable <= 0) return 0.5;
	return clampSplitShare(first / usable);
}

/**
 * `root` as the server lays it out in a window `cols` x `rows`: each split's
 * ratio taken from the cells it gives its children there, as a layout from
 * the server would set it (`tmuxLayoutToPaneNode`).
 */
export function treeAt(root: PaneNode, cols: number, rows: number): PaneNode {
	const fit = (node: PaneNode, width: number, height: number): PaneNode => {
		if (node.type === "terminal") return node;
		const horizontal = node.direction === "horizontal";
		const extent = horizontal ? width : height;
		const lengths: number[] = [];
		let rest = extent;
		node.children.forEach((_, i) => {
			if (i === node.children.length - 1) {
				lengths.push(rest);
				return;
			}
			const usable = rest - 1;
			const a = Math.max(1, Math.round(usable * firstShare({ ...node, ratio: node.ratio.slice(i) })));
			lengths.push(a);
			rest = Math.max(1, usable - a);
		});
		const total = lengths.reduce((sum, l) => sum + l, 0);
		return {
			...node,
			cells: extent,
			ratio: lengths.map((l) => (total > 0 ? (l / total) * 100 : 100 / lengths.length)),
			children: node.children.map((c, i) => (horizontal ? fit(c, lengths[i], height) : fit(c, width, lengths[i]))),
		};
	};
	return fit(root, cols, rows);
}
