import { describe, expect, test } from "bun:test";
import type { PaneNode } from "../components/PaneContainer";
import { sameCover } from "../../../shared/pane-cover";
import { arrowSpot, besideCover, boxesOver, coverFromBoxes, coverStillHolds, KEYBOARD_SPOTS, type KeyboardSpot, nextSpot, type PaneBoxCells, parseSpot, snapSpot, spotLeft, spotName } from "./keyboard-cover";
import { paneSpans } from "./pane-boxes";

// Two panes side by side in a 1280x800 stage, 8x16 cells: the left pane is
// columns 0-79 drawn from x 0, the right 81-159 drawn from x 648.
const cell = { cellWidth: 8, cellHeight: 16, head: 22, foot: 0 };
const left: PaneBoxCells = { x: 0, y: 0, cols: 80, rows: 50, box: { left: 0, top: 0, right: 640, bottom: 800 }, ...cell };
const right: PaneBoxCells = { x: 81, y: 0, cols: 79, rows: 50, box: { left: 648, top: 0, right: 1280, bottom: 800 }, ...cell };

describe("coverFromBoxes", () => {
	test("at the bottom right: only the right pane, from the keyboard's top", () => {
		const keyboard = { left: 768, top: 548, right: 1280, bottom: 800 };
		expect(coverFromBoxes([left, right], keyboard, "bottom", 160, 50)).toEqual({
			edge: "bottom",
			rows: 16,
			col0: 96,
			col1: 160,
		});
	});

	test("rounds outwards, so a part-covered row or column counts as covered", () => {
		const keyboard = { left: 770, top: 550, right: 1280, bottom: 800 };
		const cover = coverFromBoxes([left, right], keyboard, "bottom", 160, 50);
		expect(cover?.col0).toBe(96);
		expect(cover?.rows).toBe(16);
	});

	test("across the middle: both panes, from the left one's columns to the right one's", () => {
		const keyboard = { left: 384, top: 548, right: 896, bottom: 800 };
		expect(coverFromBoxes([left, right], keyboard, "bottom", 160, 50)).toEqual({
			edge: "bottom",
			rows: 16,
			col0: 48,
			col1: 112,
		});
	});

	test("at the top: the rows down to the keyboard's bottom, and room for the strip above them", () => {
		const keyboard = { left: 768, top: 0, right: 1280, bottom: 252 };
		// (252 + 22) / 16 = 17.1: the grid starts at row 18, its strip just under the keyboard.
		expect(coverFromBoxes([left, right], keyboard, "top", 160, 50)).toEqual({
			edge: "top",
			rows: 18,
			col0: 96,
			col1: 160,
		});
	});

	test("at the top, a pane whose strip alone is under it is reached", () => {
		const lower: PaneBoxCells = { x: 81, y: 16, cols: 79, rows: 34, box: { left: 648, top: 262, right: 1280, bottom: 800 }, ...cell };
		const keyboard = { left: 768, top: 0, right: 1280, bottom: 252 };
		expect(coverFromBoxes([lower], keyboard, "top", 160, 50)?.rows).toBe(16 + 1);
	});

	test("a pane only touching it, or none at all, makes no cover", () => {
		const beside = { left: 640, top: 548, right: 648, bottom: 800 };
		expect(coverFromBoxes([left, right], beside, "bottom", 160, 50)).toBeUndefined();
		const away = { left: 1300, top: 548, right: 1800, bottom: 800 };
		expect(coverFromBoxes([left, right], away, "bottom", 160, 50)).toBeUndefined();
	});

	test("over a pane above the bottom one, it counts from that pane's rows", () => {
		const top: PaneBoxCells = { x: 0, y: 0, cols: 160, rows: 24, box: { left: 0, top: 0, right: 1280, bottom: 392 }, ...cell };
		const bottom: PaneBoxCells = { x: 0, y: 25, cols: 160, rows: 25, box: { left: 0, top: 400, right: 1280, bottom: 800 }, ...cell };
		const keyboard = { left: 768, top: 300, right: 1280, bottom: 800 };
		expect(coverFromBoxes([top, bottom], keyboard, "bottom", 160, 50)?.rows).toBe(50 - 18);
	});
});

describe("beside the panes, what they measure once the keyboard is over them", () => {
	// A column 744 high with 8x18 cells, the keyboard 268 of it. A pane's grid
	// starts 5px in from its left edge and 21 under its top, off the cells
	// counted from the column's edge, and ends 8 above its bottom.
	const column = { left: 0, top: 0, right: 1280, bottom: 744 };
	const above = { ...column, bottom: 476 };
	const below = { ...column, top: 268 };
	const inset = 21 + 8;
	const pane = (id: string, x: number, cols: number, l: number, r: number, t: number, b: number): PaneBoxCells & { id: string } => ({
		id, x, y: 0, cols, rows: 0,
		box: { left: l + 5, top: t + 21, right: r - 5, bottom: b - 8 },
		cellWidth: 8, cellHeight: 18, head: 21, foot: 8,
	});
	// Left | right over left | right, the upper ones given `share` of the rows.
	const leaf = (id: string): PaneNode => ({ type: "terminal", sessionKey: "s", id });
	const row = (id: string, a: string, b: string): PaneNode => ({ type: "split", id, direction: "horizontal", ratio: [50, 50], children: [leaf(a), leaf(b)] });
	const tree = (share: number): PaneNode => ({
		type: "split", id: "rows", direction: "vertical", ratio: [share * 100, 100 - share * 100], children: [row("u", "a", "b"), row("l", "c", "d")],
	});
	const spans = (stage: typeof column, share: number) => paneSpans(tree(share), stage.bottom - stage.top, inset);
	const at = (stage: typeof column, share: number, id: string) => {
		const { top, bottom } = spans(stage, share).get(id) ?? { top: 0, bottom: 0 };
		return [stage.top + top, stage.top + bottom] as const;
	};
	const panes = (stage: typeof column, share: number) => [
		pane("a", 0, 78, 0, 640, ...at(stage, share, "a")), pane("b", 79, 78, 641, 1280, ...at(stage, share, "b")),
		pane("c", 0, 78, 0, 640, ...at(stage, share, "c")), pane("d", 79, 78, 641, 1280, ...at(stage, share, "d")),
	];
	// Their cells in a window of `rows`.
	const placed = (list: readonly PaneBoxCells[], share: number, rows: number) => {
		const top = Math.round((rows - 1) * share);
		return list.map((p, i) => (i < 2 ? { ...p, y: 0, rows: top } : { ...p, y: top + 1, rows: rows - 1 - top }));
	};
	const bottomRight = { left: 768, top: 476, right: 1280, bottom: 744 };
	const bottomLeft = { left: 0, top: 476, right: 512, bottom: 744 };
	const topRight = { left: 768, top: 0, right: 1280, bottom: 268 };

	test("across the panes too, where the pane's sides were measured", () => {
		const across = new Map([["a", { start: 0, end: 641 }], ["b", { start: 642, end: 1280 }]]);
		const measured = panes(column, 0.75).map((p) => ({ ...p, lead: 6, tail: 6 }));
		const [a, b] = boxesOver(measured, spans(column, 0.75), column, across);
		expect([a.box.left, a.box.right, b.box.left, b.box.right]).toEqual([6, 635, 648, 1274]);
		// Not measured: left where they are.
		const [c] = boxesOver(panes(column, 0.75), spans(column, 0.75), column, across);
		expect([c.box.left, c.box.right]).toEqual([5, 635]);
	});

	test("the boxes are the ones the panes will have, their strips and padding kept", () => {
		for (const stage of [above, below]) {
			const over = boxesOver(panes(stage, 0.75), spans(column, 0.75), column);
			panes(column, 0.75).forEach((p, i) => {
				expect(over[i].box.top).toBeCloseTo(p.box.top);
				expect(over[i].box.bottom).toBeCloseTo(p.box.bottom);
				expect(over[i].box.left).toBe(p.box.left);
			});
		}
	});

	// The rows a stage measures: each grid's, and the seam between them.
	const rowsIn = (stage: typeof column, share: number) => {
		const [upper, , lower] = panes(stage, share).map((p) => Math.floor((p.box.bottom - p.box.top) / p.cellHeight));
		return upper + 1 + lower;
	};
	const send = (stage: typeof column, share: number, keyboard: typeof column, edge: "top" | "bottom") => {
		const over = rowsIn(column, share);
		return besideCover(placed(boxesOver(panes(stage, share), spans(column, share), column), share, over), keyboard, edge, 157, rowsIn(stage, share), over);
	};

	test("the columns are counted from the panes' boxes, rounded outwards", () => {
		// 79 + (768 - 646) / 8 = 94.25, where the column's edge would say 96.
		expect(send(above, 0.5, bottomRight, "bottom")).toMatchObject({ col0: 94, col1: 157 });
		expect(send(below, 0.5, topRight, "top")).toMatchObject({ edge: "top", col0: 94, col1: 157 });
		// 79 + (772 - 646) / 8 = 94.75: a column part covered counts.
		expect(send(above, 0.5, { ...bottomRight, left: 772 }, "bottom")).toMatchObject({ col0: 94 });
		// (501 - 5) / 8 = 62, where the column's edge would say 63.
		expect(send(above, 0.5, { ...bottomLeft, right: 501 }, "bottom")).toMatchObject({ col0: 0, col1: 62 });
	});

	test("the columns count every pane the keyboard will lie over, not only the row along its edge", () => {
		// Upper seam at 853, lower at 385: over the panes the keyboard reaches the upper left one too.
		const uneven = (stage: typeof column) => {
			return [
				pane("a", 0, 104, 0, 853, ...at(stage, 0.8, "a")), pane("b", 105, 52, 854, 1280, ...at(stage, 0.8, "b")),
				pane("c", 0, 47, 0, 385, ...at(stage, 0.8, "c")), pane("d", 48, 109, 386, 1280, ...at(stage, 0.8, "d")),
			];
		};
		const middle = { left: 384, top: 476, right: 896, bottom: 744 };
		const over = placed(uneven(column), 0.8, 39);
		const cover = besideCover(placed(boxesOver(uneven(above), spans(column, 0.8), column), 0.8, 39), middle, "bottom", 157, 24, 39);
		const measured = coverFromBoxes(over, middle, "bottom", 157, 39);
		expect(cover && [cover.col0, cover.col1]).toEqual([47, 112]);
		expect(measured && [measured.col0, measured.col1]).toEqual([47, 112]);
	});

	test("going over the panes sends nothing more", () => {
		for (const [keyboard, edge, stage] of [[bottomRight, "bottom", above], [bottomLeft, "bottom", above], [topRight, "top", below]] as const) {
			const over = rowsIn(column, 0.5);
			const measured = coverFromBoxes(placed(panes(column, 0.5), 0.5, over), keyboard, edge, 157, over);
			expect(coverStillHolds(send(stage, 0.5, keyboard, edge), measured)).toBe(true);
		}
	});

	test("beside the keyboard the panes are left no more rows than they have", () => {
		for (const share of [0.3, 0.5, 0.7, 0.8, 0.85]) {
			const cover = send(above, share, bottomRight, "bottom");
			expect(rowsIn(column, share) - (cover?.rows ?? 0)).toBeLessThanOrEqual(rowsIn(above, share));
		}
	});

	test("over a row of panes lower than the keyboard its whole height is sent, whatever the panes fit now", () => {
		const over = placed(boxesOver(panes(above, 0.8), spans(column, 0.8), column), 0.8, 38);
		expect(coverFromBoxes(over, bottomRight, "bottom", 157, 38)?.rows).toBe(13);
		// 268 / 18 = 14.9.
		for (const rows of [23, 24, 25]) expect(besideCover(over, bottomRight, "bottom", 157, rows, 38)?.rows).toBe(15);
	});

	test("over that row it measures fewer rows, and what was sent stands", () => {
		const over = placed(boxesOver(panes(above, 0.8), spans(column, 0.8), column), 0.8, 38);
		const sent = besideCover(over, bottomRight, "bottom", 157, 23, 38);
		expect(sent).toMatchObject({ rows: 15, over: 13 });
		expect(coverStillHolds(sent, coverFromBoxes(over, bottomRight, "bottom", 157, 38))).toBe(true);
	});

	test("room under a pane's grid is not counted as the keyboard's, or it is measured away once over the panes", () => {
		// A pane 65 rows of 18px from y 77, its grid ending 33px above the stage's bottom.
		const tall: PaneBoxCells = { x: 0, y: 0, cols: 48, rows: 65, box: { left: 5, top: 77, right: 389, bottom: 1247 }, cellWidth: 8, cellHeight: 18, head: 21.5, foot: 33 };
		const keyboard = { left: 0, top: 998, right: 402, bottom: 1280 };
		const measured = coverFromBoxes([tall], keyboard, "bottom", 97, 65);
		expect(measured?.rows).toBe(14);
		// The keyboard is 282 / 18 = 15.7 rows.
		expect(coverStillHolds(besideCover([tall], keyboard, "bottom", 97, 51, 65), measured)).toBe(true);
	});

	test("a keyboard over no pane has no cover to send", () => {
		expect(besideCover([], bottomRight, "bottom", 157, 24, 39)).toBeUndefined();
	});
});

describe("spots", () => {
	const region = { left: 0, top: 0, right: 1200, bottom: 800 };

	test("a keyboard let go settles at the nearer edge, in the third it is in", () => {
		expect(snapSpot(100, 700, region)).toEqual({ edge: "bottom", align: "left" });
		expect(snapSpot(600, 100, region)).toEqual({ edge: "top", align: "center" });
		expect(snapSpot(1100, 401, region)).toEqual({ edge: "bottom", align: "right" });
	});

	test("its left edge at each place", () => {
		expect(spotLeft({ edge: "bottom", align: "left" }, 1200, 512)).toBe(0);
		expect(spotLeft({ edge: "bottom", align: "center" }, 1200, 512)).toBe(344);
		expect(spotLeft({ edge: "top", align: "right" }, 1200, 512)).toBe(688);
		expect(spotLeft({ edge: "top", align: "right" }, 400, 512)).toBe(0);
	});

	test("a place is stored by name, and an unknown one reads as none", () => {
		expect(parseSpot(spotName({ edge: "top", align: "center" }))).toEqual({ edge: "top", align: "center" });
		expect(parseSpot("floating")).toBeNull();
	});
});

test("sameCover: a change of edge or columns is a change, no rows is no cover", () => {
	const a = { edge: "bottom" as const, rows: 16, col0: 96, col1: 160 };
	expect(sameCover(a, { ...a })).toBe(true);
	expect(sameCover(a, { ...a, edge: "top" })).toBe(false);
	expect(sameCover(a, { ...a, col0: 95 })).toBe(false);
	expect(sameCover({ ...a, rows: 0 }, undefined)).toBe(true);
	expect(sameCover(a, { ...a, over: 16 })).toBe(true);
	expect(sameCover(a, { ...a, over: 14 })).toBe(false);
});

test("coverStillHolds: the last cover stands for one a cell inside it, never for one past it", () => {
	const prev = { edge: "bottom" as const, rows: 15, col0: 94, col1: 158 };
	expect(coverStillHolds(prev, { ...prev, col0: 95 })).toBe(true);
	expect(coverStillHolds(prev, { ...prev, rows: 14 })).toBe(true);
	expect(coverStillHolds(prev, { ...prev, rows: 16 })).toBe(false);
	expect(coverStillHolds(prev, { ...prev, col0: 93 })).toBe(false);
	expect(coverStillHolds(prev, { ...prev, col0: 96 })).toBe(false);
	expect(coverStillHolds(prev, { ...prev, edge: "top" })).toBe(false);
	expect(coverStillHolds(undefined, prev)).toBe(false);
	// Fewer rows over the panes than beside them.
	const both = { ...prev, rows: 17, over: 14 };
	expect(coverStillHolds(both, { ...prev, rows: 14 })).toBe(true);
	expect(coverStillHolds(both, { ...prev, rows: 15 })).toBe(false);
	expect(coverStillHolds(both, { ...prev, rows: 14, over: 14 })).toBe(false);
	expect(coverStillHolds({ ...prev, rows: 14 }, both)).toBe(false);
});

describe("the handle without a finger", () => {
	const at = (name: string) => parseSpot(name) as KeyboardSpot;

	test("pressed, it goes through every place and back", () => {
		const seen = [at("bottom-right")];
		for (let i = 0; i < KEYBOARD_SPOTS.length; i++) seen.push(nextSpot(seen[i]));
		expect(new Set(seen.map(spotName)).size).toBe(KEYBOARD_SPOTS.length);
		expect(spotName(seen[KEYBOARD_SPOTS.length])).toBe("bottom-right");
	});

	test("an arrow moves it that way, and no further than the end", () => {
		const go = (from: string, key: string) => spotName(arrowSpot(at(from), key) as KeyboardSpot);
		expect(go("bottom-right", "ArrowLeft")).toBe("bottom-center");
		expect(go("bottom-center", "ArrowLeft")).toBe("bottom-left");
		expect(go("bottom-left", "ArrowLeft")).toBe("bottom-left");
		expect(go("top-center", "ArrowRight")).toBe("top-right");
		expect(go("top-right", "ArrowRight")).toBe("top-right");
		expect(go("bottom-center", "ArrowUp")).toBe("top-center");
		expect(go("top-center", "ArrowDown")).toBe("bottom-center");
		expect(arrowSpot(at("top-center"), "Tab")).toBeNull();
	});

	test("where only the edge is its own, its place across stays", () => {
		expect(spotName(nextSpot(at("bottom-right"), true))).toBe("top-right");
		expect(spotName(nextSpot(at("top-right"), true))).toBe("bottom-right");
		expect(spotName(arrowSpot(at("bottom-right"), "ArrowLeft", true) as KeyboardSpot)).toBe("bottom-right");
		expect(spotName(arrowSpot(at("bottom-right"), "ArrowUp", true) as KeyboardSpot)).toBe("top-right");
	});
});
