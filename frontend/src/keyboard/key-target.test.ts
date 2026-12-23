import { describe, expect, test } from "bun:test";
import { fieldTarget, paneTarget } from "./key-target";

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
