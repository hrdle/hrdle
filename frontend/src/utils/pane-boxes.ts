import type { PaneNode } from "../components/PaneContainer";

/**
 * Where the panes of a tree are drawn. A split's `ratio` is the cells the
 * server gave its sides, and a pane also has a strip and padding that take the
 * same pixels whatever its size, so a box is those pixels plus its share of the
 * rest: sharing out the whole length would leave the smaller side less than
 * its cells. A separator is a cell to the server and a line on screen, so the
 * ones inside a side are not counted into its share either.
 */

/** The strip above a pane's grid. */
export const PANE_RAIL_PX = 18;

/** The line drawn between two panes. */
export const SEAM_PX = 1;

// The terminal's padding on both sides (`px-1.5 py-1` in Terminal.tsx).
const PAD_REM = { horizontal: 0.75, vertical: 0.5 };
const RAIL_PX = { horizontal: 0, vertical: PANE_RAIL_PX };

export type SplitDirection = "horizontal" | "vertical";
type SplitNode = Extract<PaneNode, { type: "split" }>;

/** The pixels one pane keeps along `direction` whatever its cells. */
export function paneInsetPx(direction: SplitDirection): number {
	const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	return RAIL_PX[direction] + PAD_REM[direction] * rem;
}

interface Fixed {
	panes: number;
	seams: number;
}

// What `node` keeps along `direction`, counted in panes' insets and seams. Of
// panes side by side across it, the ones that keep most decide.
function fixedOf(node: PaneNode, direction: SplitDirection): Fixed {
	if (node.type !== "split") return { panes: 1, seams: 0 };
	const parts = node.children.map((c) => fixedOf(c, direction));
	if (node.direction !== direction) {
		return parts.reduce((a, b) => (b.panes > a.panes ? b : a));
	}
	return {
		panes: parts.reduce((sum, p) => sum + p.panes, 0),
		seams: parts.reduce((sum, p) => sum + p.seams, node.children.length - 1),
	};
}

// Each child's part of the cells its panes draw, the separators left out.
function sharesOf(node: SplitNode): number[] {
	const total = node.ratio.reduce((sum, r) => sum + r, 0);
	const usable = node.cells === undefined ? undefined : node.cells - (node.children.length - 1);
	const drawn = node.children.map((child, i) => {
		const share = total > 0 ? (node.ratio[i] ?? 0) / total : 1 / node.children.length;
		return usable === undefined ? share : Math.max(0, share * usable - fixedOf(child, node.direction).seams);
	});
	const sum = drawn.reduce((a, b) => a + b, 0);
	return drawn.map((d) => (sum > 0 ? d / sum : 1 / drawn.length));
}

/** Each child's length along the split, for `style`. */
export function childLengthsCss(node: SplitNode): string[] {
	const all = fixedOf(node, node.direction);
	const inset = `(${RAIL_PX[node.direction]}px + ${PAD_REM[node.direction]}rem)`;
	return sharesOf(node).map((share, i) => {
		const own = fixedOf(node.children[i], node.direction);
		return `calc(${share * 100}% + ${own.panes - share * all.panes} * ${inset} + ${(own.seams - share * all.seams) * SEAM_PX}px)`;
	});
}

/** The same lengths in pixels, in a split `length` long. */
export function childLengths(node: SplitNode, length: number, inset: number): number[] {
	const px = (f: Fixed) => f.panes * inset + f.seams * SEAM_PX;
	const net = length - px(fixedOf(node, node.direction));
	return sharesOf(node).map((share, i) => px(fixedOf(node.children[i], node.direction)) + share * net);
}

/** Where each pane starts and ends along `direction` when the tree is drawn `length` long that way. */
export function paneRanges(
	root: PaneNode,
	length: number,
	inset: number,
	direction: SplitDirection,
): Map<string, { start: number; end: number }> {
	const ranges = new Map<string, { start: number; end: number }>();
	const walk = (node: PaneNode, start: number, size: number) => {
		if (node.type !== "split") {
			ranges.set(node.id, { start, end: start + size });
			return;
		}
		if (node.direction !== direction) {
			for (const c of node.children) walk(c, start, size);
			return;
		}
		let at = start;
		childLengths(node, size, inset).forEach((l, i) => {
			walk(node.children[i], at, l);
			at += l + SEAM_PX;
		});
	};
	walk(root, 0, length);
	return ranges;
}

/** Each pane's top and bottom when the tree is drawn `height` tall. */
export function paneSpans(root: PaneNode, height: number, inset: number): Map<string, { top: number; bottom: number }> {
	const spans = new Map<string, { top: number; bottom: number }>();
	for (const [id, r] of paneRanges(root, height, inset, "vertical")) spans.set(id, { top: r.start, bottom: r.end });
	return spans;
}

export interface DividerDrag {
	/** Where the divider is held, in pixels from the split's start. */
	pos: number;
	/** The split's length in pixels. */
	length: number;
	/** `paneInsetPx` along the split. */
	inset: number;
	/** The least a pane's grid is left along the split, in pixels. */
	min: number;
}

/**
 * The tree with divider `index` of split `splitId` moved to `pos`, or as near
 * as the panes it touches can give: only those change size, every other pane
 * keeps its pixels. A pane already under the least stays as it is and can only
 * grow.
 */
export function dragDivider(root: PaneNode, splitId: string, index: number, { pos, length, inset, min }: DividerDrag): PaneNode {
	// The child of `node` against the divider, which is at `node`'s `edge`.
	const touching = (node: SplitNode, edge: "start" | "end") => (edge === "end" ? node.children.length - 1 : 0);

	const spare = (node: PaneNode, direction: SplitDirection, edge: "start" | "end", size: number): number => {
		if (node.type !== "split") return Math.max(0, size - inset - min);
		if (node.direction !== direction) return Math.min(...node.children.map((c) => spare(c, direction, edge, size)));
		const i = touching(node, edge);
		return spare(node.children[i], direction, edge, childLengths(node, size, inset)[i]);
	};

	// `node` with its children `lengths` long and `cells` cells in all, and the
	// cells that makes each child.
	const withLengths = (node: SplitNode, lengths: number[], cells: number | undefined): { node: SplitNode; cells: (number | undefined)[] } => {
		const fixed = node.children.map((c) => fixedOf(c, node.direction));
		const nets = lengths.map((l, i) => Math.max(0, l - fixed[i].panes * inset - fixed[i].seams * SEAM_PX));
		const total = nets.reduce((sum, n) => sum + n, 0);
		if (total <= 0) return { node, cells: node.children.map(() => undefined) };
		if (cells === undefined) return { node: { ...node, share: undefined, ratio: nets.map((n) => (n / total) * 100) }, cells: nets.map(() => undefined) };
		const drawn = cells - fixedOf(node, node.direction).seams;
		const each = nets.map((n, i) => (n / total) * drawn + fixed[i].seams);
		const usable = cells - (node.children.length - 1);
		return { node: { ...node, cells, share: undefined, ratio: each.map((c) => (c / usable) * 100) }, cells: each };
	};

	const resized = (
		node: PaneNode,
		direction: SplitDirection,
		edge: "start" | "end",
		size: number,
		delta: number,
		cells: number | undefined,
	): PaneNode => {
		if (node.type !== "split") return node;
		if (node.direction !== direction) {
			return { ...node, children: node.children.map((c) => resized(c, direction, edge, size, delta, cells)) };
		}
		const i = touching(node, edge);
		const lengths = childLengths(node, size, inset);
		const next = withLengths(node, lengths.map((l, li) => (li === i ? l + delta : l)), cells);
		return {
			...next.node,
			children: node.children.map((c, ci) => (ci === i ? resized(c, direction, edge, lengths[i], delta, next.cells[i]) : c)),
		};
	};

	const walk = (node: PaneNode): PaneNode => {
		if (node.type !== "split") return node;
		if (node.id !== splitId) return { ...node, children: node.children.map(walk) };
		const before = node.children[index];
		const after = node.children[index + 1];
		if (!before || !after || length <= 0) return node;
		const lengths = childLengths(node, length, inset);
		const at = lengths.slice(0, index + 1).reduce((sum, l) => sum + l, index * SEAM_PX);
		const { direction } = node;
		const delta = Math.min(
			spare(after, direction, "start", lengths[index + 1]),
			Math.max(-spare(before, direction, "end", lengths[index]), pos - at),
		);
		const next = withLengths(
			node,
			lengths.map((l, i) => (i === index ? l + delta : i === index + 1 ? l - delta : l)),
			node.cells,
		);
		const children = node.children.map((c, i) => {
			if (i === index) return resized(c, direction, "end", lengths[i], delta, next.cells[i]);
			if (i === index + 1) return resized(c, direction, "start", lengths[i], -delta, next.cells[i]);
			return c;
		});
		return { ...next.node, children };
	};
	return walk(root);
}
