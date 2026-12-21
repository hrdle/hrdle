import { describe, expect, test } from "bun:test";
import type { TmuxLayoutNode } from "../../../shared/types";
import type { PaneNode } from "../components/PaneContainer";
import {
	refitLayout,
	extractPaneFits,
	extractPaneSizes,
	firstLeafId,
	getAllPaneIds,
	tmuxLayoutToPaneNode,
	totalSizeFrom,
	updateAllSessionKeys,
	updateSessionKey,
} from "./pane-tree";

const leaf = (
	blockId: number | string,
	x: number,
	y: number,
	width: number,
	height: number,
): TmuxLayoutNode => ({ type: "leaf", blockId, x, y, width, height });

// A 2x2 grid: the left column starts at the same corner as the root, which is
// what made position-derived split ids collide.
const grid: TmuxLayoutNode = {
	type: "horizontal",
	x: 0,
	y: 0,
	width: 161,
	height: 41,
	children: [
		{
			type: "vertical",
			x: 0,
			y: 0,
			width: 120,
			height: 41,
			children: [leaf(1, 0, 0, 120, 20), leaf(2, 0, 21, 120, 20)],
		},
		leaf("%A", 121, 0, 40, 41),
	],
};

describe("tmuxLayoutToPaneNode", () => {
	const tree = tmuxLayoutToPaneNode(grid, "local:w1");

	test("gives nested splits distinct ids even when they share a corner", () => {
		expect(tree.id).toBe("split-r");
		expect(tree.type === "split" && tree.children[0].id).toBe("split-r.0");
	});

	test("derives ratios from the children's extent along the split", () => {
		expect(tree.type === "split" && tree.ratio).toEqual([75, 25]);
		const left = tree.type === "split" ? tree.children[0] : null;
		expect(left?.type === "split" && left.direction).toBe("vertical");
		expect(left?.type === "split" && left.ratio).toEqual([50, 50]);
	});

	test("names leaves by their pane id, numeric or base36", () => {
		expect(getAllPaneIds(tree)).toEqual(["%1", "%2", "%A"]);
	});
});

test("extractPaneSizes reads each leaf's cols and rows", () => {
	const sizes = extractPaneSizes(grid);
	expect(sizes.get("%1")).toEqual({ cols: 120, rows: 20 });
	expect(sizes.get("%A")).toEqual({ cols: 40, rows: 41 });
	expect(sizes.size).toBe(3);
});

describe("fits", () => {
	const fit = { side: "left" as const, cols: 25, rows: 41 };
	const fitGrid: TmuxLayoutNode = {
		...grid,
		children: [grid.children?.[0] as TmuxLayoutNode, { ...leaf("%A", 121, 0, 40, 41), fit }],
	};

	test("a leaf a cover reaches is sized to its fit", () => {
		expect(extractPaneSizes(fitGrid).get("%A")).toEqual({ cols: 25, rows: 41 });
		expect(extractPaneSizes(fitGrid).get("%1")).toEqual({ cols: 120, rows: 20 });
	});

	test("the split ratios ignore the fit", () => {
		const tree = tmuxLayoutToPaneNode(fitGrid, "local:w1");
		expect(tree.type === "split" && tree.ratio).toEqual([75, 25]);
	});

	test("extractPaneFits lists only the panes that have one", () => {
		expect([...extractPaneFits(fitGrid)]).toEqual([["%A", fit]]);
	});
});

describe("session keys", () => {
	const tree: PaneNode = tmuxLayoutToPaneNode(grid, "local:w1");

	test("updateSessionKey changes only the named pane", () => {
		const next = updateSessionKey(tree, "%2", "peer:w9");
		const keys = new Map<string, string | null>();
		const walk = (n: PaneNode) => {
			if (n.type === "terminal") keys.set(n.id, n.sessionKey);
			else n.children.forEach(walk);
		};
		walk(next);
		expect(Object.fromEntries(keys)).toEqual({
			"%1": "local:w1",
			"%2": "peer:w9",
			"%A": "local:w1",
		});
	});

	test("updateAllSessionKeys changes every pane", () => {
		const next = updateAllSessionKeys(tree, "peer:w9");
		const walk = (n: PaneNode): (string | null)[] =>
			n.type === "terminal" ? [n.sessionKey] : n.children.flatMap(walk);
		expect(walk(next)).toEqual(["peer:w9", "peer:w9", "peer:w9"]);
	});
});

test("firstLeafId walks depth-first", () => {
	const tree = tmuxLayoutToPaneNode(grid, "local:w1");
	expect(firstLeafId(tree)).toBe("%1");
	expect(tree.type === "split" && firstLeafId(tree.children[1])).toBe("%A");
});

describe("refitLayout", () => {
	const leaf = (blockId: number, x: number, width: number): TmuxLayoutNode => ({
		type: "leaf",
		blockId,
		x,
		y: 0,
		width,
		height: 24,
	});
	// What a session last sent another device: 80 x 24, two panes side by side.
	const stale: TmuxLayoutNode = {
		type: "horizontal",
		x: 0,
		y: 0,
		width: 80,
		height: 24,
		children: [leaf(1, 0, 40), leaf(2, 41, 39)],
	};
	const cover = { edge: "bottom" as const, rows: 15, col0: 94, col1: 157 };

	test("scales the panes to this device and gives each the part the cover leaves", () => {
		const out = refitLayout(stale, 157, 39, cover);
		expect([out.width, out.height]).toEqual([157, 39]);
		expect(extractPaneFits(out)).toEqual(new Map([["%2", { side: "top", cols: 77, rows: 24 }]]));
	});

	test("a zoomed pane is the whole window", () => {
		const out = refitLayout(stale, 157, 39, cover, "%1");
		expect(extractPaneFits(out).get("%1")).toEqual({ side: "top", cols: 157, rows: 24 });
	});
});

describe("totalSizeFrom", () => {
	const leaf = (id: string): PaneNode => ({ type: "terminal", sessionKey: "s", id });
	const sizes: Record<string, { cols: number; rows: number }> = {
		a: { cols: 78, rows: 19 },
		b: { cols: 78, rows: 18 },
		c: { cols: 77, rows: 39 },
	};

	test("a separator counts as a cell, and across a split the side that fits less decides", () => {
		const stack: PaneNode = { type: "split", id: "t", direction: "vertical", ratio: [50, 50], children: [leaf("a"), leaf("b")] };
		const root: PaneNode = { type: "split", id: "s", direction: "horizontal", ratio: [50, 50], children: [stack, leaf("c")] };
		expect(totalSizeFrom(root, (id) => sizes[id])).toEqual({ cols: 156, rows: 38 });
	});

	test("across a split the smaller side counts, in columns too", () => {
		const stack: PaneNode = { type: "split", id: "t", direction: "vertical", ratio: [50, 50], children: [leaf("a"), leaf("b")] };
		expect(totalSizeFrom(stack, (id) => ({ cols: id === "a" ? 78 : 77, rows: 19 }))).toEqual({ cols: 77, rows: 39 });
	});

	test("a hair under a whole cell is a whole cell", () => {
		expect(totalSizeFrom(leaf("a"), () => ({ cols: 77.995, rows: 38.995 }))).toEqual({ cols: 78, rows: 39 });
	});

	test("the parts of a cell the panes are left with add up", () => {
		const stack: PaneNode = { type: "split", id: "t", direction: "vertical", ratio: [50, 50], children: [leaf("a"), leaf("b")] };
		const total = (a: number, b: number) => totalSizeFrom(stack, (id) => ({ cols: 78.4, rows: id === "a" ? a : b }));
		expect(total(18.5, 19.6)).toEqual({ cols: 78, rows: 39 });
		// The same height with the divider elsewhere.
		expect(total(30.9, 7.2)).toEqual({ cols: 78, rows: 39 });
	});
});
