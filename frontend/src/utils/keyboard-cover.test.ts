import { describe, expect, test } from "bun:test";
import { besideColumns, coverFromBoxes, coverStillHolds, type PaneBoxCells, parseSpot, sameCover, snapSpot, spotLeft, spotName } from "./keyboard-cover";

// Two panes side by side in a 1280x800 stage, 8x16 cells: the left pane is
// columns 0-79 drawn from x 0, the right 81-159 drawn from x 648.
const cell = { cellWidth: 8, cellHeight: 16, head: 22 };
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

describe("besideColumns", () => {
	// The keyboard below the panes: left | upper right / lower right in a
	// column 548 high, the keyboard under it.
	const column = { left: 0, top: 0, right: 1280, bottom: 548 };
	const tall = { ...left, rows: 32, box: { left: 0, top: 22, right: 640, bottom: 548 } };
	const upper = { ...right, rows: 15, box: { left: 648, top: 22, right: 1280, bottom: 270 } };
	const lower = { ...right, y: 16, rows: 16, box: { left: 648, top: 292, right: 1280, bottom: 548 } };
	const below = (l: number, r: number) => ({ left: l, top: 548, right: r, bottom: 800 });

	test("the columns coverFromBoxes gives the same panes once the keyboard is over them", () => {
		const keyboard = below(384, 896);
		expect(besideColumns([tall, upper, lower], keyboard, "bottom", column, 160)).toEqual({ col0: 48, col1: 112 });
		const over = coverFromBoxes([left, right], { ...keyboard, top: 548 }, "bottom", 160, 50);
		expect(over && { col0: over.col0, col1: over.col1 }).toEqual({ col0: 48, col1: 112 });
	});

	test("counted from a pane's box, not from the column's edge", () => {
		// The right pane's box starts 8px past its first column's place, so the
		// keyboard's left edge at 770 is column 96 in it, where 770 / 8 would say 96.25.
		expect(besideColumns([tall, upper, lower], below(768, 1280), "bottom", column, 160)).toEqual({ col0: 96, col1: 160 });
	});

	test("only the panes along the keyboard's edge", () => {
		// The upper right pane lies across the keyboard's columns but ends above it.
		expect(besideColumns([upper], below(768, 1280), "bottom", column, 160)).toBeUndefined();
	});

	test("at the top: the panes whose strip starts at the column's top", () => {
		const top = { left: 0, top: 252, right: 1280, bottom: 800 };
		const high = { ...right, rows: 15, box: { left: 648, top: 274, right: 1280, bottom: 520 } };
		const low = { ...right, y: 16, rows: 16, box: { left: 648, top: 542, right: 1280, bottom: 800 } };
		const keyboard = { left: 768, top: 0, right: 1280, bottom: 252 };
		expect(besideColumns([high, low], keyboard, "top", top, 160)).toEqual({ col0: 96, col1: 160 });
		expect(besideColumns([low], keyboard, "top", top, 160)).toBeUndefined();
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
});
