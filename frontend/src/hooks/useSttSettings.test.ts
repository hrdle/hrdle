import { describe, expect, it } from "bun:test";
import { type SttEndpoint, moveInOrder, sttTried } from "./useSttSettings";

const endpoint = (over: Partial<SttEndpoint>): SttEndpoint => ({
	provider: "groq",
	order: ["groq", "local", "custom"],
	providers: ["groq", "custom", "local"],
	url: "https://whisper.example",
	model: null,
	fallback: true,
	route: [],
	...over,
});

describe("sttTried", () => {
	it("reaches every transcriber set up, in the order arranged", () => {
		expect(sttTried(endpoint({ order: ["local", "custom", "groq"] }), true)).toEqual(["local", "custom", "groq"]);
	});

	it("goes out from Haas when it is first and the fallback is on", () => {
		expect(sttTried(endpoint({ order: ["local", "groq", "custom"] }), true)).toEqual(["local", "groq", "custom"]);
	});

	it("reaches only the first set up when the fallback is off", () => {
		expect(sttTried(endpoint({ order: ["custom", "groq", "local"], url: null, fallback: false }), true)).toEqual([
			"groq",
		]);
	});

	it("passes over Haas that is not installed even with the fallback off, as the server does", () => {
		expect(
			sttTried(endpoint({ order: ["local", "groq", "custom"], providers: ["groq", "custom"], fallback: false }), true),
		).toEqual(["groq"]);
	});

	it("keeps Haas whose files have gone as the one with the fallback off, as the server says", () => {
		expect(
			sttTried(
				endpoint({ order: ["local", "groq", "custom"], providers: ["groq", "custom"], fallback: false, localGone: true }),
				true,
			),
		).toEqual(["local"]);
	});

	it("passes over what is not set up, wherever it stands", () => {
		expect(sttTried(endpoint({ providers: ["groq", "custom"], url: null }), true)).toEqual(["groq"]);
		expect(sttTried(endpoint({ order: ["groq", "custom", "local"] }), false)).toEqual(["custom", "local"]);
	});

	it("reaches nothing when nothing is set up", () => {
		expect(sttTried(endpoint({ providers: ["groq", "custom"], url: null }), false)).toEqual([]);
	});
});

describe("moveInOrder", () => {
	it("swaps with the neighbour on that side", () => {
		expect(moveInOrder(["groq", "local", "custom"], "local", -1)).toEqual(["local", "groq", "custom"]);
		expect(moveInOrder(["groq", "local", "custom"], "local", 1)).toEqual(["groq", "custom", "local"]);
	});

	it("goes nowhere past either end", () => {
		expect(moveInOrder(["groq", "local", "custom"], "groq", -1)).toEqual(["groq", "local", "custom"]);
		expect(moveInOrder(["groq", "local", "custom"], "custom", 1)).toEqual(["groq", "local", "custom"]);
	});
});
