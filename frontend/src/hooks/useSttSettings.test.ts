import { describe, expect, it } from "bun:test";
import { type SttEndpoint, sttOrder } from "./useSttSettings";

const endpoint = (over: Partial<SttEndpoint>): SttEndpoint => ({
	provider: "groq",
	providers: ["groq", "custom", "local"],
	url: "https://whisper.example",
	model: null,
	fallback: true,
	route: [],
	...over,
});

describe("sttOrder", () => {
	it("puts the chosen one first and the stand-ins in the server's order", () => {
		expect(sttOrder(endpoint({ provider: "custom" }), true)).toEqual({
			order: ["custom", "local", "groq"],
			tried: ["custom", "local", "groq"],
		});
	});

	it("tries only the first when stand-ins are off", () => {
		expect(sttOrder(endpoint({ fallback: false }), true).tried).toEqual(["groq"]);
	});

	it("never goes out from Haas", () => {
		expect(sttOrder(endpoint({ provider: "local" }), true).tried).toEqual(["local"]);
	});

	it("lists what is not set up last and tries none of it", () => {
		expect(sttOrder(endpoint({ providers: ["groq", "custom"], url: null }), true)).toEqual({
			order: ["groq", "local", "custom"],
			tried: ["groq"],
		});
	});

	it("does not count Groq without a key", () => {
		expect(sttOrder(endpoint({ provider: "custom" }), false).tried).toEqual(["custom", "local"]);
	});

	it("leads with Groq when a custom server is chosen with no URL, as the server sends", () => {
		expect(
			sttOrder(endpoint({ provider: "custom", providers: ["groq", "custom"], url: null }), true).order[0],
		).toBe("groq");
	});
});
