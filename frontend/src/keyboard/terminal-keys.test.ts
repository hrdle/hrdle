import { describe, expect, test } from "bun:test";
import { CTRL_ENTER_INPUT } from "../../../shared/types";
import { type Modifiers, NO_MODIFIERS, keySequence } from "./terminal-keys";

const mods = (m: Partial<Modifiers>): Modifiers => ({ ...NO_MODIFIERS, ...m });

describe("keySequence", () => {
	test("a character is itself, and Shift takes its upper half", () => {
		expect(keySequence({ char: "a" }, NO_MODIFIERS)).toBe("a");
		expect(keySequence({ char: "a" }, mods({ shift: true }))).toBe("A");
		expect(keySequence({ char: "1", shifted: "!" }, mods({ shift: true }))).toBe("!");
	});

	test("Ctrl makes the control code xterm sends", () => {
		expect(keySequence({ char: "c" }, mods({ ctrl: true }))).toBe("\x03");
		expect(keySequence({ char: "r" }, mods({ ctrl: true, shift: true }))).toBe("\x12");
		expect(keySequence({ char: "[", shifted: "{" }, mods({ ctrl: true }))).toBe("\x1b");
		expect(keySequence({ char: "\\", shifted: "|" }, mods({ ctrl: true }))).toBe("\x1c");
		expect(keySequence({ named: "space" }, mods({ ctrl: true }))).toBe("\x00");
	});

	test("Ctrl on a key with no control code leaves it as it is", () => {
		expect(keySequence({ char: "," }, mods({ ctrl: true }))).toBe(",");
	});

	test("Alt puts an ESC in front", () => {
		expect(keySequence({ char: "b" }, mods({ alt: true }))).toBe("\x1bb");
		expect(keySequence({ named: "backspace" }, mods({ alt: true }))).toBe("\x1b\x7f");
		expect(keySequence({ named: "enter" }, mods({ alt: true }))).toBe("\x1b\r");
	});

	test("an arrow carries its modifiers in the CSI", () => {
		expect(keySequence({ named: "up" }, NO_MODIFIERS)).toBe("\x1b[A");
		expect(keySequence({ named: "left" }, mods({ ctrl: true }))).toBe("\x1b[1;5D");
		expect(keySequence({ named: "right" }, mods({ shift: true }))).toBe("\x1b[1;2C");
		expect(keySequence({ named: "down" }, mods({ alt: true }))).toBe("\x1b[1;3B");
	});

	test("Shift+Tab is back-tab, the key Claude Code cycles its modes with", () => {
		expect(keySequence({ named: "tab" }, mods({ shift: true }))).toBe("\x1b[Z");
		expect(keySequence({ named: "tab" }, NO_MODIFIERS)).toBe("\t");
	});

	test("Enter, Shift+Enter and Ctrl+Enter", () => {
		expect(keySequence({ named: "enter" }, NO_MODIFIERS)).toBe("\r");
		expect(keySequence({ named: "enter" }, mods({ shift: true }))).toBe("\\\r");
		expect(keySequence({ named: "enter" }, mods({ ctrl: true }))).toBe(CTRL_ENTER_INPUT);
	});

	test("backspace is DEL, and Ctrl+backspace is BS", () => {
		expect(keySequence({ named: "backspace" }, NO_MODIFIERS)).toBe("\x7f");
		expect(keySequence({ named: "backspace" }, mods({ ctrl: true }))).toBe("\x08");
	});
});
