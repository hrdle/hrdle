import { describe, expect, test } from "bun:test";
import { isSwipe } from "./put-away";

describe("isSwipe", () => {
	test("up or down past an unsteady tap", () => {
		expect(isSwipe(0, 11)).toBe(true);
		expect(isSwipe(3, -40)).toBe(true);
		expect(isSwipe(2, 8)).toBe(false);
	});

	test("not a row scrolled sideways", () => {
		expect(isSwipe(40, 15)).toBe(false);
		expect(isSwipe(-60, 0)).toBe(false);
	});
});
