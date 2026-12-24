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
	uncommit,
	afterWordDeleted,
	clearReading,
	type ComposerState,
} from "./composer";
import { lastWord } from "./field";
import { downThreshold, flickDirection, markKana, nextDakuten, toKatakana } from "./layouts";

const empty = { beforeCaret: "" };
const midLine = { beforeCaret: "abc" };
const took = (reading: string, text = reading, chosen = false) => ({ type: "committed" as const, reading, text, chosen });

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
		expect(step.effects).toEqual([{ type: "insert", text: "きょう" }, took("きょう")]);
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
			took("あ"),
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
			took("あ"),
			{ type: "insert", text: "\n" },
		]);
	});

	test("a late conversion for an older reading is dropped", () => {
		const s = typeAll(initialState("kana"), "きょう");
		const after = receiveCandidates(s, "きょ", ["巨"]);
		expect(after).toBe(s);
		const fresh = receiveCandidates(s, "きょう", ["今日", "きょう"]);
		expect(fresh.candidates).toEqual(["今日", "キョウ", "きょう"]);
	});

	test("commit takes an explicit candidate", () => {
		const s = typeAll(initialState("kana"), "きょう");
		expect(commit(s, "京").effects).toEqual([{ type: "insert", text: "京" }, took("きょう", "京", true)]);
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

	test("goes down sooner from near the bottom of the screen, and only down", () => {
		const bottom = downThreshold(692, 727);
		expect(flickDirection(2, 13, bottom)).toBe(4);
		expect(flickDirection(2, 13, downThreshold(691, 727))).toBe(0);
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

describe("taking a commit back, and deleting by the word", () => {
	test("a candidate reached with space counts as chosen", () => {
		const s = space(typeAll(initialState("kana"), "かな")).state;
		expect(commit(s).effects.at(-1)).toEqual(took("かな", "カナ", true));
	});

	test("the text goes and its reading is composed again, whatever mode followed it", () => {
		const s = setMode(typeAll(initialState("kana"), "かな"), "alpha").state;
		const step = uncommit(s, { reading: "かな", text: "仮名", chosen: false });
		expect(step.effects).toEqual([
			{ type: "remove", text: "仮名" },
			{ type: "uncommitted", reading: "かな", text: "仮名", chosen: false },
			{ type: "convert", reading: "かな" },
		]);
		expect(step.state).toMatchObject({ mode: "kana", reading: "かな", detour: null });
	});

	test("the whole reading goes at once and nothing is written", () => {
		const step = clearReading(typeAll(initialState("kana"), "かな"));
		expect(step.effects).toEqual([]);
		expect(step.state).toMatchObject({ reading: "", candidates: [] });
	});

	test("letters end with the word that switched to them, and not before", () => {
		const at = typeChar(initialState("kana"), "@", midLine).state;
		expect(afterWordDeleted(at, { beforeCaret: "abc@src/" }).mode).toBe("alpha");
		expect(afterWordDeleted(at, { beforeCaret: "abc" })).toMatchObject({ mode: "kana", auto: null });
		const slash = typeChar(initialState("kana"), "/", empty).state;
		expect(afterWordDeleted(slash, { beforeCaret: "" }).mode).toBe("kana");
	});

	test("a word is what the dictionary says, with the spaces after it, and no more than its line", () => {
		expect(lastWord("設定を変更")).toBe("変更");
		expect(lastWord("run the build  ")).toBe("build  ");
		expect(lastWord("確認、")).toBe("、");
		expect(lastWord("one\n")).toBe("\n");
		expect(lastWord("one\n  ")).toBe("  ");
		expect(lastWord("")).toBe("");
	});
});

test("a mark is put on whatever mark a kana has, and only where there is one", () => {
	const marks = (c: string) => (["dakuten", "handakuten", "small"] as const).map((m) => markKana(c, m));
	expect(marks("は")).toEqual(["ば", "ぱ", null]);
	expect(marks("ば")).toEqual([null, "ぱ", null]);
	expect(marks("つ")).toEqual(["づ", null, "っ"]);
	expect(marks("っ")).toEqual(["づ", null, null]);
	expect(marks("う")).toEqual(["ゔ", null, "ぅ"]);
	expect(marks("な")).toEqual([null, null, null]);
	const s = typeAll(initialState("kana"), "な");
	expect(dakuten(s, "dakuten")).toEqual({ state: s, effects: [] });
	expect(dakuten(typeAll(initialState("kana"), "ふ"), "handakuten").state.reading).toBe("ぷ");
});
