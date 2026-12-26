import { describe, expect, it } from "bun:test";
import { backFlick } from "./back-gesture";

describe("a press the back gesture takes", () => {
	it("is a flick inwards from the side it began at, movement seen or not", () => {
		expect(backFlick(30, 390, 12, 3)).toBe(3);
		expect(backFlick(30, 390, 0, 0)).toBe(3);
		expect(backFlick(360, 390, -12, 3)).toBe(1);
		expect(backFlick(360, 390, 0, 0)).toBe(1);
	});

	it("is none away from the sides, outwards, or up and down", () => {
		expect(backFlick(195, 390, 12, 0)).toBeNull();
		expect(backFlick(30, 390, -12, 0)).toBeNull();
		expect(backFlick(30, 390, 5, 20)).toBeNull();
	});
});
