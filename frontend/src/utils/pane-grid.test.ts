import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PaneNode } from "../components/PaneContainer";
import type { TerminalRef } from "../components/Terminal";
import type { Box } from "./keyboard-cover";
import { cellSize, paneGrid } from "./pane-grid";
import { computeTotalSizeFromTree } from "./pane-tree";

const CELL = { width: 8, height: 18 };
const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });
// `grid` null is a terminal in a hidden parent: its box measures inside out.
const terminal = (grid: Box | null, cell: typeof CELL | null = CELL) =>
	({ getGridBox: () => grid ?? box(5.25, 3.5, -5.25, -3.5), getCellDimensions: () => cell, getSize: () => ({ cols: 80, rows: 24 }) }) as unknown as TerminalRef;

// Two panes side by side in 1280x745, a 14px root: the grid of each.
const PANES: Record<string, Box> = { chat: box(0, 55, 640, 800), shell: box(641, 55, 1280, 800) };
const GRIDS: Record<string, Box> = { chat: box(5.25, 76.5, 634.75, 796.5), shell: box(646.25, 76.5, 1274.75, 796.5) };
const paneBox = (id: string) => PANES[id] ?? null;

const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
beforeAll(() => {
	Object.assign(globalThis, { document: { documentElement: {} }, getComputedStyle: () => ({ fontSize: "14px" }) });
});
afterAll(() => {
	Object.assign(globalThis, saved);
});

describe("paneGrid", () => {
	test("a terminal on screen is measured", () => {
		const refs = new Map([["shell", terminal(GRIDS.shell)]]);
		expect(paneGrid("shell", refs, paneBox)).toEqual({ box: GRIDS.shell, cell: CELL });
	});

	test("a pane showing its chat has the grid its box would hold, in the cells of one on screen", () => {
		const refs = new Map([
			["chat", terminal(null, { width: 6, height: 14 })],
			["shell", terminal(GRIDS.shell)],
		]);
		expect(paneGrid("chat", refs, paneBox)).toEqual({ box: GRIDS.chat, cell: CELL });
	});

	test("a pane just mounted cannot be told yet", () => {
		const refs = new Map([
			["chat", terminal(GRIDS.chat, null)],
			["shell", terminal(GRIDS.shell)],
		]);
		expect(paneGrid("chat", refs, paneBox)).toBeNull();
		expect(paneGrid("gone", refs, paneBox)).toBeNull();
	});

	test("with no terminal on screen a hidden one's cells are used, if it has any", () => {
		expect(cellSize(new Map([["chat", terminal(null)]]))).toEqual(CELL);
		expect(cellSize(new Map([["chat", terminal(null, null)]]))).toBeNull();
	});
});

test("a chat beside a terminal does not hold the window to its hidden terminal's size", () => {
	const leaf = (id: string): PaneNode => ({ type: "terminal", sessionKey: "s", id });
	const root: PaneNode = { type: "split", id: "s", direction: "horizontal", ratio: [50, 50], children: [leaf("chat"), leaf("shell")] };
	const refs = { current: new Map<string, TerminalRef | null>([["chat", terminal(null, null)], ["shell", terminal(GRIDS.shell)]]) };
	const total = computeTotalSizeFromTree(root, refs, (id) => paneGrid(id, refs.current, paneBox));
	expect(total).toEqual({ cols: 158, rows: 40 });
});
