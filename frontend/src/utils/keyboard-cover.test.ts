import { describe, expect, test } from "bun:test";
import { coverFromBoxes, coverStillHolds, keyboardLeavesRoom, type PaneBoxCells, parseSpot, sameCover, snapSpot, spotLeft, spotName } from "./keyboard-cover";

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

describe("keyboardLeavesRoom", () => {
	const leaf = (id: string) => ({ type: "terminal", id });
	const stage = { width: 1024, height: 712 };
	const cellSize = { width: 8, height: 18 };
	const chrome = { x: 12, y: 26 };
	// Bottom right, 512 x 266.
	const keyboard = { left: 512, top: 446, right: 1024, bottom: 712 };
	const nested = (share: number) => ({
		type: "split",
		id: "s0",
		direction: "horizontal" as const,
		ratio: [50, 50],
		children: [
			leaf("%1"),
			{ type: "split", id: "s1", direction: "vertical" as const, ratio: [share, 100 - share], children: [leaf("%2"), leaf("%3")] },
		],
	});

	test("a pane under it whole leaves no room", () => {
		expect(keyboardLeavesRoom(nested(76), stage, keyboard, cellSize, chrome, true)).toBe(false);
	});

	test("a pane with room above it is fine", () => {
		expect(keyboardLeavesRoom(nested(40), stage, keyboard, cellSize, chrome, true)).toBe(true);
	});

	test("going back over the panes takes more room than staying", () => {
		// The lower right pane starts at 712 * 0.44 = 313: (446 - 313 - 26) / 18 = 5 rows above the keyboard.
		const share = 44;
		expect(keyboardLeavesRoom(nested(share), stage, keyboard, cellSize, chrome, true)).toBe(true);
		expect(keyboardLeavesRoom(nested(share), stage, keyboard, cellSize, chrome, false)).toBe(false);
	});
});
