import { describe, expect, test } from "bun:test";
import {
	atWord,
	complete,
	currentWord,
	backspace,
	commit,
	dakuten,
	enter,
	initialState,
	newline,
	receiveCandidates,
	setMode,
	space,
	typeChar,
	type ComposerState,
} from "./composer";
import { downThreshold, flickDirection, nextDakuten, toKatakana } from "./layouts";

const empty = { beforeCaret: "" };
const midLine = { beforeCaret: "abc" };

function typeAll(state: ComposerState, chars: string) {
	let s = state;
	for (const c of chars) s = typeChar(s, c, midLine).state;
	return s;
}

describe("composer", () => {
	test("kana is held as a reading and asks for conversion", () => {
		const step = typeChar(initialState("kana"), "き", empty);
		expect(step.state.reading).toBe("き");
		expect(step.state.candidates).toEqual(["き", "キ"]);
		expect(step.effects).toEqual([{ type: "convert", reading: "き" }]);
	});

	test("Enter while composing commits and does not send", () => {
		const s = typeAll(initialState("kana"), "きょう");
		const step = enter(s);
		expect(step.effects).toEqual([{ type: "insert", text: "きょう" }]);
		expect(step.state.reading).toBe("");
	});

	test("a bare Enter sends and ends an automatic switch", () => {
		const s = typeChar(initialState("kana"), "/", empty).state;
		expect(s.mode).toBe("alpha");
		const step = enter(s);
		expect(step.effects).toEqual([{ type: "submit" }]);
		expect(step.state.mode).toBe("kana");
		expect(step.state.auto).toBeNull();
	});

	test("a slash at the start of a line switches to letters", () => {
		const step = typeChar(initialState("kana"), "/", empty);
		expect(step.state).toMatchObject({ mode: "alpha", auto: "slash" });
		expect(step.effects).toEqual([{ type: "insert", text: "/" }]);
	});

	test("a slash mid-line is just a slash", () => {
		const step = typeChar(initialState("kana"), "/", midLine);
		expect(step.state.mode).toBe("kana");
		expect(step.effects).toEqual([{ type: "insert", text: "/" }]);
	});

	test("a slash after a reading commits it and is not at a line start", () => {
		const s = typeChar(initialState("kana"), "あ", empty).state;
		const step = typeChar(s, "/", empty);
		expect(step.effects).toEqual([
			{ type: "insert", text: "あ" },
			{ type: "insert", text: "/" },
		]);
		expect(step.state.mode).toBe("kana");
	});

	test("an at sign switches to letters anywhere", () => {
		const step = typeChar(initialState("kana"), "@", midLine);
		expect(step.state).toMatchObject({ mode: "alpha", auto: "at" });
	});

	test("space after an automatic switch returns to kana", () => {
		const s = typeChar(initialState("kana"), "@", midLine).state;
		const step = space(s);
		expect(step.effects).toEqual([{ type: "insert", text: " " }]);
		expect(step.state).toMatchObject({ mode: "kana", auto: null });
	});

	test("a mode chosen by hand survives sending and an automatic switch", () => {
		const alpha = setMode(initialState("kana"), "alpha").state;
		const sent = enter(alpha);
		expect(sent.state.mode).toBe("alpha");
		const at = typeChar(sent.state, "@", midLine).state;
		expect(at).toMatchObject({ mode: "alpha", auto: "at" });
		expect(space(at).state).toMatchObject({ mode: "alpha", auto: null });
	});

	test("an automatic switch ends where the mode was chosen, not at the default", () => {
		const kana = setMode(initialState("alpha"), "kana").state;
		const at = typeChar(kana, "@", midLine).state;
		expect(space(at).state.mode).toBe("kana");
	});

	test("deleting the switching at sign undoes the switch", () => {
		const s = typeChar(initialState("kana"), "@", midLine).state;
		const step = backspace(s, { beforeCaret: "mail@" });
		expect(step.state).toMatchObject({ mode: "kana", auto: null });
	});

	test("deleting the switching slash undoes the switch", () => {
		const s = typeChar(initialState("kana"), "/", empty).state;
		const step = backspace(s, { beforeCaret: "/" });
		expect(step.effects).toEqual([{ type: "delete" }]);
		expect(step.state).toMatchObject({ mode: "kana", auto: null });
	});

	test("backspace shortens the reading before it touches the field", () => {
		const s = typeAll(initialState("kana"), "かな");
		const step = backspace(s, midLine);
		expect(step.state.reading).toBe("か");
		expect(step.effects).toEqual([{ type: "convert", reading: "か" }]);
	});

	test("the first space asks for more candidates, later ones cycle", () => {
		let s = typeAll(initialState("kana"), "かな");
		const first = space(s);
		expect(first.effects).toEqual([{ type: "more", reading: "かな" }]);
		expect(first.state.selected).toBe(1);
		s = space(first.state).state;
		expect(s.selected).toBe(0);
	});

	test("the dakuten key steps the last kana", () => {
		let s = typeAll(initialState("kana"), "は");
		s = dakuten(s).state;
		expect(s.reading).toBe("ば");
		s = dakuten(s).state;
		expect(s.reading).toBe("ぱ");
		s = dakuten(s).state;
		expect(s.reading).toBe("は");
	});

	test("upper case applies to letters typed in alpha mode", () => {
		let s = initialState("alpha");
		s = { ...s, upper: true };
		expect(typeChar(s, "a", midLine).effects).toEqual([
			{ type: "insert", text: "A" },
		]);
	});

	test("newline commits the reading first", () => {
		const s = typeAll(initialState("kana"), "あ");
		expect(newline(s).effects).toEqual([
			{ type: "insert", text: "あ" },
			{ type: "insert", text: "\n" },
		]);
	});

	test("a late conversion for an older reading is dropped", () => {
		const s = typeAll(initialState("kana"), "きょう");
		const after = receiveCandidates(s, "きょ", ["巨"]);
		expect(after).toBe(s);
		const fresh = receiveCandidates(s, "きょう", ["今日", "きょう"]);
		expect(fresh.candidates).toEqual(["今日", "きょう", "キョウ"]);
	});

	test("commit takes an explicit candidate", () => {
		const s = typeAll(initialState("kana"), "きょう");
		expect(commit(s, "京").effects).toEqual([{ type: "insert", text: "京" }]);
	});
});

describe("layouts", () => {
	test("flick direction picks the longer axis past the threshold", () => {
		expect(flickDirection(5, 5)).toBe(0);
		expect(flickDirection(-30, 4)).toBe(1);
		expect(flickDirection(4, -30)).toBe(2);
		expect(flickDirection(30, 10)).toBe(3);
		expect(flickDirection(-10, 30)).toBe(4);
	});

	test("goes down sooner from a key at the bottom of the screen, and only down", () => {
		const bottom = downThreshold(719, 727);
		expect(flickDirection(2, 13, bottom)).toBe(4);
		expect(flickDirection(2, 13, downThreshold(662, 727))).toBe(0);
		// A finger wandering in a tap.
		expect(flickDirection(3, 10, bottom)).toBe(0);
		expect(flickDirection(8, 10, bottom)).toBe(0);
		for (const [dx, dy] of [[13, 2], [-13, 2], [2, -13]]) expect(flickDirection(dx, dy, bottom)).toBe(0);
		expect(flickDirection(15, 12, bottom)).toBe(3);
	});

	test("dakuten cycles and katakana", () => {
		expect(nextDakuten("つ")).toBe("っ");
		expect(nextDakuten("ん")).toBeNull();
		expect(toKatakana("きょうは")).toBe("キョウハ");
	});
});

describe("candidates for a word", () => {
	test("takes the word the caret ends", () => {
		expect(currentWord("hello /rev")).toBe("/rev");
		expect(currentWord("see @src/ro")).toBe("@src/ro");
		expect(currentWord("ends with space ")).toBe("");
		expect(currentWord("")).toBe("");
	});

	test("replaces the word and returns to the line's mode", () => {
		const typed = typeChar(initialState("kana"), "/", { beforeCaret: "" });
		expect(typed.state.auto).toBe("slash");
		const done = complete(typed.state, 3, "/review");
		expect(done.state).toMatchObject({ mode: "kana", auto: null });
		expect(done.effects).toEqual([
			{ type: "delete" },
			{ type: "delete" },
			{ type: "delete" },
			{ type: "insert", text: "/review " },
		]);
	});

	test("a mention starts at its @, even mid-sentence", () => {
		expect(atWord("バグは@src/ro")).toBe("@src/ro");
		expect(atWord("これ@app/@modal/pa")).toBe("@app/@modal/pa");
		expect(atWord("@node_modules/@types/")).toBe("@node_modules/@types/");
		expect(atWord("mail a@b")).toBeNull();
		expect(atWord("no mention")).toBeNull();
		expect(atWord("@a done ")).toBeNull();
	});

	test("a candidate returns to the mode chosen by hand", () => {
		const alpha = setMode(initialState("kana"), "alpha").state;
		const slash = typeChar(alpha, "/", { beforeCaret: "" }).state;
		expect(complete(slash, 1, "/status").state.mode).toBe("alpha");
	});

	test("a folder keeps the word going", () => {
		const typed = typeChar(initialState("kana"), "@", { beforeCaret: "" });
		const done = complete(typed.state, 0, "src/", true);
		expect(done.state.auto).toBe("at");
		expect(done.effects).toEqual([{ type: "insert", text: "src/" }]);
	});
});
