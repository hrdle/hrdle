import { describe, expect, test } from "bun:test";
import { batteryTrace, batteryView, freshnessOf } from "./glasses-battery";

const NOW = Date.UTC(2026, 11, 13, 7, 0, 0);
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

describe("batteryView", () => {
	test("a live level is shown as is, charging included", () => {
		expect(batteryView({ level: 63, charging: true, lastKnown: { level: 60, at: ago(5) } }, NOW)).toEqual({
			kind: "live",
			level: 63,
			charging: true,
		});
	});

	test("without a live level the last reading becomes the level, dated", () => {
		expect(batteryView({ lastKnown: { level: 81, at: ago(120), charging: true } }, NOW)).toEqual({
			kind: "lastKnown",
			level: 81,
			at: ago(120),
			freshness: "stale",
			absence: "appClosed",
		});
	});

	test("the absence says the glasses are unlinked when the app is connected", () => {
		const v = batteryView({ appConnected: true, lastKnown: { level: 40, at: ago(1) } }, NOW);
		expect(v).toMatchObject({ kind: "lastKnown", absence: "glassesUnlinked" });
	});

	test("unknown only when there has never been a reading", () => {
		expect(batteryView({}, NOW)).toEqual({ kind: "unknown", absence: "appClosed" });
		expect(batteryView({ appConnected: true }, NOW)).toEqual({ kind: "unknown", absence: "glassesUnlinked" });
	});
});

describe("freshnessOf", () => {
	test("fades past 30 minutes and again past 3 hours", () => {
		expect(freshnessOf(ago(0), NOW)).toBe("recent");
		expect(freshnessOf(ago(29), NOW)).toBe("recent");
		expect(freshnessOf(ago(30), NOW)).toBe("stale");
		expect(freshnessOf(ago(179), NOW)).toBe("stale");
		expect(freshnessOf(ago(180), NOW)).toBe("old");
		expect(freshnessOf(ago(60 * 24 * 3), NOW)).toBe("old");
	});

	test("an unreadable date counts as old, not fresh", () => {
		expect(freshnessOf("not a date", NOW)).toBe("old");
	});
});

describe("batteryTrace", () => {
	const win = { from: 0, to: 100 };

	test("a level holds until the next sample, drawn as steps", () => {
		const t = batteryTrace(
			[
				{ at: 10, level: 80 },
				{ at: 30, level: 70 },
			],
			win,
			false,
		);
		expect(t.runs).toEqual([
			[
				{ at: 10, level: 80 },
				{ at: 30, level: 80 },
				{ at: 30, level: 70 },
			],
		]);
	});

	test("a break splits the line, and the run before it holds until the break", () => {
		const t = batteryTrace(
			[
				{ at: 10, level: 80 },
				{ at: 40, level: null },
				{ at: 60, level: 50 },
			],
			win,
			false,
		);
		expect(t.runs).toEqual([
			[
				{ at: 10, level: 80 },
				{ at: 40, level: 80 },
			],
			[{ at: 60, level: 50 }],
		]);
	});

	test("a live run extends to now", () => {
		const t = batteryTrace([{ at: 60, level: 50 }], win, true);
		expect(t.runs).toEqual([
			[
				{ at: 60, level: 50 },
				{ at: 100, level: 50 },
			],
		]);
	});

	test("charging stretches end when charging stops, at a break, or at now", () => {
		const history = [
			{ at: 10, level: 20, charging: true as const },
			{ at: 20, level: 40 },
			{ at: 30, level: 40, charging: true as const },
			{ at: 50, level: null },
			{ at: 70, level: 60, charging: true as const },
		];
		expect(batteryTrace(history, win, true).charging).toEqual([
			{ from: 10, to: 20 },
			{ from: 30, to: 50 },
			{ from: 70, to: 100 },
		]);
		expect(batteryTrace(history, win, false).charging.at(-1)).toEqual({ from: 70, to: 70 });
	});

	test("what lies before the window is folded into its left edge", () => {
		const t = batteryTrace(
			[
				{ at: 5, level: 90 },
				{ at: 15, level: 85 },
				{ at: 30, level: 80 },
				{ at: 35, level: null },
			],
			{ from: 20, to: 100 },
			false,
		);
		expect(t.runs).toEqual([
			[
				{ at: 20, level: 85 },
				{ at: 30, level: 85 },
				{ at: 30, level: 80 },
				{ at: 35, level: 80 },
			],
		]);
	});

	test("a run that ended before the window is not drawn", () => {
		const t = batteryTrace(
			[
				{ at: 5, level: 90 },
				{ at: 10, level: null },
			],
			{ from: 20, to: 100 },
			false,
		);
		expect(t.runs).toEqual([]);
	});
});
