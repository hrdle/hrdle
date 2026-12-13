import { describe, expect, test } from "bun:test";
import { formatAge } from "./UsageLimits";

describe("formatAge", () => {
	const now = Date.parse("2026-12-13T12:00:00Z");
	const ago = (ms: number) => new Date(now - ms).toISOString();

	test("under a minute has no age to show", () => {
		expect(formatAge(ago(30_000), now)).toBeNull();
	});

	test("minutes, then hours and minutes", () => {
		expect(formatAge(ago(12 * 60_000), now)).toBe("12m");
		expect(formatAge(ago(95 * 60_000), now)).toBe("1h35m");
	});

	test("an unreadable time has no age", () => {
		expect(formatAge("not a date", now)).toBeNull();
	});
});
