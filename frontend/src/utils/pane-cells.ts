import type { PaneNode } from "../components/PaneContainer";

// The share the server is sent for a split, and clamps to.
const MIN_SHARE = 0.1;
const MAX_SHARE = 0.9;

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
	const total = node.ratio.reduce((sum, r) => sum + r, 0);
	const share = total > 0 ? (node.ratio[0] ?? 0) / total : 0.5;
	return Math.min(MAX_SHARE, Math.max(MIN_SHARE, share));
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
			rest.length === 1 ? rest[0] : { ...node, id: `${node.id}+`, children: rest, ratio: node.ratio.slice(1) };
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
	return Math.min(MAX_SHARE, Math.max(MIN_SHARE, first / usable));
}
