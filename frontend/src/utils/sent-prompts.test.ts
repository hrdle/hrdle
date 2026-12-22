import { describe, expect, test } from "bun:test";
import type { ConversationMessage } from "../../../shared/types";
import type { SentPrompt } from "../services/chat-drafts";
import { withoutRecorded } from "./sent-prompts";

let key = 0;
const prompt = (text: string, more: Partial<SentPrompt> = {}): SentPrompt => ({
	key: ++key, text, images: [], sending: false, at: 1, afterId: "m0", conversationId: "c", ...more,
});
const turn = (id: string, content: string, more: Partial<ConversationMessage> = {}) =>
	({ id, role: "user", content, ...more }) as ConversationMessage;
const start = [turn("m0", "earlier")];
const texts = (sent: SentPrompt[]) => sent.map((p) => p.text);
/** As the chat does: what is left is stored, and looked at again with what comes next. */
const step = (sent: SentPrompt[], messages: ConversationMessage[]) => withoutRecorded(withoutRecorded(sent, messages), messages);

describe("withoutRecorded", () => {
	test("the first one recorded while the second is on its way takes out the first alone", () => {
		const sent = [prompt("A"), prompt("B", { sending: true })];
		const one = [...start, turn("m1", "A")];
		const left = step(sent, one);
		expect(texts(left)).toEqual(["B"]);
		expect(left[0].recorded).toBeUndefined();
		expect(step(left.map((p) => ({ ...p, sending: false })), [...one, turn("m2", "B")])).toEqual([]);
	});

	test("of two alike, one goes for each turn", () => {
		const sent = [prompt("go"), prompt("go")];
		const one = [...start, turn("m1", "go")];
		const left = step(sent, one);
		expect(left.map((p) => p.key)).toEqual([sent[1].key]);
		expect(step(left, one)).toBe(left);
		expect(step(left, [...one, turn("m2", "go")])).toEqual([]);
	});

	test("recorded before the answer, it is kept as recorded until the answer", () => {
		const messages = [...start, turn("m1", "A")];
		const [held] = step([prompt("A", { sending: true })], messages);
		expect(held.recorded).toBe(true);
		expect(step([{ ...held, sending: false }], messages)).toEqual([]);
	});

	test("the second recorded and not the first leaves the first", () => {
		expect(texts(step([prompt("/quiet"), prompt("B")], [...start, turn("m1", "B")]))).toEqual(["/quiet"]);
	});

	test("nothing else in the transcript takes one out", () => {
		const sent = [prompt("A")];
		const others = [
			...start,
			turn("m1", "typed in the terminal"),
			{ ...turn("m2", "A"), role: "assistant" } as ConversationMessage,
			turn("m3", "A", { system: true }),
			turn("m4", "A", { commandOutput: "A" }),
		];
		expect(withoutRecorded(sent, others)).toBe(sent);
		expect(withoutRecorded(sent, [])).toBe(sent);
		// Nor what said the same before it was sent.
		expect(withoutRecorded([prompt("earlier")], start)).toHaveLength(1);
	});

	test("told in spite of how it is written down", () => {
		const cases: [Partial<SentPrompt> & { text: string }, ConversationMessage][] = [
			[{ text: "look  at\n\nthis " }, turn("m1", "look at\nthis")],
			[{ text: "look", images: [{ mediaType: "image/png" }] }, turn("m1", "[Image #3] look")],
			[{ text: "", images: [{ mediaType: "image/png" }] }, turn("m1", "", { images: [{ mediaType: "image/png" }] })],
			[{ text: "x".repeat(6000) }, turn("m1", `${"x".repeat(2000)}\n...(truncated)...`)],
			[{ text: "/review  this" }, turn("m1", "/plugin:review this")],
			[{ text: "!ls" }, turn("m1", "Input: ls")],
		];
		for (const [p, m] of cases) expect(step([prompt(p.text, p)], [...start, m])).toEqual([]);
	});

	test("several written as one turn all go, and a command goes to its own", () => {
		expect(step([prompt("A"), prompt("B\nand C")], [...start, turn("m1", "A\n\nB\nand C")])).toEqual([]);
		expect(texts(step([prompt("/one"), prompt("/two")], [...start, turn("m1", "/two")]))).toEqual(["/one"]);
	});
});
