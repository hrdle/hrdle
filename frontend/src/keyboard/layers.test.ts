import { describe, expect, it } from "bun:test";
import { initialState, insertPhrase, typeChar } from "./composer";
import { CONTROL_KEYS, DIGITS_LAYOUT, layerAt, PC_ROWS, PHRASES, SYMBOLS_LAYOUT } from "./layers";
import { controlCode } from "./terminal-keys";

describe("the mode key's layers", () => {
	it("are up, right and down, and a tap or a flick left opens none", () => {
		expect(([0, 1, 2, 3, 4] as const).map(layerAt)).toEqual([null, null, "digits", "symbols", "shortcuts"]);
	});

	it("fill the twelve keys, with no character twice in one layer", () => {
		for (const layout of [DIGITS_LAYOUT, SYMBOLS_LAYOUT]) {
			expect(layout).toHaveLength(12);
			const chars = layout.flat().filter(Boolean);
			expect(new Set(chars).size).toBe(chars.length);
		}
		// Shift+Tab is the twelfth.
		expect(1 + CONTROL_KEYS.length + PHRASES.length).toBe(12);
	});

	it("have a digit on every digit's key and every symbol a shell reads", () => {
		for (const d of "0123456789") expect(DIGITS_LAYOUT.some((k) => k[0] === d)).toBe(true);
		const symbols = SYMBOLS_LAYOUT.flat().join("");
		for (const c of "!\"#$%&'()*+/:;<=>@[\\]^_`{|}~") expect(symbols).toContain(c);
	});

	it("have every printable ASCII character but the space on the PC's keys, once", () => {
		const chars = PC_ROWS.flat().join("").split("");
		const ascii = Array.from({ length: 0x7f - 0x21 }, (_, i) => String.fromCharCode(0x21 + i));
		expect(chars.sort()).toEqual(ascii);
	});

	it("never stop a program by a tap", () => {
		for (const { letters } of CONTROL_KEYS) expect(["c", "d", "z"]).not.toContain(letters[0]);
		for (const c of CONTROL_KEYS.flatMap((k) => [...k.letters])) if (c) expect(controlCode(c)).not.toBeNull();
	});
});

it("a phrase commits what is being composed and is not sent", () => {
	const typed = typeChar(initialState("kana"), "あ", { beforeCaret: "" });
	const { state, effects } = insertPhrase(typed.state, "git status");
	expect(state.reading).toBe("");
	expect(effects.filter((e) => e.type === "insert").map((e) => e.text)).toEqual(["あ", "git status"]);
	expect(effects.some((e) => e.type === "submit")).toBe(false);
});
