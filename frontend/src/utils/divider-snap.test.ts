import { describe, expect, test } from "bun:test";
import { alignToCells, snapToFractions } from "./divider-snap";

describe("snapToFractions", () => {
	test("pulls a position near a third, a half or two thirds onto it", () => {
		expect(snapToFractions(305, 600)).toBe(300);
		expect(snapToFractions(195, 600)).toBe(200);
		expect(snapToFractions(408, 600)).toBe(400);
	});

	test("leaves a position away from every mark where the finger is", () => {
		expect(snapToFractions(250, 600)).toBe(250);
		expect(snapToFractions(311, 600)).toBe(311);
	});

	test("does nothing on an empty split", () => {
		expect(snapToFractions(5, 0)).toBe(5);
	});
});

describe("alignToCells", () => {
	test("rounds to the nearest whole cell", () => {
		expect(alignToCells(83, 8)).toBe(80);
		expect(alignToCells(85, 8)).toBe(88);
	});

	test("counts cells after the inset", () => {
		// An 18px header strip, then 17px rows.
		expect(alignToCells(18 + 17 * 10 + 5, 17, 18)).toBe(18 + 17 * 10);
	});

	test("keeps at least one cell", () => {
		expect(alignToCells(2, 8)).toBe(8);
	});

	test("leaves the position alone without a cell size", () => {
		expect(alignToCells(83, 0)).toBe(83);
	});
});
