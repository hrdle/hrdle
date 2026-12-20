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

	test("anything but text forgets the line, and says so once", () => {
		const { target } = make();
		let changes = 0;
		target.watch(() => changes++);
		target.insert("/he");
		target.lineBroken();
		target.lineBroken();
		expect(target.beforeCaret()).toBe("");
		expect(changes).toBe(2);
	});

	test("a word still being composed when the keyboard goes is sent", () => {
		const { sent, target } = make();
		target.keep("かんじ");
		expect(sent).toEqual(["かんじ"]);
	});
});
