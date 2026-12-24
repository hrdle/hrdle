import { describe, expect, test } from "bun:test";
import type { PaneNode } from "../components/PaneContainer";
import { layoutCells, shareForCells } from "./pane-cells";

const leaf = (id: string): PaneNode => ({ type: "terminal", sessionKey: "s", id });
const split = (
	id: string,
	direction: "horizontal" | "vertical",
	ratio: number[],
	children: PaneNode[],
): PaneNode => ({ type: "split", id, direction, ratio, children });

// The server's own layout, loaded by path: importing it by name would have
// this package's type check follow it into the backend's sources.
const SERVER_LAYOUT = "../../../backend/src/services/pane-layout";
const { PaneLayoutTree } = await import(SERVER_LAYOUT);

type LayoutNode =
	| { type: "leaf"; blockId: string }
	| { type: "split"; dir: "h" | "v"; ratio: number; a: LayoutNode; b: LayoutNode };

function toServer(node: PaneNode): LayoutNode {
	if (node.type === "terminal") return { type: "leaf", blockId: node.id };
	const [a, b] = node.children;
	return {
		type: "split",
		dir: node.direction === "horizontal" ? "h" : "v",
		ratio: Math.min(0.9, Math.max(0.1, node.ratio[0] / (node.ratio[0] + node.ratio[1]))),
		a: toServer(a),
		b: toServer(b),
	};
}

function serverCells(root: PaneNode, cols: number, rows: number) {
	const tree = new PaneLayoutTree();
	tree.setInitialTree(toServer(root));
	const out = new Map<string, { cols: number; rows: number }>();
	const at = new Map<string, { x: number; y: number; cols: number; rows: number }>();
	const rects: Map<string, { x: number; y: number; width: number; height: number }> = tree.computeRects(cols, rows);
	for (const [id, r] of rects) {
		out.set(id, { cols: r.width, rows: r.height });
		at.set(id, { x: r.x, y: r.y, cols: r.width, rows: r.height });
	}
	return { panes: out, rects: at };
}

describe("layoutCells", () => {
	test("gives every pane the cells and the place the server gives it, across ratios", () => {
		for (let pct = 10; pct <= 90; pct += 0.37) {
			const root = split("s0", "horizontal", [pct, 100 - pct], [
				leaf("%1"),
				split("s1", "vertical", [100 - pct, pct], [leaf("%2"), leaf("%3")]),
			]);
			for (const [cols, rows] of [
				[146, 41],
				[147, 40],
				[71, 29],
			]) {
				const ours = layoutCells(root, cols, rows);
				const theirs = serverCells(root, cols, rows);
				expect(ours.panes).toEqual(theirs.panes);
				expect(ours.rects).toEqual(theirs.rects);
			}
		}
	});

	test("the two sides of a split and its separator add up to the whole", () => {
		const root = split("s0", "horizontal", [33.4, 66.6], [leaf("%1"), leaf("%2")]);
		const { panes } = layoutCells(root, 146, 41);
		const a = panes.get("%1")?.cols ?? 0;
		const b = panes.get("%2")?.cols ?? 0;
		expect(a + 1 + b).toBe(146);
	});
});

describe("shareForCells", () => {
	test("a share that the server rounds back to the same cells", () => {
		for (let usable = 20; usable < 300; usable += 7) {
			for (let first = Math.ceil(usable * 0.1); first <= Math.floor(usable * 0.9); first++) {
				const share = shareForCells({ usable, first });
				expect(Math.round(usable * share)).toBe(first);
			}
		}
	});
});
