import { describe, expect, test } from "bun:test";
import type { UsageSnapshot } from "../../../../shared/types";
import { axisTicks, formatCycleTime, formatPace, readCycle } from "./usage-pace";

const MIN = 60_000;
// 09:35 local to 14:35 local, read at 12:20: the mock's own numbers.
const start = new Date(2026, 11, 18, 9, 35).getTime();
const reset = start + 300 * MIN;
const now = start + 165 * MIN;

function snap(ts: number, fiveHour: number, sevenDay = 0): UsageSnapshot {
	return {
		timestamp: new Date(ts).toISOString(),
		fiveHour: { utilization: fiveHour, resetsAt: new Date(reset).toISOString() },
		sevenDay: { utilization: sevenDay, resetsAt: new Date(reset).toISOString() },
	};
}

describe("readCycle", () => {
	test("the average pace projects 62% at 12:20 to 100% at 14:01", () => {
		const r = readCycle("fiveHour", [], 62, new Date(reset).toISOString(), now);
		expect(r?.averagePace).toBeCloseTo(1.127, 3);
		expect(r?.projection?.hits).toBe(true);
		expect(formatCycleTime("fiveHour", r?.projection?.at ?? 0, "en")).toBe("14:01");
	});

	test("under the even pace it projects the utilization at reset", () => {
		const r = readCycle("fiveHour", [], 38, new Date(reset).toISOString(), now);
		expect(r?.projection?.hits).toBe(false);
		expect(r?.projection?.endUtilization).toBeCloseTo(69.09, 2);
		expect(r?.projection?.at).toBe(reset);
	});

	test("0% projects 0% at reset", () => {
		const p = readCycle("fiveHour", [], 0, new Date(reset).toISOString(), now)?.projection;
		expect(p?.hits).toBe(false);
		expect(p?.endUtilization).toBe(0);
	});

	test("nothing to project at the limit, including a value that rounds up to it", () => {
		expect(readCycle("fiveHour", [], 100, new Date(reset).toISOString(), now)?.projection).toBeNull();
		expect(readCycle("fiveHour", [], 99.6, new Date(reset).toISOString(), now)?.projection).toBeNull();
	});

	test("too early in the cycle for its average to say anything", () => {
		// 1% a minute in would otherwise be 3x and an amber 100% within the hour.
		const r = readCycle("fiveHour", [], 1, new Date(reset).toISOString(), start + MIN);
		expect(r?.averagePace).toBeNull();
		expect(r?.projection).toBeNull();
		// From 5% of the cycle (15 minutes of 5h) it does.
		const later = readCycle("fiveHour", [], 1, new Date(reset).toISOString(), start + 15 * MIN);
		expect(later?.projection).not.toBeNull();
	});

	test("no cycle running: Anthropic's null reset is not a reset in 1970", () => {
		for (const resetsAt of [null, undefined, ""]) {
			expect(readCycle("fiveHour", [], 0, resetsAt, now)).toBeNull();
		}
	});

	test("the recent pace compares the window's rise with the even pace over it", () => {
		// 15 minutes of an even pace is 5%; 9% in that time is 1.8x.
		const r = readCycle(
			"fiveHour",
			[snap(now - 15 * MIN, 53), snap(now - 5 * MIN, 59)],
			62,
			new Date(reset).toISOString(),
			now,
		);
		expect(r?.recentPace).toBeCloseTo(1.8, 5);
	});

	test("no reading in the window: no recent pace", () => {
		const r = readCycle(
			"fiveHour",
			[snap(now - 40 * MIN, 50)],
			62,
			new Date(reset).toISOString(),
			now,
		);
		expect(r?.recentPace).toBeNull();
		expect(formatPace(r?.recentPace ?? null, 1)).toBe("—");
	});

	test("a reading only a minute old is too short to call a pace", () => {
		const r = readCycle("fiveHour", [snap(now - MIN, 61)], 62, new Date(reset).toISOString(), now);
		expect(r?.recentPace).toBeNull();
	});

	test("a cycle that began inside the window counts from 0% at its start", () => {
		const early = start + 10 * MIN;
		const r = readCycle("fiveHour", [], 5, new Date(reset).toISOString(), early);
		// 5% in 10 minutes against 3.33% even.
		expect(r?.recentPace).toBeCloseTo(1.5, 5);
	});

	test("a reading from the previous cycle is not this cycle's base", () => {
		const r = readCycle(
			"fiveHour",
			[snap(now - 14 * MIN, 95), snap(now - 10 * MIN, 1)],
			3,
			new Date(reset).toISOString(),
			now,
		);
		// The drop at -10m is the reset; the base is the 1% after it, 10 minutes back.
		expect(r?.recentPace).toBeCloseTo(2 / (100 * (10 / 300)), 5);
	});
});

describe("an expired reading", () => {
	test("a reading past its reset is marked, not projected as at the limit", () => {
		const r = readCycle("fiveHour", [], 100, new Date(reset).toISOString(), reset + 60 * MIN);
		expect(r?.expired).toBe(true);
	});
	test("a live reading is not", () => {
		expect(readCycle("fiveHour", [], 62, new Date(reset).toISOString(), now)?.expired).toBe(false);
	});
});

describe("axisTicks", () => {
	const r = { cycleStart: start, resetAt: reset, nowRatio: 0.55 };

	test("5h labels the start, now and the reset by the clock", () => {
		expect(axisTicks("fiveHour", r, "en", 0.12).map((t) => t.label)).toEqual([
			"09:35",
			"12:20",
			"14:35",
		]);
	});

	test("5h drops the edge label now would sit on", () => {
		const ticks = axisTicks("fiveHour", { ...r, nowRatio: 0.95 }, "en", 0.12);
		expect(ticks.map((t) => t.label)).toEqual(["09:35", "14:20"]);
		expect(ticks[1].anchor).toBe("end");
	});

	test("5h drops the reset once now, centred, would run into it", () => {
		// 262 of 300 minutes: 38 minutes before the reset.
		const near = axisTicks("fiveHour", { ...r, nowRatio: 0.873 }, "en", 0.12);
		expect(near.map((t) => t.label)).toEqual(["09:35", "13:56"]);
		expect(near[1].anchor).toBe("middle");
		const clear = axisTicks("fiveHour", { ...r, nowRatio: 0.81 }, "en", 0.12);
		expect(clear.map((t) => t.label)).toEqual(["09:35", "13:38", "14:35"]);
	});

	test("7d labels each local midnight with the day it begins", () => {
		// Fri 18:00 to the next Fri 18:00.
		const weekStart = new Date(2026, 11, 18, 18, 0).getTime();
		const week = { cycleStart: weekStart, resetAt: weekStart + 7 * 24 * 60 * MIN, nowRatio: 0.1 };
		const ticks = axisTicks("sevenDay", week, "en", 0.12);
		expect(ticks.map((t) => t.label)).toEqual(["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"]);
		// Sat 00:00 is 6 hours in.
		expect(ticks[0].ratio).toBeCloseTo(6 / 168, 6);
		// So a hit at Tue 02:00 falls just right of the Tue tick, not a third into Mon.
		const tue = ticks[3].ratio;
		const hit = (new Date(2026, 11, 22, 2, 0).getTime() - weekStart) / (7 * 24 * 60 * MIN);
		expect(hit).toBeGreaterThan(tue);
		expect(hit - tue).toBeLessThan(1 / 7);
		expect(axisTicks("sevenDay", week, "ja", 0.12)[0].label).toBe("土");
	});

	test("7d starting at midnight labels its first day", () => {
		const midnight = new Date(2026, 11, 18, 0, 0).getTime();
		const week = { cycleStart: midnight, resetAt: midnight + 7 * 24 * 60 * MIN, nowRatio: 0.1 };
		const ticks = axisTicks("sevenDay", week, "en", 0.12);
		expect(ticks.map((t) => t.label)).toEqual(["Fri", "Sat", "Sun", "Mon", "Tue", "Wed", "Thu"]);
		expect(ticks[0].anchor).toBe("start");
	});
});

describe("formatCycleTime", () => {
	test("7d carries the weekday", () => {
		const fri = new Date(2026, 11, 18, 18, 0).getTime();
		expect(formatCycleTime("sevenDay", fri, "en")).toBe("Fri 18:00");
		expect(formatCycleTime("sevenDay", fri, "ja")).toBe("金 18:00");
	});
});

describe("formatClock", () => {
	test("just past midnight is 00:05, not 24:05", () => {
		const t = new Date(2026, 11, 18, 0, 5).getTime();
		expect(formatCycleTime("fiveHour", t, "en")).toBe("00:05");
	});
});
