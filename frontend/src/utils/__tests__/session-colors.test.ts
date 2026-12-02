import { describe, expect, test } from "bun:test";
import { chatSurface, mixHex, sessionAccent, terminalSurface } from "../session-colors";

describe("mixHex", () => {
	test("is the base at 0 and the color at 1", () => {
		expect(mixHex("#ef4444", "#1a1a1a", 0)).toBe("#1a1a1a");
		expect(mixHex("#ef4444", "#1a1a1a", 1)).toBe("#ef4444");
	});

	test("mixes each channel by the share", () => {
		expect(mixHex("#ffffff", "#000000", 0.5)).toBe("#808080");
	});
});

describe("session surfaces", () => {
	test("a session without a color keeps the base", () => {
		expect(terminalSurface(undefined, "#faf9f5", "light")).toBe("#faf9f5");
		expect(chatSurface(null, "#262624", "dark")).toBe("#262624");
	});

	test("the chat is tinted less than the terminal", () => {
		const base = "#faf9f5";
		const distance = (hex: string) =>
			[1, 3, 5].reduce(
				(sum, i) =>
					sum +
					Math.abs(
						Number.parseInt(hex.slice(i, i + 2), 16) -
							Number.parseInt(base.slice(i, i + 2), 16),
					),
				0,
			);
		const terminal = terminalSurface("blue", base, "light");
		const chat = chatSurface("blue", base, "light");
		expect(distance(chat)).toBeGreaterThan(0);
		expect(distance(chat)).toBeLessThan(distance(terminal));
	});

	test("a dark surface takes more of the color than a light one", () => {
		// Same base for both, so only the share differs.
		expect(terminalSurface("blue", "#000000", "dark")).toBe(mixHex("#3b82f6", "#000000", 0.16));
		expect(terminalSurface("blue", "#000000", "light")).toBe(mixHex("#3b82f6", "#000000", 0.09));
	});

	test("a color name outside the nine is no color", () => {
		expect(sessionAccent("ocean")).toBeUndefined();
		expect(sessionAccent("default")).toBeUndefined();
		expect(sessionAccent("toString")).toBeUndefined();
		expect(terminalSurface("ocean", "#faf9f5", "light")).toBe("#faf9f5");
		expect(chatSurface("default", "#262624", "dark")).toBe("#262624");
	});
});
