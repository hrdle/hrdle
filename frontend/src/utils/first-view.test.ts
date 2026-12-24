import { describe, expect, test } from "bun:test";
import { readFirstView } from "./first-view";

describe("readFirstView", () => {
	test("is the terminal unless the chat was chosen", () => {
		expect(readFirstView(() => null)).toBe("terminal");
		expect(readFirstView(() => "terminal")).toBe("terminal");
		expect(readFirstView(() => "chat")).toBe("chat");
	});

	test("is the terminal for a value it does not know", () => {
		expect(readFirstView(() => "")).toBe("terminal");
		expect(readFirstView(() => "Chat")).toBe("terminal");
	});

	test("is the terminal where nothing can be read", () => {
		const refused = () => {
			throw new Error("storage refused");
		};
		expect(readFirstView(refused)).toBe("terminal");
	});
});
