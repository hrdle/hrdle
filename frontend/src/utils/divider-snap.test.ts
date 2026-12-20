import { describe, expect, test } from "bun:test";
import { snapToFractions } from "./divider-snap";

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
