import { describe, expect, test } from "bun:test";
import type { ConversationMessage } from "../../../shared/types";
import type { SentPrompt } from "../services/chat-drafts";
import { endOf, type HeldConversation, withoutRecorded } from "./sent-prompts";
import { NO_PARTS, receiveAbove, receivePart, type ThreadParts } from "./thread-parts";

/** One reading of a conversation, which goes on being added to. */
const reading = {};
const read = (messages: ConversationMessage[]): HeldConversation => ({ messages, window: reading });

let key = 0;
const prompt = (text: string, more: Partial<SentPrompt> = {}): SentPrompt => ({
	key: ++key, text, images: [], sending: false, at: 1, after: endOf(read(start)), conversationId: "c", ...more,
});
const turn = (id: string, content: string, more: Partial<ConversationMessage> = {}) =>
	({ id, role: "user", content, ...more }) as ConversationMessage;
const start = [turn("m0", "earlier")];
const texts = (sent: SentPrompt[]) => sent.map((p) => p.text);
/** As the chat does: what is left is stored, and looked at again with what comes next. */
const step = (sent: SentPrompt[], messages: ConversationMessage[]) => withoutRecorded(withoutRecorded(sent, read(messages)), read(messages));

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
		expect(held.recorded).toBe("certain");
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
		expect(withoutRecorded(sent, read(others))).toBe(sent);
		expect(withoutRecorded(sent, { messages: [] })).toBe(sent);
		// Nor what said the same before it was sent.
		expect(withoutRecorded([prompt("earlier")], read(start))).toHaveLength(1);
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

/** Each agent's own records, read by the server's own parser. */
const BACKEND = "../../../backend/src/services";
const { parseTranscript } = await import(`${BACKEND}/transcript-pages`);
const { codexFormat } = await import(`${BACKEND}/codex-conversation`);
const { parseGrokChatHistory } = await import(`${BACKEND}/grok-history`);
const { parseOpenCodeMessages } = await import(`${BACKEND}/opencode-history`);
const { parseHermesMessages } = await import(`${BACKEND}/hermes-history`);

type Said = [role: "user" | "assistant", text: string];
const at = (i: number) => 1_770_000_000 + i * 10;
const AGENTS: Record<string, (said: Said[]) => ConversationMessage[]> = {
	Codex: (said) =>
		parseTranscript(
			codexFormat,
			said
				.map(([role, message], i) =>
					JSON.stringify({ timestamp: new Date(at(i) * 1000).toISOString(), type: "event_msg", payload: { type: role === "user" ? "user_message" : "agent_message", message } }),
				)
				.join("\n"),
		),
	Grok: (said) =>
		parseGrokChatHistory(
			said
				.map(([type, text], i) => JSON.stringify(type === "user" ? { type, content: [{ type: "text", text }], prompt_index: i } : { type, content: text }))
				.join("\n"),
		),
	OpenCode: (said) =>
		parseOpenCodeMessages(said.map(([role, text], i) => ({ id: `msg_${i}`, role, parts: [JSON.stringify({ type: "text", text })] }))),
	Hermes: (said) => parseHermesMessages(said.map(([role, content], i) => ({ id: i + 1, role, content, timestamp: at(i), message_uid: `u${i}` }))),
};

const before: Said[] = [["user", "continue"], ["assistant", "done"], ["user", "something else"], ["assistant", "done too"]];
const after: Said[] = [...before, ["user", "continue"]];
const heldBy = (parts: ThreadParts): HeldConversation => ({
	messages: [...parts.above, ...parts.end], window: parts.window, above: parts.above.length,
});

for (const [agent, parse] of Object.entries(AGENTS))
	describe(`the same words said before, in ${agent}'s records`, () => {
		const page = (said: Said[], older?: number) => ({ cursor: `${said.length}`, reset: true as const, messages: parse(said), ...(older ? { older } : {}) });
		const opened = receivePart(NO_PARTS, page(before));
		const pressed = () => prompt("continue", { sending: true, after: endOf(heldBy(opened)) });
		const more = (parts: ThreadParts, said: Said[]) =>
			receivePart(parts, { cursor: `${said.length}`, from: parts.end.length, messages: parse(said).slice(parts.end.length) });

		test("refused or not answered for, it is not taken for recorded", () => {
			const sent = [pressed()];
			expect(withoutRecorded(sent, heldBy(opened))).toBe(sent);
			// Nor when more is said meanwhile, or the conversation is read again.
			expect(withoutRecorded(sent, heldBy(more(opened, [...before, ["user", "from the terminal"]])))[0].recorded).toBeUndefined();
			expect(withoutRecorded(sent, heldBy(receivePart(opened, page(before))))[0].recorded).toBeUndefined();
		});

		test("recorded, it goes, and surely", () => {
			const grown = heldBy(more(opened, after));
			expect(withoutRecorded([pressed()], grown)[0].recorded).toBe("certain");
			expect(withoutRecorded([{ ...pressed(), sending: false }], grown)).toEqual([]);
		});

		test("sent before the conversation was read, what is in it already is not taken for it", () => {
			const sent = [prompt("continue", { sending: true, after: endOf(heldBy(NO_PARTS)) })];
			expect(withoutRecorded(sent, heldBy(NO_PARTS))).toBe(sent);
			const placed = withoutRecorded(sent, heldBy(opened));
			expect(placed[0].recorded).toBeUndefined();
			expect(withoutRecorded(placed, heldBy(opened))).toBe(placed);
			expect(withoutRecorded(placed, heldBy(more(opened, after)))[0].recorded).toBe("certain");
		});

		test("the same words read in from above are not taken for it", () => {
			const end = receivePart(NO_PARTS, { cursor: "1", reset: true, messages: parse(before).slice(2), older: 2 });
			const sent = [prompt("continue", { sending: true, after: endOf(heldBy(end)) })];
			const whole = receiveAbove(end, 2, { cursor: "1", messages: parse(before).slice(0, 2) } as never);
			expect(whole.above).toHaveLength(2);
			expect(withoutRecorded(sent, heldBy(whole))).toBe(sent);
			const grown = receivePart(whole, { cursor: "2", from: 2, messages: parse(after).slice(4) });
			expect(withoutRecorded(sent, heldBy(grown))[0].recorded).toBe("certain");
		});
	});

test("the first prompt of a conversation not reported yet is told, though not for certain", () => {
	const sent = [prompt("hello", { sending: true, after: { begins: true }, conversationId: null })];
	expect(withoutRecorded(sent, read([turn("m1", "hello")]))[0].recorded).toBe("likely");
});

test("one going back to the box is left alone", () => {
	const sent = [prompt("A", { returning: true })];
	expect(withoutRecorded(sent, read([...start, turn("m1", "A")]))).toBe(sent);
});
