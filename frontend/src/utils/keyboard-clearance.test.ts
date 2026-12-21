import { describe, expect, test } from "bun:test";
import { chatClearance } from "./keyboard-clearance";

const area = { left: 0, top: 20, right: 1000, bottom: 800 };

describe("chatClearance", () => {
	test("a keyboard at the bottom right leaves the part above it, or the part beside it", () => {
		const kb = { left: 600, top: 500, right: 1000, bottom: 800 };
		expect(chatClearance(area, kb, "top")).toEqual({ top: 0, right: 0, bottom: 300, left: 0 });
		expect(chatClearance(area, kb, "left")).toEqual({ top: 0, right: 400, bottom: 0, left: 0 });
	});

	test("below a keyboard at the top, the strip above the area comes down with the chat", () => {
		const kb = { left: 0, top: 0, right: 400, bottom: 300 };
		expect(chatClearance(area, kb, "bottom", 20)).toEqual({ top: 300, right: 0, bottom: 0, left: 0 });
	});

	test("a keyboard that does not reach the area leaves it whole", () => {
		expect(chatClearance(area, { left: 1000, top: 500, right: 1400, bottom: 800 }, "left")).toBeNull();
		expect(chatClearance({ ...area, bottom: 400 }, { left: 0, top: 500, right: 400, bottom: 800 }, "top")).toBeNull();
	});

	test("a keyboard over the strip alone still moves the chat below it", () => {
		const kb = { left: 0, top: 0, right: 400, bottom: 10 };
		expect(chatClearance(area, kb, "bottom", 20)).toEqual({ top: 10, right: 0, bottom: 0, left: 0 });
	});

	test("before the server has said, it keeps the largest part", () => {
		expect(chatClearance(area, { left: 600, top: 200, right: 1000, bottom: 800 }, undefined)).toEqual({
			top: 0,
			right: 400,
			bottom: 0,
			left: 0,
		});
		expect(chatClearance(area, { left: 0, top: 600, right: 1000, bottom: 800 }, undefined)).toEqual({
			top: 0,
			right: 0,
			bottom: 200,
			left: 0,
		});
	});
});
