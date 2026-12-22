import { describe, expect, test } from "bun:test";
import { clearOf } from "./clear-of";

const tip = { left: 56, top: 274, width: 280, height: 249 };

describe("clearOf", () => {
	test("stays where it is when nothing is in the way", () => {
		expect(clearOf(tip, { left: 0, top: 600, right: 393, bottom: 727 }, { width: 393, height: 727 }, 16)).toEqual({ left: 56, top: 274 });
	});

	test("moves above a keyboard along the bottom", () => {
		expect(clearOf(tip, { left: 0, top: 410, right: 393, bottom: 727 }, { width: 393, height: 727 }, 16)).toEqual({ left: 56, top: 145 });
	});

	test("moves beside one that takes the height", () => {
		const { left, top } = clearOf({ ...tip, left: 286, top: 72 }, { left: 457, top: 100, right: 843, bottom: 393 }, { width: 851, height: 393 }, 16);
		expect({ left, top }).toEqual({ left: 161, top: 72 });
	});

	test("stays put when nowhere fits", () => {
		expect(clearOf(tip, { left: 0, top: 100, right: 393, bottom: 727 }, { width: 393, height: 727 }, 16)).toEqual({ left: 56, top: 274 });
	});
});
