import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LEFT, RIGHT, fieldTarget, paneTarget } from "./key-target";

describe("paneTarget", () => {
	const make = () => {
		const sent: string[] = [];
		return { sent, target: paneTarget((d) => sent.push(d)) };
	};

	test("committed text goes to the pane at once, and is the line before the caret", () => {
		const { sent, target } = make();
		target.insert("漢字");
		target.insert("変換");
		expect(sent).toEqual(["漢字", "変換"]);
		expect(target.beforeCaret()).toBe("漢字変換");
		expect(target.isEmpty()).toBe(false);
	});

	test("a delete goes to the pane and takes one character off the line", () => {
		const { sent, target } = make();
		target.insert("ab😀");
		target.deleteBackward();
		expect(sent.at(-1)).toBe("\x7f");
		expect(target.beforeCaret()).toBe("ab");
	});

	test("a newline is a pasted newline, not the Enter that sends", () => {
		const { sent, target } = make();
		target.insert("\n");
		expect(sent).toEqual(["\x1b[200~\n\x1b[201~"]);
	});

	test("after Enter or ^C a new line starts; after an arrow the caret is somewhere mid-line", () => {
		const { target } = make();
		let changes = 0;
		target.watch(() => changes++);
		target.insert("/he");
		target.lineBroken(true);
		expect(target.beforeCaret()).toBe("");
		target.insert("ab");
		target.lineBroken();
		target.lineBroken();
		// Not a line's start: a `/` typed here is text, not a command.
		expect(target.beforeCaret()).toBe(" ");
		expect(target.isEmpty()).toBe(false);
		target.insert("c");
		expect(target.beforeCaret()).toBe(" c");
		// Deleting what was typed there does not make it a line's start.
		target.deleteBackward();
		target.deleteBackward();
		expect(target.beforeCaret()).toBe(" ");
		// The second break said nothing new.
		expect(changes).toBe(7);
	});

	test("taking text back deletes it a character at a time", () => {
		const { sent, target } = make();
		target.insert("前の");
		target.insert("漢字");
		sent.length = 0;
		target.remove("漢字");
		expect(sent).toEqual(["\x7f", "\x7f"]);
		expect(target.beforeCaret()).toBe("前の");
	});

	test("text is taken back only while it ends the line and each of its characters is one delete", () => {
		const { target } = make();
		for (const text of ["確認", "𠮷野家", "😀"]) {
			target.insert(text);
			expect(target.canRemove(text)).toBe(true);
		}
		expect(target.canRemove("確認")).toBe(false);
		for (const text of ["❤️", "👨‍👩‍👧", "か\u3099", "🇯🇵", "👍🏽", "ｶﾞ"]) {
			target.insert(text);
			expect(target.canRemove(text)).toBe(false);
		}
	});

	test("a field that did not take the text whole has nothing to take back", () => {
		const el = { value: "確認しま", selectionStart: 4, selectionEnd: 4 } as unknown as HTMLInputElement;
		const target = fieldTarget({ current: el });
		expect(target.canRemove("しま")).toBe(true);
		expect(target.canRemove("します")).toBe(false);
	});

	test("a word deleted leaves the caret nowhere known, except at a line's start", () => {
		const { sent, target } = make();
		target.deleteWord();
		expect(target.beforeCaret()).toBe("");
		target.insert("ab cd");
		target.deleteWord();
		expect(sent.at(-1)).toBe("\x17");
		expect(target.beforeCaret()).toBe(" ");
	});

	test("anything done to the line changes its mark, a second arrow included", () => {
		const { target } = make();
		const seen = new Set([target.mark()]);
		const acts = [
			() => target.insert("a"),
			() => target.deleteBackward(),
			() => target.lineBroken(true),
			() => target.lineBroken(true),
			() => target.lineBroken(),
			() => target.lineBroken(),
			() => target.deleteWord(),
		];
		for (const act of acts) {
			act();
			seen.add(target.mark());
		}
		expect(seen.size).toBe(acts.length + 1);
	});

	test("a word still being composed when the keyboard goes is held, not typed", () => {
		const { sent, target } = make();
		target.keep("かんじ");
		expect(sent).toEqual([]);
		expect(target.takeHeld?.()).toBe("かんじ");
		expect(target.takeHeld?.()).toBe("");
	});

	test("a held word goes with the line it was for", () => {
		const { target } = make();
		target.keep("かんじ");
		target.lineBroken(true);
		expect(target.takeHeld?.()).toBe("");
	});
});

const DEL = "\x7f";

/** A pane's program: a line with a caret in it, driven by the bytes it is sent. */
function program() {
	let text = "";
	let at = 0;
	const target = paneTarget((data) => {
		if (data === LEFT) at = Math.max(0, at - 1);
		else if (data === RIGHT) at = Math.min(text.length, at + 1);
		else if (data === DEL) {
			if (at > 0) text = text.slice(0, at - 1) + text.slice(at--);
		} else {
			text = text.slice(0, at) + data + text.slice(at);
			at += data.length;
		}
	}, () => ({ before: text.slice(0, at), after: text.slice(at) }));
	return { target, shown: () => `${text.slice(0, at)}|${text.slice(at)}` };
}

/** The same of a field, as the browser keeps it. */
function field(max = 100) {
	const el = {
		value: "",
		selectionStart: 0,
		selectionEnd: 0,
		focus() {},
		dispatchEvent: () => true,
		setSelectionRange(start: number, end: number) {
			el.selectionStart = start;
			el.selectionEnd = end;
		},
		setRangeText(text: string, start: number, end: number) {
			const room = Math.max(0, max - (el.value.length - (end - start)));
			const taken = text.slice(0, room);
			el.value = el.value.slice(0, start) + taken + el.value.slice(end);
			el.setSelectionRange(start + taken.length, start + taken.length);
		},
	};
	const target = fieldTarget({ current: el as unknown as HTMLInputElement });
	return { el, target, shown: () => `${el.value.slice(0, el.selectionStart)}|${el.value.slice(el.selectionStart)}` };
}

const page = globalThis as { document?: unknown };
const realDocument = page.document;
beforeAll(() => {
	page.document = { activeElement: null };
});
afterAll(() => {
	page.document = realDocument;
});

describe.each([["a pane", program], ["a field", field]] as const)("a pair of brackets in %s", (_, make) => {
	test("has the caret put in it, and what is typed goes between", () => {
		const { target, shown } = make();
		target.insert("前");
		target.insertPair("「」");
		expect(shown()).toBe("前「|」");
		expect(target.beforeCaret()).toBe("前「");
		target.insert("中");
		expect(shown()).toBe("前「中|」");
	});

	test("is not closed twice, and is left by its closing half", () => {
		const { target, shown } = make();
		target.insertPair("（）");
		target.insert("中");
		target.insert("）");
		expect(shown()).toBe("（中）|");
		expect(target.beforeCaret()).toBe("（中）");
		target.insert("）");
		expect(shown()).toBe("（中））|");
	});

	test("lets a bracket opened inside be closed first", () => {
		const { target, shown } = make();
		target.insertPair("()");
		for (const c of "a(b)") target.insert(c);
		expect(shown()).toBe("(a(b)|)");
		target.insert(")");
		expect(shown()).toBe("(a(b))|");
	});

	test("goes whole by a delete, a deleted word or an undo, and takes nothing else", () => {
		for (const take of ["deleteBackward", "deleteWord", "remove"] as const) {
			const { target, shown } = make();
			target.insert("前");
			target.insertPair("「」");
			target.insert("あ");
			target.deleteBackward();
			expect(shown()).toBe("前「|」");
			expect(target.canRemove("「」")).toBe(true);
			target[take]("「」");
			expect(shown()).toBe("前|");
			expect(target.beforeCaret()).toBe("前");
		}
	});

	test("in another one goes alone", () => {
		const { target, shown } = make();
		target.insertPair("「」");
		target.insertPair("『』");
		expect(shown()).toBe("「『|』」");
		target.insert("』");
		expect(shown()).toBe("「『』|」");
		target.deleteBackward();
		target.deleteBackward();
		expect(shown()).toBe("「|」");
		target.deleteBackward();
		expect(shown()).toBe("|");
	});

	test("keeps its opening half when the word inside is deleted", () => {
		const { target, shown } = make();
		target.insertPair("「」");
		target.insert("確認");
		target.deleteWord();
		expect(shown()).toBe("「|」");
	});
});

describe("a pair no longer known", () => {
	test("is plain text once the pane's caret moved, by a key of ours or by anything else", () => {
		for (const moved of ["lineBroken", "forgetPairs"] as const) {
			const sent: string[] = [];
			const target = paneTarget((d) => sent.push(d), () => ({ before: "「", after: "」" }));
			target.insertPair("「」");
			target[moved]?.();
			sent.length = 0;
			expect(target.canRemove("「」")).toBe(false);
			target.deleteBackward();
			target.insert("」");
			expect(sent).toEqual([DEL, "」"]);
		}
	});

	test("is plain text once the field was changed or its caret moved elsewhere", () => {
		const { el, target, shown } = field();
		target.insertPair("「」");
		el.value = "「」です";
		el.setSelectionRange(4, 4);
		target.deleteBackward();
		expect(shown()).toBe("「」で|");
		el.setSelectionRange(1, 1);
		target.insert("」");
		expect(shown()).toBe("「」|」で");
	});

	test("is plain text where the pane does not show it around its cursor", () => {
		for (const screen of [null, { before: "abc", after: "" }, { before: "❯ 1. Yes", after: "   " }, { before: "「", after: "x" }, { before: "x", after: "」" }]) {
			for (const act of [
				{ press: "deleteBackward", sends: DEL },
				{ press: "deleteWord", sends: "\x17" },
				{ press: "insert", sends: "」" },
			] as const) {
				const sent: string[] = [];
				let drawn: typeof screen = { before: "❯ ", after: "" };
				const target = paneTarget((d) => sent.push(d), () => drawn);
				target.insertPair("「」");
				drawn = screen;
				sent.length = 0;
				expect(target.canRemove("「」")).toBe(false);
				target[act.press]("」");
				expect(sent).toEqual([act.sends]);
			}
		}
	});

	test("the closing half typed goes past the one there before what is inside has been drawn", () => {
		const sent: string[] = [];
		const target = paneTarget((d) => sent.push(d), () => ({ before: "❯ 「", after: "」   " }));
		target.insertPair("「」");
		target.insert("中");
		target.insert("」");
		expect(sent).toEqual(["「」", LEFT, "中", RIGHT]);
	});

	/** A program whose screen is `lag` keys behind what it was sent. */
	const lagging = (lag: number) => {
		let [text, at] = ["", 0];
		const screens = [{ before: "❯ ", after: "" }];
		const target = paneTarget((d) => {
			if (d === LEFT) at--;
			else if (d === RIGHT) at++;
			else if (d === DEL) {
				text = text.slice(0, Math.max(0, at - 1)) + text.slice(at);
				at = Math.max(0, at - 1);
			} else {
				text = text.slice(0, at) + d + text.slice(at);
				at += d.length;
			}
			screens.push({ before: `❯ ${text.slice(0, at)}`, after: text.slice(at) });
		}, () => screens[Math.max(0, screens.length - 1 - lag)]);
		return { target, screens, shown: () => `${text.slice(0, at)}|${text.slice(at)}` };
	};

	test("a held delete takes both halves on its way, however late the screen is", () => {
		for (const lag of [0, 1, 2, 3, 5, 9]) {
			const { target, shown } = lagging(lag);
			target.insert("abc");
			target.insertPair("「」");
			target.insert("あい");
			for (const left of ["abc「あ|」", "abc「|」", "abc|", "ab|"]) {
				target.deleteBackward();
				expect(shown()).toBe(left);
			}
		}
	});

	test("so does one through a pair in another", () => {
		for (const lag of [0, 1, 2, 3, 4, 7]) {
			const { target, shown } = lagging(lag);
			target.insertPair("「」");
			target.insertPair("()");
			target.insert("あ");
			for (const left of ["「(|)」", "「|」", "|"]) {
				target.deleteBackward();
				expect(shown()).toBe(left);
			}
		}
	});

	test("a pair just put in is deleted whole, and closed, before it is drawn", () => {
		for (const lag of [1, 2]) {
			const deleted = lagging(lag);
			deleted.target.insertPair("()");
			deleted.target.deleteBackward();
			expect(deleted.shown()).toBe("|");
			const closed = lagging(lag);
			closed.target.insertPair("()");
			closed.target.insert("a");
			closed.target.insert(")");
			expect(closed.shown()).toBe("(a)|");
		}
	});

	test("a question drawn in the middle of a held delete is given one delete a press", () => {
		const sent: string[] = [];
		let screen = { before: "❯ 「あ", after: "」" };
		const target = paneTarget((d) => sent.push(d), () => screen);
		target.insertPair("「」");
		target.insert("あ");
		sent.length = 0;
		screen = { before: "❯ 1. Yes", after: "" };
		target.deleteBackward();
		target.deleteBackward();
		expect(sent).toEqual([DEL, DEL]);
	});

	test("a screen that stays as it was is believed in the end", () => {
		const now = Date.now;
		const sent: string[] = [];
		const target = paneTarget((d) => sent.push(d), () => ({ before: "❯ ", after: "" }));
		target.insertPair("「」");
		sent.length = 0;
		try {
			Date.now = () => now() + 5000;
			target.deleteBackward();
		} finally {
			Date.now = now;
		}
		expect(sent).toEqual([DEL]);
	});

	test("nothing beyond the one character goes from a field rewritten from outside", () => {
		const { el, target, shown } = field();
		target.insertPair("()");
		el.value = "あ(い)";
		el.setSelectionRange(3, 3);
		target.deleteBackward();
		expect(shown()).toBe("あ(|)");
	});

	test("a field too full for both halves keeps the caret after what it took", () => {
		const { target, shown } = field(2);
		target.insert("前");
		target.insertPair("「」");
		expect(shown()).toBe("前「|");
	});
});
