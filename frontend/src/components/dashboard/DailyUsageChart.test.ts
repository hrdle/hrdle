import { describe, expect, test } from "bun:test";
import { lastSevenDays } from "./DailyUsageChart";

describe("lastSevenDays", () => {
	test("a day with no record is a zero, so seven bars are one week", () => {
		const day = (date: string, messageCount: number) => ({
			date,
			messageCount,
			sessionCount: 1,
			tokensIn: 0,
			tokensOut: 0,
		});
		const week = lastSevenDays(
			[day("2026-12-10", 9), day("2026-12-14", 3), day("2026-12-18", 5)],
			new Date(2026, 11, 18),
		);
		expect(week.map((d) => d.date)).toEqual([
			"2026-12-12",
			"2026-12-13",
			"2026-12-14",
			"2026-12-15",
			"2026-12-16",
			"2026-12-17",
			"2026-12-18",
		]);
		expect(week.map((d) => d.messageCount)).toEqual([0, 0, 3, 0, 0, 0, 5]);
	});

	test("across a month's end", () => {
		const week = lastSevenDays([], new Date(2026, 11, 3));
		expect(week[0].date).toBe("2026-11-27");
	});
});
