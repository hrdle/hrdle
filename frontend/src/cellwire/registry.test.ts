import { describe, expect, test } from "bun:test";
import { CellGrid } from "../../../shared/cell-grid";
import { textViewport } from "./registry";

describe("textViewport", () => {
	test("rows read as plain text, with the grid's cursor, modes and scroll position", () => {
		const g = new CellGrid();
		g.cols = 4;
		g.rows = 2;
		g.cp = new Uint32Array([0x68, 0x69, 0, 0, 0x65e5, 0, 0x21, 0]);
		g.st = new Uint32Array(8);
		g.wd = new Uint8Array([1, 1, 1, 1, 2, 0, 1, 1]);
		g.cursor = { x: 3, y: 1, visible: true };
		g.altScreen = true;
		g.history = 40;
		g.offset = 5;
		const v = textViewport("block:x", g);
		expect(v.lines).toEqual(["hi  ", "日! "]);
		expect(v).toMatchObject({
			cols: 4,
			rows: 2,
			cursor: { x: 3, y: 1, visible: true },
			modes: { altScreen: true, bracketedPaste: false },
			historySize: 40,
			offset: 5,
			atTail: false,
		});
	});
});
