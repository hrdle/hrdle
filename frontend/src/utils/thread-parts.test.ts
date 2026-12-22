import { describe, expect, test } from "bun:test";
import type { ConversationMessage } from "../../../shared/types";
import { NO_PARTS, receiveAbove, receivePart } from "./thread-parts";

const m = (id: string): ConversationMessage => ({ id, role: "user", content: id });
const ids = (parts: { above: ConversationMessage[]; end: ConversationMessage[] }) =>
	[...parts.above, ...parts.end].map((x) => x.id).join("");
const opened = receivePart(NO_PARTS, { cursor: "1", reset: true, messages: [m("d"), m("e")], older: 40 });

describe("a polled conversation", () => {
	test("changes replace the end from where they say, and leave the pages above", () => {
		const read = receiveAbove(opened, 40, { cursor: "1", messages: [m("b"), m("c")], older: 20 });
		const next = receivePart(read, { cursor: "2", from: 1, messages: [m("E"), m("f")] });
		expect(ids(next)).toBe("bcdEf");
		expect(next).toMatchObject({ cursor: "2", older: 20 });
		expect(next.end[0]).toBe(opened.end[0] as ConversationMessage);
	});

	test("nothing new is the same object, so nothing is drawn again", () => {
		expect(receivePart(opened, { cursor: "1", unchanged: true })).toBe(opened);
	});

	test("the first page above leaves nothing more to read", () => {
		const read = receiveAbove(opened, 40, { cursor: "1", messages: [m("a")] });
		expect(ids(read)).toBe("ade");
		expect(read.older).toBeUndefined();
	});

	test("a page no longer above what is held is dropped", () => {
		expect(receiveAbove(opened, 99, { cursor: "1", messages: [m("x")] })).toBe(opened);
		expect(receiveAbove(opened, 40, { cursor: "1", stale: true })).toBe(opened);
	});

	test("a conversation started over drops the pages above", () => {
		const read = receiveAbove(opened, 40, { cursor: "1", messages: [m("a")] });
		expect(ids(receivePart(read, { cursor: "9", reset: true, messages: [m("z")] }))).toBe("z");
	});

	test("a server that knows no parts sends it whole each time", () => {
		const whole = receivePart(NO_PARTS, { messages: [m("a")] });
		expect(whole.cursor).toBeUndefined();
		expect(ids(receivePart(whole, { messages: [m("a"), m("b")] }))).toBe("ab");
	});
});
