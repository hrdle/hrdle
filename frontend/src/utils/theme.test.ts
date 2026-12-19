import { describe, expect, test } from "bun:test";
import { effectiveNoise, parseNoise, parseTheme, THEME_INFO, THEMES } from "./theme";

describe("parseTheme", () => {
	test("a stored theme is read back as itself", () => {
		for (const theme of THEMES) expect(parseTheme(theme)).toBe(theme);
	});

	test("the two-way switch's values map to Night and Day", () => {
		expect(parseTheme("dark")).toBe("night");
		expect(parseTheme("light")).toBe("day");
	});

	test("nothing or nonsense is Night", () => {
		expect(parseTheme(null)).toBe("night");
		expect(parseTheme("sepia")).toBe("night");
	});
});

describe("effectiveNoise", () => {
	test("Night and Day draw no noise, whatever was chosen", () => {
		expect(effectiveNoise("night", "film")).toBeNull();
		expect(effectiveNoise("day", "interference")).toBeNull();
	});

	test("Mono and Phosphor take their own until one is chosen", () => {
		expect(effectiveNoise("mono", null)).toBe("film");
		expect(effectiveNoise("phosphor", null)).toBe("interference");
		expect(effectiveNoise("mono", "interference")).toBe("interference");
		expect(effectiveNoise("phosphor", "film")).toBe("film");
	});

	test("an unknown stored noise counts as none chosen", () => {
		expect(parseNoise("static")).toBeNull();
		expect(effectiveNoise("mono", parseNoise("static"))).toBe("film");
	});
});

describe("THEME_INFO", () => {
	test("only Day is a light scheme", () => {
		expect(THEMES.filter((t) => THEME_INFO[t].scheme === "light")).toEqual(["day"]);
	});
});
