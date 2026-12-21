import { describe, expect, test } from "bun:test";
import type { PaneNode } from "../components/PaneContainer";
import { childLengths, childLengthsCss, dragDivider, MIN_PANE_CELLS, paneSpans, SEAM_PX } from "./pane-boxes";
import { layoutCells } from "./pane-cells";

type SplitNode = Extract<PaneNode, { type: "split" }>;
const leaf = (id: string): PaneNode => ({ type: "terminal", sessionKey: "s", id });
const split = (id: string, direction: "horizontal" | "vertical", ratio: number[], children: PaneNode[]): SplitNode => ({
	type: "split", id, direction, ratio, children,
});

const INSET = 25;
const CELL = 18;
const HEIGHT = 745;

// The tree as the server lays it out in `rows`, its ratios the cells it gave.
function laidOut(node: PaneNode, rows: number): PaneNode {
	const { splits } = layoutCells(node, 157, rows);
	const walk = (n: PaneNode): PaneNode => {
		if (n.type !== "split") return n;
		const cells = splits.get(n.id);
		if (!cells) throw new Error(n.id);
		return { ...n, ratio: [cells.first, cells.usable - cells.first], cells: cells.usable + 1, children: n.children.map(walk) };
	};
	return walk(node);
}

describe("boxes", () => {
	const stacks: [string, number, (r: number) => PaneNode][] = [
		["two", 2, (r) => split("s", "vertical", [r, 100 - r], [leaf("a"), leaf("b")])],
		["three", 3, (r) => split("s", "vertical", [r, 100 - r], [leaf("a"), split("t", "vertical", [50, 50], [leaf("b"), leaf("c")])])],
		["two beside one", 2, (r) => split("h", "horizontal", [50, 50], [split("s", "vertical", [r, 100 - r], [leaf("a"), leaf("b")]), leaf("c")])],
	];

	test("every pane's box holds the rows it was given, at any share", () => {
		for (const [name, deep, build] of stacks) {
			// The most rows that fit: the strips and seams off, a row back per separator.
			const rows = Math.floor((HEIGHT - deep * INSET - (deep - 1) * SEAM_PX) / CELL) + deep - 1;
			for (let r = 3; r <= 97; r++) {
				const tree = laidOut(build(r), rows);
				const { panes, splits } = layoutCells(tree, 157, rows);
				// Too few cells to split again: the server gives a row more than there is.
				if ([...splits.values()].some((c) => c.usable < 2)) continue;
				for (const [id, span] of paneSpans(tree, HEIGHT, INSET)) {
					const room = span.bottom - span.top - INSET;
					expect({ name, r, id, fits: room + 0.001 >= (panes.get(id)?.rows ?? 0) * CELL }).toEqual({ name, r, id, fits: true });
				}
			}
		}
	});

	test("the children and their seams fill the split", () => {
		const node = split("s", "vertical", [70, 20, 10], [leaf("a"), leaf("b"), leaf("c")]);
		expect(childLengths(node, HEIGHT, INSET).reduce((a, b) => a + b, 2 * SEAM_PX)).toBeCloseTo(HEIGHT);
	});

	test("the lengths drawn are the ones counted in pixels", () => {
		const inner = split("t", "vertical", [30, 70], [leaf("b"), split("x", "horizontal", [50, 50], [leaf("c"), leaf("d")])]);
		const node = split("s", "vertical", [80, 20], [leaf("a"), inner]);
		// `calc(P% + N * (18px + 0.5rem) + Spx)` at a 14px root.
		const px = childLengthsCss(node).map((css) => {
			const m = css.match(/^calc\((\S+)% \+ (\S+) \* \((\S+)px \+ (\S+)rem\) \+ (\S+)px\)$/);
			if (!m) throw new Error(css);
			const [pct, n, rail, rem, seam] = m.slice(1).map(Number);
			return (pct / 100) * HEIGHT + n * (rail + rem * 14) + seam;
		});
		childLengths(node, HEIGHT, INSET).forEach((l, i) => {
			expect(px[i]).toBeCloseTo(l);
		});
	});
});

describe("dragDivider", () => {
	const min = MIN_PANE_CELLS.rows * CELL;
	const drag = (root: PaneNode, id: string, index: number, pos: number, length = HEIGHT) =>
		dragDivider(root, id, index, { pos, length, inset: INSET, min });
	const sizes = (root: PaneNode) => [...paneSpans(root, HEIGHT, INSET).values()].map((s) => s.bottom - s.top);
	const two = split("s", "vertical", [50, 50], [leaf("a"), leaf("b")]);
	const three = split("s", "vertical", [50, 50], [leaf("a"), split("t", "vertical", [50, 50], [leaf("b"), leaf("c")])]);

	test("the divider lands where it is held", () => {
		expect(paneSpans(drag(two, "s", 0, 500), HEIGHT, INSET).get("a")?.bottom).toBeCloseTo(500);
	});

	test("only the two panes against the divider change size", () => {
		const [, , last] = sizes(three);
		const after = sizes(drag(three, "s", 0, 420));
		expect(after[0]).toBeCloseTo(420);
		expect(after[2]).toBeCloseTo(last);
	});

	test("the cells it makes keep the other panes' boxes too, through a nested split's separators", () => {
		const cells = laidOut(three, 39);
		const was = sizes(cells);
		const after = sizes(drag(cells, "s", 0, 420));
		expect(after[0]).toBeCloseTo(420);
		expect(after[2]).toBeCloseTo(was[2]);
	});

	test("neither side is left less than the least, however far it is pulled at once", () => {
		expect(sizes(drag(two, "s", 0, 5000))[1]).toBeCloseTo(min + INSET);
		expect(sizes(drag(two, "s", 0, -5000))[0]).toBeCloseTo(min + INSET);
		expect(sizes(drag(three, "s", 0, 5000))[1]).toBeCloseTo(min + INSET);
	});

	test("a divider across a row of panes stops at the one with least to give", () => {
		const root = split("s", "vertical", [50, 50], [
			leaf("a"),
			split("h", "horizontal", [50, 50], [leaf("b"), split("t", "vertical", [20, 80], [leaf("c"), leaf("d")])]),
		]);
		const spans = paneSpans(drag(root, "s", 0, 5000), HEIGHT, INSET);
		const c = spans.get("c");
		expect(c && c.bottom - c.top).toBeCloseTo(min + INSET);
		const before = paneSpans(root, HEIGHT, INSET).get("d");
		expect(spans.get("d")?.top).toBeCloseTo(before?.top ?? 0);
	});

	test("a pane already under the least keeps its size and can only grow", () => {
		const small = split("s", "vertical", [95, 5], [leaf("a"), leaf("b")]);
		const was = sizes(small)[1];
		expect(was).toBeLessThan(min + INSET);
		expect(sizes(drag(small, "s", 0, 5000))[1]).toBeCloseTo(was);
		expect(sizes(drag(small, "s", 0, 600))[0]).toBeCloseTo(600);
	});
});
