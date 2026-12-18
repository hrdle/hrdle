import { describe, expect, test } from "bun:test";
import { encodeKey } from "./keys";

const key = (k: string, mods: Partial<KeyboardEvent> = {}, code = ""): KeyboardEvent =>
	({ key: k, code, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods }) as KeyboardEvent;

describe("encodeKey sends what xterm.js sent", () => {
	test("editing keys", () => {
		expect(encodeKey(key("Enter"), false)).toBe("\r");
		expect(encodeKey(key("Backspace"), false)).toBe("\x7f");
		expect(encodeKey(key("Backspace", { ctrlKey: true }), false)).toBe("\x08");
		expect(encodeKey(key("Tab"), false)).toBe("\t");
		expect(encodeKey(key("Tab", { shiftKey: true }), false)).toBe("\x1b[Z");
		expect(encodeKey(key("Escape"), false)).toBe("\x1b");
	});

	test("cursor keys stay in normal mode and carry modifiers", () => {
		expect(encodeKey(key("ArrowUp"), false)).toBe("\x1b[A");
		expect(encodeKey(key("ArrowLeft", { ctrlKey: true }), false)).toBe("\x1b[1;5D");
		expect(encodeKey(key("ArrowRight", { shiftKey: true, altKey: true }), false)).toBe("\x1b[1;4C");
		expect(encodeKey(key("Home"), false)).toBe("\x1b[H");
		expect(encodeKey(key("End"), false)).toBe("\x1b[F");
	});

	test("tilde and function keys", () => {
		expect(encodeKey(key("Delete"), false)).toBe("\x1b[3~");
		expect(encodeKey(key("PageUp", { shiftKey: true }), false)).toBe("\x1b[5;2~");
		expect(encodeKey(key("F1"), false)).toBe("\x1bOP");
		expect(encodeKey(key("F5"), false)).toBe("\x1b[15~");
		expect(encodeKey(key("F12", { ctrlKey: true }), false)).toBe("\x1b[24;5~");
	});

	test("control characters", () => {
		expect(encodeKey(key("c", { ctrlKey: true }), false)).toBe("\x03");
		expect(encodeKey(key("D", { ctrlKey: true, shiftKey: true }), false)).toBe("\x04");
		expect(encodeKey(key(" ", { ctrlKey: true }), false)).toBe("\x00");
		expect(encodeKey(key("[", { ctrlKey: true }), false)).toBe("\x1b");
		expect(encodeKey(key("_", { ctrlKey: true }), false)).toBe("\x1f");
	});

	test("Alt is a meta prefix except on a Mac, where Option composes", () => {
		expect(encodeKey(key("b", { altKey: true }, "KeyB"), false)).toBe("\x1bb");
		expect(encodeKey(key("b", { altKey: true }, "KeyB"), true)).toBeNull();
	});

	test("printable keys and Command are left to the caller", () => {
		expect(encodeKey(key("a"), false)).toBeNull();
		expect(encodeKey(key("c", { metaKey: true }), true)).toBeNull();
		expect(encodeKey(key("Shift", { shiftKey: true }), false)).toBeNull();
	});
});
