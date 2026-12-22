import { describe, expect, test } from "bun:test";
import { keepsFailing, withFailure } from "./failures";

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

describe("keepsFailing", () => {
	test("one failure is forgiven, two in a row are not", () => {
		const once = withFailure(null, "1.0.0", NOW);
		expect(keepsFailing(once, "1.0.0", NOW + 1)).toBe(false);
		expect(keepsFailing(withFailure(once, "1.0.0", NOW + 1), "1.0.0", NOW + 2)).toBe(true);
	});

	test("it is tried again after a day, and by another version", () => {
		const twice = withFailure(withFailure(null, "1.0.0", NOW), "1.0.0", NOW + HOUR);
		expect(keepsFailing(twice, "1.0.0", NOW + 23 * HOUR)).toBe(true);
		expect(keepsFailing(twice, "1.0.0", NOW + 24 * HOUR)).toBe(false);
		expect(keepsFailing(twice, "1.0.1", NOW + 2 * HOUR)).toBe(false);
	});

	test("nothing but the version and the times is kept", () => {
		expect(JSON.parse(withFailure(null, "1.0.0", NOW))).toEqual({ version: "1.0.0", at: [NOW] });
	});

	test("what cannot be read, or lies ahead of the clock, is no failure", () => {
		for (const stored of [null, "", "null", "{}", '{"version":"1.0.0","at":"x"}']) expect(keepsFailing(stored, "1.0.0", NOW)).toBe(false);
		expect(keepsFailing(JSON.stringify({ version: "1.0.0", at: [NOW + HOUR, NOW + HOUR] }), "1.0.0", NOW)).toBe(false);
	});
});
