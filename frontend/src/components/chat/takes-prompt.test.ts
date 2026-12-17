import { describe, expect, test } from "bun:test";
import { takesPrompt } from "./takes-prompt";

function ask(question: unknown, panel: unknown = { panel: null }, hasPanels = true, status = 200) {
	const asked: string[] = [];
	const result = takesPrompt("s", "b", undefined, hasPanels, async (url) => {
		asked.push(url.split("/").at(-1) ?? "");
		return new Response(JSON.stringify(url.endsWith("question") ? question : panel), { status });
	});
	return { result, asked };
}

describe("takesPrompt", () => {
	test("an agent that waits on nothing takes one", async () => {
		expect(await ask({ status: "not-blocked" }).result).toBe(true);
		expect(await ask({ status: "unsupported", agent: "pi" }).result).toBe(true);
	});

	test("a question, an approval, or a wait nobody can read does not", async () => {
		for (const status of ["question", "none", "ambiguous", "something-new"]) {
			expect(await ask({ status }).result).toBe(false);
		}
	});

	test("neither does a picker left open at the terminal", async () => {
		expect(await ask({ status: "not-blocked" }, { panel: { lines: ["1. Opus"] } }).result).toBe(false);
		expect(await ask({ status: "not-blocked" }, {}).result).toBe(false);
	});

	test("an agent without panels is not asked for one", async () => {
		const { result, asked } = ask({ status: "not-blocked" }, null, false);
		expect(await result).toBe(true);
		expect(asked).toEqual(["question"]);
	});

	test("a server that cannot say is a no", async () => {
		expect(await ask({ status: "not-blocked" }, { panel: null }, true, 500).result).toBe(false);
		expect(
			await takesPrompt("s", "b", undefined, false, () => Promise.reject(new Error("offline"))),
		).toBe(false);
	});
});
