import { describe, expect, test } from "bun:test";
import { paneTarget } from "./key-target";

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
