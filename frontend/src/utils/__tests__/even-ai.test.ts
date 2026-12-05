import { describe, expect, test } from "bun:test";
import { evenAiUtterance } from "../even-ai";

describe("evenAiUtterance", () => {
	test("the words after the marker", () => {
		expect(evenAiUtterance("[Even AI] 今日の予定は？")).toBe("今日の予定は？");
	});

	test("null without the marker at the very start", () => {
		expect(evenAiUtterance("今日の予定は？")).toBeNull();
		expect(evenAiUtterance("quoting [Even AI] here")).toBeNull();
		expect(evenAiUtterance(undefined)).toBeNull();
	});
});
