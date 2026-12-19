import { describe, expect, it } from "bun:test";
import { fitCells } from "./terminal-fit";

const style = (v: Record<string, string>) => ({ getPropertyValue: (n: string) => v[n] ?? "" });

describe("fitCells", () => {
	it("leaves the parent's padding out under border-box", () => {
		// The tablet's numbers: a 665.956px pane with 3.5px either side and 6px cells.
		const s = style({ "box-sizing": "border-box", width: "665.956px", height: "400px", "padding-left": "3.5px", "padding-right": "3.5px", "padding-top": "3.5px", "padding-bottom": "3.5px" });
		expect(fitCells(s, { width: 6, height: 15 })).toEqual({ cols: 109, rows: 26 });
	});

	it("takes the width as the content box under content-box", () => {
		const s = style({ "box-sizing": "content-box", width: "660px", height: "300px", "padding-left": "4px" });
		expect(fitCells(s, { width: 6, height: 15 })).toEqual({ cols: 110, rows: 20 });
	});

	it("counts a width a hair under a whole number of cells as that many", () => {
		const s = style({ "box-sizing": "border-box", width: "599.998px", height: "150px" });
		expect(fitCells(s, { width: 6, height: 15 })).toEqual({ cols: 100, rows: 10 });
	});

	it("measures nothing for a parent that is not laid out", () => {
		// display: none computes width and height as "auto".
		const hidden = style({ "box-sizing": "border-box", width: "auto", height: "auto", "padding-left": "3.5px" });
		expect(fitCells(hidden, { width: 6, height: 15 })).toBeUndefined();
		const collapsed = style({ "box-sizing": "border-box", width: "0px", height: "300px" });
		expect(fitCells(collapsed, { width: 6, height: 15 })).toBeUndefined();
	});
});
