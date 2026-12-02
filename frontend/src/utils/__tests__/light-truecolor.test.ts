import { describe, expect, test } from "bun:test";
import { adaptLineForLight, lightBackground, lightForeground } from "../light-truecolor";

const lum = ([r, g, b]: number[]) => (Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255;

describe("light truecolor", () => {
	test("a near-black diff background becomes a pale wash of the same hue", () => {
		const red = lightBackground([61, 1, 0]);
		expect(lum(red)).toBeGreaterThan(0.85);
		expect(red[0]).toBeGreaterThan(red[1]);
		const green = lightBackground([2, 40, 0]);
		expect(lum(green)).toBeGreaterThan(0.85);
		expect(green[1]).toBeGreaterThan(green[0]);
		expect(lum(lightBackground([55, 55, 55]))).toBeGreaterThan(0.8);
	});

	test("a mid-tone background is left as sent", () => {
		expect(lightBackground([215, 119, 87])).toEqual([215, 119, 87]);
	});

	test("white text becomes dark, mid-tone text is left as sent", () => {
		expect(lum(lightForeground([255, 255, 255]))).toBeLessThan(0.2);
		expect(lightForeground([215, 119, 87])).toEqual([215, 119, 87]);
		expect(lightForeground([136, 136, 136])).toEqual([136, 136, 136]);
	});

	test("rewrites RGB colors inside a line and keeps everything else", () => {
		const line = "\x1b[48;2;61;1;0m\x1b[38;2;255;255;255m- old\x1b[0m plain \x1b[31mred\x1b[0m";
		const out = adaptLineForLight(line);
		expect(out).not.toContain("48;2;61;1;0");
		expect(out).not.toContain("38;2;255;255;255");
		expect(out).toContain("- old\x1b[0m plain \x1b[31mred\x1b[0m");
	});

	test("handles colors combined with other attributes in one sequence", () => {
		const out = adaptLineForLight("\x1b[1;48;2;2;40;0;4mx");
		expect(out.startsWith("\x1b[1;48;2;")).toBe(true);
		expect(out.endsWith(";4mx")).toBe(true);
		expect(out).not.toContain("48;2;2;40;0");
	});

	test("maps 256-color cube and greys, but not the 16 theme colors", () => {
		expect(adaptLineForLight("\x1b[48;5;236mx")).toMatch(new RegExp("^\x1b\\[48;2;\\d+;\\d+;\\d+mx$"));
		expect(adaptLineForLight("\x1b[48;5;1mx")).toBe("\x1b[48;5;1mx");
		expect(adaptLineForLight("\x1b[38;5;250mx").startsWith("\x1b[38;2;")).toBe(true);
	});

	test("a line with no fixed colors comes back unchanged", () => {
		const line = "\x1b[32m+ new\x1b[0m text";
		expect(adaptLineForLight(line)).toBe(line);
	});
});
