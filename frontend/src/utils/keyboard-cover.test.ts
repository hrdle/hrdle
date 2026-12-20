import { describe, expect, test } from "bun:test";
import { coveredRows, coverColumn, coverRows, fitMinHeight, keyboardFitsBeside, leafShares, rightKeyboardLeft } from "./keyboard-cover";

type Node = { type: string; id: string; direction?: "horizontal" | "vertical"; ratio?: number[]; children?: Node[] };
const leaf = (id: string): Node => ({ type: "terminal", id });
const split = (direction: "horizontal" | "vertical", ratio: number[], ...children: Node[]): Node => ({
	type: "split",
	id: `s-${direction}`,
	direction,
	ratio,
	children,
});

describe("coveredRows", () => {
	const cover = { left: 640, top: 480, right: 1280, bottom: 800 };

	test("a pane beside the cover keeps every row", () => {
		const pane = { left: 0, top: 60, right: 640.5, bottom: 800 };
		expect(coveredRows(pane, 80, 18, 39, cover)).toBe(0);
	});

	test("a pane under the cover loses the rows below its top edge", () => {
		const pane = { left: 644, top: 60, right: 1280, bottom: 800 };
		// Rows start at 80; floor((480 - 80) / 18) = 22 stay.
		expect(coveredRows(pane, 80, 18, 39, cover)).toBe(17);
	});

	test("a pane ending above the cover is not under it", () => {
		const pane = { left: 644, top: 60, right: 1280, bottom: 470 };
		expect(coveredRows(pane, 80, 18, 21, cover)).toBe(0);
	});

	test("a pane keeps one row however far up the cover reaches", () => {
		const pane = { left: 644, top: 60, right: 1280, bottom: 800 };
		expect(coveredRows(pane, 80, 18, 39, { ...cover, top: 70 })).toBe(38);
	});

	test("no cover, no cut", () => {
		expect(coveredRows({ left: 0, top: 0, right: 10, bottom: 10 }, 0, 18, 39, null)).toBe(0);
	});
});

describe("leafShares", () => {
	test("splits divide the stage by their ratios", () => {
		const boxes = leafShares(split("horizontal", [25, 75], leaf("a"), split("vertical", [50, 50], leaf("b"), leaf("c"))));
		expect(boxes.map((b) => [b.id, b.left, b.top, b.right, b.bottom])).toEqual([
			["a", 0, 0, 0.25, 1],
			["b", 0.25, 0, 1, 0.5],
			["c", 0.25, 0.5, 1, 1],
		]);
	});
});

describe("keyboardFitsBeside", () => {
	const stage = { width: 1280, height: 745 };
	const keyboard = { width: 640, height: 315 };

	test("left and right panes: the right one keeps room above the keyboard", () => {
		expect(keyboardFitsBeside(split("horizontal", [50, 50], leaf("a"), leaf("b")), stage, keyboard, 160)).toBe(true);
	});

	test("one pane fits as long as the keyboard leaves room above it", () => {
		expect(keyboardFitsBeside(leaf("a"), stage, keyboard, 160)).toBe(true);
		expect(keyboardFitsBeside(leaf("a"), stage, { width: 640, height: 600 }, 160)).toBe(false);
	});

	test("a keyboard reaching under every pane is no better than full width", () => {
		const root = split("horizontal", [50, 50], leaf("a"), leaf("b"));
		expect(keyboardFitsBeside(root, { width: 800, height: 1225 }, { width: 560, height: 315 }, 160)).toBe(false);
	});

	test("a short pane under the keyboard sends it back to full width", () => {
		const root = split("horizontal", [50, 50], leaf("a"), split("vertical", [50, 50], leaf("b"), leaf("c")));
		expect(keyboardFitsBeside(root, stage, keyboard, 160)).toBe(false);
	});

	test("a pane on the line stays where it is, whichever way the cells round", () => {
		// The same server ratio, in the cells of the full-width layout (37 rows)
		// and of the right-hand one (55 rows): one fits at 160 and the other not.
		const stage1097 = { width: 1280, height: 1041 };
		const atFull = split("horizontal", [50, 50], leaf("a"), split("vertical", [20, 17], leaf("b"), leaf("c")));
		const atRight = split("horizontal", [50, 50], leaf("a"), split("vertical", [30, 25], leaf("b"), leaf("c")));
		expect(keyboardFitsBeside(atFull, stage1097, keyboard, 160)).toBe(true);
		expect(keyboardFitsBeside(atRight, stage1097, keyboard, 160)).toBe(false);
		expect(keyboardFitsBeside(atFull, stage1097, keyboard, fitMinHeight(false))).toBe(true);
		expect(keyboardFitsBeside(atRight, stage1097, keyboard, fitMinHeight(true))).toBe(true);
	});
});

describe("coverColumn", () => {
	const twoPanes = split("horizontal", [50, 50], leaf("a"), leaf("b"));

	test("halfway between the pane clear of the keyboard and the one under it", () => {
		expect(coverColumn(twoPanes, 1280, 640, 158)).toBe(119);
	});

	test("in the cells of the window being sent, not of the last layout", () => {
		expect(coverColumn(twoPanes, 1280, 640, 80)).toBe(60);
	});

	test("keeps the last column while it divides the panes the same way", () => {
		expect(coverColumn(twoPanes, 1280, 640, 158, 100)).toBe(100);
		expect(coverColumn(leaf("b"), 1280, 640, 158, 100)).toBe(100);
	});

	test("moves when the last one would cut a pane clear of the keyboard", () => {
		expect(coverColumn(twoPanes, 1280, 640, 158, 60)).toBe(119);
	});

	test("one pane under the keyboard is cut whatever the column", () => {
		expect(coverColumn(leaf("b"), 1280, 640, 158)).toBe(79);
	});

	test("only panes reaching the bottom count", () => {
		const root = split("vertical", [50, 50], twoPanes, leaf("c"));
		expect(coverColumn(root, 1280, 640, 158)).toBe(79);
	});
});

describe("coverRows", () => {
	test("what the panes measure, or the last value while it hides nothing more and wastes at most a row", () => {
		expect(coverRows(17)).toBe(17);
		expect(coverRows(17, 18)).toBe(18);
		expect(coverRows(17, 17)).toBe(17);
		expect(coverRows(17, 19)).toBe(17);
		expect(coverRows(18, 17)).toBe(18);
	});
});

describe("rightKeyboardLeft", () => {
	test("snaps to a split near the usual edge", () => {
		const root = split("horizontal", [51, 49], leaf("a"), leaf("b"));
		expect(rightKeyboardLeft(root, 1280, 640, 96, 480)).toBe(Math.round(0.51 * 1280));
	});

	test("keeps the usual edge when no split is near", () => {
		const root = split("horizontal", [25, 75], leaf("a"), leaf("b"));
		expect(rightKeyboardLeft(root, 1280, 640, 96, 480)).toBe(640);
		expect(rightKeyboardLeft(leaf("a"), 1280, 640, 96, 480)).toBe(640);
	});

	test("only a split reaching the bottom counts", () => {
		const root = split("vertical", [50, 50], split("horizontal", [52, 48], leaf("a"), leaf("b")), leaf("c"));
		expect(rightKeyboardLeft(root, 1280, 640, 96, 480)).toBe(640);
	});

	test("never narrower than the least width", () => {
		const root = split("horizontal", [70, 30], leaf("a"), leaf("b"));
		expect(rightKeyboardLeft(root, 1280, 560, 200, 480)).toBe(720);
	});
});
