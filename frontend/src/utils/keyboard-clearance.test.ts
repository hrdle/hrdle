import { describe, expect, test } from "bun:test";
import { chatClearance } from "./keyboard-clearance";

const area = { left: 0, top: 20, right: 1000, bottom: 800 };

describe("chatClearance", () => {
	test("it keeps the largest part beside the keyboard", () => {
		// Wide and short: the part above is larger.
		expect(chatClearance(area, { left: 600, top: 500, right: 1000, bottom: 800 })).toEqual({
			top: 0,
			right: 0,
			bottom: 300,
			left: 0,
		});
		// Tall: the part to its left is larger.
		expect(chatClearance(area, { left: 600, top: 200, right: 1000, bottom: 800 })).toEqual({
			top: 0,
			right: 400,
			bottom: 0,
			left: 0,
		});
	});

	test("a keyboard in the middle of a short screen leaves the chat a side, not a sliver above it", () => {
		const phone = { left: 0, top: 52, right: 863, bottom: 360 };
		const kb = { left: 231, top: 130, right: 633, bottom: 360 };
		expect(chatClearance(phone, kb)).toEqual({ top: 0, right: 632, bottom: 0, left: 0 });
	});

	test("below a keyboard at the top, the strip above the area comes down with the chat", () => {
		const kb = { left: 0, top: 0, right: 1000, bottom: 300 };
		expect(chatClearance(area, kb, 20)).toEqual({ top: 300, right: 0, bottom: 0, left: 0 });
	});

	test("a keyboard that does not reach the area leaves it whole", () => {
		expect(chatClearance(area, { left: 1000, top: 500, right: 1400, bottom: 800 })).toBeNull();
		expect(chatClearance({ ...area, bottom: 400 }, { left: 0, top: 500, right: 400, bottom: 800 })).toBeNull();
	});
});

describe("chatClearance on a short pane", () => {
	test("a part too low for the field is passed over for one beside the keyboard", () => {
		// The middle of three panes, keyboard at the bottom center: 76px above it.
		const pane = { left: 0, top: 442, right: 1280, bottom: 612 };
		const kb = { left: 439, top: 518, right: 841, bottom: 800 };
		expect(chatClearance(pane, kb)).toEqual({ top: 0, right: 841, bottom: 0, left: 0 });
	});
});
