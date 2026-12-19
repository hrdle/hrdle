import { describe, expect, test } from "bun:test";
import { followKey, pickCandidate, startWord, wordQuery } from "./pane-word";

describe("pane word", () => {
	test("a chip types its sigil, except a shell's @", () => {
		expect(startWord("slash").send).toBe("/");
		expect(startWord("at").send).toBe("@");
		expect(startWord("at", true).send).toBe("");
	});

	test("keys typed after it are followed, and others end it", () => {
		let w = startWord("slash").word;
		w = followKey(w, "s") ?? w;
		w = followKey(w, "t") ?? w;
		expect(w.typed).toBe("/st");
		expect(followKey(w, "\x7f")?.typed).toBe("/s");
		expect(followKey(w, "\r")).toBeNull();
		expect(followKey(w, " ")).toBeNull();
		expect(followKey(w, "\x1b[A")).toBeNull();
		expect(followKey(w, "\x03")).toBeNull();
	});

	test("deleting the sigil ends the word", () => {
		expect(followKey(startWord("slash").word, "\x7f")).toBeNull();
		const shell = startWord("at", true).word;
		expect(followKey(shell, "\x7f")).toBeNull();
		expect(followKey({ ...shell, typed: "s" }, "\x7f")?.typed).toBe("");
	});

	test("the query leaves out an agent's @", () => {
		expect(wordQuery({ kind: "at", typed: "@src/r", plain: false })).toBe("src/r");
		expect(wordQuery({ kind: "at", typed: "src/r", plain: true })).toBe("src/r");
		expect(wordQuery({ kind: "slash", typed: "/st", plain: false })).toBe("/st");
	});

	test("a command is completed by typing the rest of it", () => {
		const w = { kind: "slash" as const, typed: "/sta", plain: false };
		expect(pickCandidate(w, { label: "/status", text: "/status" })).toEqual({
			send: "tus ",
			word: null,
		});
	});

	test("a folder keeps the word going", () => {
		const w = { kind: "at" as const, typed: "@sr", plain: false };
		expect(pickCandidate(w, { label: "src/", text: "src/", open: true })).toEqual({
			send: "c/",
			word: { kind: "at", typed: "@src/", plain: false },
		});
	});

	test("a quoted name deletes back to where it parts from what was typed", () => {
		const w = { kind: "at" as const, typed: "@my", plain: false };
		expect(pickCandidate(w, { label: "my file.txt", text: '"my file.txt"' }).send).toBe(
			'\x7f\x7f"my file.txt" ',
		);
	});

	test("a shell's path goes in without an @", () => {
		const w = { kind: "at" as const, typed: "READ", plain: true };
		expect(pickCandidate(w, { label: "README.md", text: "README.md" }).send).toBe("ME.md ");
	});
});
