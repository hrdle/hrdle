import { describe, expect, test } from "bun:test";
import { fitTabs } from "./fit-tabs";

describe("fitTabs", () => {
	const widths = [70, 66, 56, 110, 120];

	test("everything shown when it fits", () => {
		expect(fitTabs(widths, 0, 500, 44, 6)).toEqual({ shown: [0, 1, 2, 3, 4], folded: 0 });
	});

	test("the rest folds into +N", () => {
		// 70 + 66 + 56 + 44 + 6 = 242
		expect(fitTabs(widths, 0, 300, 44, 6)).toEqual({ shown: [0, 1, 2], folded: 2 });
	});

	test("a folded selection takes the last visible place", () => {
		// 70 + 66 + 120 + 44 + 6 = 306 does not fit 300; 70 + 120 + 44 + 6 = 240 does.
		expect(fitTabs(widths, 4, 300, 44, 6)).toEqual({ shown: [0, 4], folded: 3 });
	});

	test("too narrow for anything else leaves the selected tab", () => {
		expect(fitTabs(widths, 3, 100, 44, 6)).toEqual({ shown: [3], folded: 4 });
	});
});
