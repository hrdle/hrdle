import { describe, expect, test } from "bun:test";
import { CONVERSATION_MIN_PX, composerTextHeight } from "./composer-height";

const at = (over: Partial<Parameters<typeof composerTextHeight>[0]>) =>
	composerTextHeight({ full: 1000, line: 26, padding: 4, view: 800, room: 700, ...over });

describe("the height of the composer's text", () => {
	test("is the text's own while there is room", () => {
		expect(at({ full: 30 })).toBe(30);
		expect(at({ full: 160 })).toBe(160);
	});

	test("stops at two fifths of the screen", () => {
		expect(at({})).toBe(320);
	});

	test("stops where three lines of the conversation are left", () => {
		expect(at({ room: 250 })).toBe(250 - CONVERSATION_MIN_PX);
		expect(at({ room: 250.7 })).toBe(250 - CONVERSATION_MIN_PX);
	});

	test("keeps two lines where both do not fit", () => {
		expect(at({ room: 100 })).toBe(56);
		expect(at({ room: -40 })).toBe(56);
		expect(at({ room: 100, full: 30 })).toBe(30);
	});
});
