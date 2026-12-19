import { describe, expect, test } from "bun:test";
import { toneAnsi, toneAt, toneHex, toneLevel, toneLine, toneRgb, toneTextOnGround } from "./terminal-tone";

const isGrey = ([r, g, b]: number[]) => r === g && g === b;

describe("toneLevel", () => {
	test("a grey keeps its brightness", () => {
		expect(toneLevel([128, 128, 128])).toBeCloseTo(128 / 255, 5);
	});

	test("Claude Code's added and removed diff rows, equally bright, come apart", () => {
		const added = toneLevel([34, 92, 43]);
		const removed = toneLevel([122, 41, 54]);
		expect(added - removed).toBeGreaterThan(0.1);
	});

	test("green text reads brighter than red text", () => {
		expect(toneLevel([78, 186, 101])).toBeGreaterThan(toneLevel([255, 107, 128]) + 0.1);
	});
});

describe("toneRgb", () => {
	test("Mono turns every colour grey", () => {
		for (const rgb of [
			[255, 0, 0],
			[0, 255, 0],
			[12, 34, 200],
		] as [number, number, number][]) {
			expect(isGrey(toneRgb(rgb, "mono"))).toBe(true);
		}
	});

	test("Phosphor turns every colour green", () => {
		const [r, g, b] = toneRgb([255, 0, 200], "phosphor");
		expect(g).toBeGreaterThan(r);
		expect(g).toBeGreaterThan(b);
	});

	test("the ramp ends at the tone's ground and its brightest trace", () => {
		expect(toneAt(0, "mono")).toEqual([0, 0, 0]);
		expect(toneAt(1, "mono")).toEqual([255, 255, 255]);
		expect(toneAt(1, "phosphor")).toEqual([216, 255, 228]);
		expect(toneAt(2, "phosphor")).toEqual([216, 255, 228]);
	});

	test("toneHex reads and writes six-digit hex", () => {
		expect(toneHex("#808080", "mono")).toBe("#808080");
	});
});

describe("toneAnsi", () => {
	test("all 16 colours differ in brightness from the ones they are told apart from", () => {
		const ansi = toneAnsi("mono");
		const level = (name: keyof typeof ansi) => Number.parseInt(ansi[name].slice(1, 3), 16);
		expect(level("green")).toBeGreaterThan(level("red"));
		expect(level("yellow")).toBeGreaterThan(level("green"));
		expect(level("blue")).not.toBe(level("red"));
		for (const name of ["red", "green", "yellow", "blue", "magenta", "cyan", "black"] as const) {
			const bright = `bright${name[0].toUpperCase()}${name.slice(1)}` as keyof typeof ansi;
			expect(level(bright)).toBeGreaterThan(level(name));
		}
		const levels = Object.keys(ansi).map((k) => level(k as keyof typeof ansi));
		expect(new Set(levels).size).toBe(levels.length);
	});

	test("chat text on the tone's ground keeps a pure red above the ground", () => {
		const [grey] = toneTextOnGround([255, 0, 0], "mono");
		expect(grey).toBeGreaterThan(toneRgb([255, 0, 0], "mono")[0]);
		expect(grey).toBeGreaterThan(90);
	});
});

describe("toneLine", () => {
	test("rewrites truecolour and the 256-colour cube, and leaves the 16 to the palette", () => {
		const line = "\x1b[38;2;255;0;0mred\x1b[48;5;22mbg\x1b[31mansi\x1b[0m";
		const out = toneLine(line, "mono");
		expect(out).not.toContain("38;2;255;0;0");
		expect(out).not.toContain("48;5;22");
		expect(out).toContain("\x1b[31m");
		const greys = [...out.matchAll(/[34]8;2;(\d+);(\d+);(\d+)/g)].map((m) => [m[1], m[2], m[3]].map(Number));
		expect(greys).toHaveLength(2);
		for (const g of greys) expect(isGrey(g)).toBe(true);
	});
});
