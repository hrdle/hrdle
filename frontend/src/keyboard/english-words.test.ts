import { describe, expect, test } from "bun:test";
import { englishWordAt, matchEnglishWords } from "../../../shared/english-words";
import { type ComposerState, type Effect, backspace, initialState, pickWord, setMode, space, typeChar } from "./composer";

const at = (beforeCaret: string) => ({ beforeCaret });

function type(state: ComposerState, text: string): ComposerState {
	return [...text].reduce((s, c) => typeChar(s, c, at("x")).state, state);
}

describe("the word being typed", () => {
	test("starts after Japanese as after a space", () => {
		expect(englishWordAt("これをgi")).toBe("gi");
		expect(englishWordAt("push to Git-h")).toBe("Git-h");
		expect(englishWordAt("push ")).toBe("");
	});

	test("does not start inside an option or a number", () => {
		expect(englishWordAt("ls --al")).toBe("");
		expect(englishWordAt("12px")).toBe("");
	});
});

describe("matching", () => {
	const words = ["push", "PR", "GitHub", "git", "project"];

	test("ignores case and keeps the list's order", () => {
		expect(matchEnglishWords(words, "p", 9)).toEqual(["push", "PR", "project"]);
		expect(matchEnglishWords(words, "GI", 9)).toEqual(["GitHub", "git"]);
		expect(matchEnglishWords(words, "p", 2)).toEqual(["push", "PR"]);
	});

	test("offers another spelling of the whole word, not the word as typed", () => {
		expect(matchEnglishWords(words, "pr", 9)).toEqual(["PR", "project"]);
		expect(matchEnglishWords(words, "git", 9)).toEqual(["GitHub"]);
		expect(matchEnglishWords(words, "", 9)).toEqual([]);
	});
});

describe("picking", () => {
	const replaced: Effect[] = [{ type: "delete" }, { type: "delete" }, { type: "insert", text: "GitHub" }];
	const fromKana = () => setMode(initialState("kana"), "alpha").state;

	test("replaces what was typed, adds no space and goes back to kana", () => {
		const step = pickWord(type(fromKana(), "gi"), 2, "GitHub");
		expect(step.effects).toEqual(replaced);
		expect(step.state).toMatchObject({ mode: "kana", resume: "kana", detour: false });
	});

	test("a word corrected on the way is still the one kana was left for", () => {
		const state = backspace(type(fromKana(), "gu"), at("gu")).state;
		expect(pickWord(type(state, "i"), 2, "GitHub").state.mode).toBe("kana");
	});

	test("stays on letters for a later word, and where letters are the first face", () => {
		const later = type(space(type(fromKana(), "ls")).state, "gi");
		expect(pickWord(later, 2, "GitHub").state.mode).toBe("alpha");
		expect(pickWord(type(initialState("alpha"), "gi"), 2, "GitHub").state.mode).toBe("alpha");
	});
});
