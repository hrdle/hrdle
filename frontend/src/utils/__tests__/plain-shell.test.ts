import { describe, expect, test } from "bun:test";
import { AGENT_PROVIDER_IDS, PLAIN_SHELL } from "../../../../shared/types";
import { refusesPlainShell } from "../plain-shell";

const refused = (details: unknown) =>
	Object.assign(new Error("Invalid request"), { data: { error: "Invalid request", details } });

describe("refusesPlainShell", () => {
	test("a server that does not know the value refuses the agent field", () => {
		expect(refusesPlainShell(refused([{ code: "invalid_value", path: ["agent"] }]))).toBe(true);
	});

	test("any other refusal keeps its own message", () => {
		expect(refusesPlainShell(refused([{ path: ["name"] }]))).toBe(false);
		expect(refusesPlainShell(refused(undefined))).toBe(false);
		expect(refusesPlainShell(new Error("Failed to fetch"))).toBe(false);
		expect(refusesPlainShell(null)).toBe(false);
	});
});

test("no agent is called what a plain shell is", () => {
	expect(AGENT_PROVIDER_IDS as readonly string[]).not.toContain(PLAIN_SHELL);
});
