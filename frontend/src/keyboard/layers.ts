import type { FlickKey, FlickSlot } from "./layouts";

/** What the keyboard shows: the letters of the mode, or one of the layers the mode key is flicked to. */
export type Layer = "base" | "digits" | "symbols" | "shortcuts";

/** Where the mode key opens each layer. Not left: the key is at the screen's left edge. */
const LAYER_AT: Partial<Record<FlickSlot, Layer>> = { 2: "digits", 3: "symbols", 4: "shortcuts" };

export const layerAt = (slot: FlickSlot): Layer | null => LAYER_AT[slot] ?? null;

/** A layer's name on the mode key and in the band. */
export const LAYER_FACE: Record<Exclude<Layer, "base">, string> = { digits: "12", symbols: "#$", shortcuts: "^C" };

export const DIGITS_LAYOUT: readonly FlickKey[] = [
	["7", "", "", "", ""],
	["8", "", "", "", ""],
	["9", "", "", "", ""],
	["4", "", "", "", ""],
	["5", "", "", "", ""],
	["6", "", "", "", ""],
	["1", "", "", "", ""],
	["2", "", "", "", ""],
	["3", "", "", "", ""],
	[".", ",", ":", "/", "%"],
	["0", "", "", "", ""],
	["-", "+", "*", "=", "_"],
];

export const SYMBOLS_LAYOUT: readonly FlickKey[] = [
	["(", "", "", "", ""],
	[")", "", "", "", ""],
	["|", "\\", "/", "~", "`"],
	["{", "", "", "", ""],
	["}", "", "", "", ""],
	["&", "*", "+", "=", "!"],
	["[", "", "", "", ""],
	["]", "", "", "", ""],
	["$", "#", "%", "^", "@"],
	["<", "", "", "", ""],
	[">", "", "", "", ""],
	[";", ":", "'", '"', "_"],
];

/** A US keyboard's rows, each key as it types bare and with Shift. */
export const PC_ROWS: readonly (readonly string[])[] = [
	["`~", "1!", "2@", "3#", "4$", "5%", "6^", "7&", "8*", "9(", "0)", "-_", "=+"],
	["qQ", "wW", "eE", "rR", "tT", "yY", "uU", "iI", "oO", "pP", "[{", "]}", "\\|"],
	["aA", "sS", "dD", "fF", "gG", "hH", "jJ", "kK", "lL", ";:", "'\""],
	["zZ", "xX", "cC", "vV", "bB", "nN", "mM", ",<", ".>", "/?"],
];

/**
 * Control keys, each slot a letter to hold Ctrl with. One without a center
 * stops what is running, so a tap must not be able to send it.
 */
export const CONTROL_KEYS = [
	{ name: "stop", letters: ["", "c", "z", "d", ""] },
	{ name: "history", letters: ["r", "", "", "", ""] },
	{ name: "erase", letters: ["u", "w", "", "k", ""] },
	{ name: "ends", letters: ["a", "", "", "e", ""] },
	{ name: "detail", letters: ["o", "", "", "l", ""] },
] as const satisfies readonly { name: string; letters: FlickKey }[];

/** Phrases typed for the person to send. The ones without a key are commands, the same in every language. */
export const PHRASES = [
	{ key: "softKeyboard.phrases.continue" },
	{ key: "softKeyboard.phrases.yes" },
	{ key: "softKeyboard.phrases.test" },
	{ key: "softKeyboard.phrases.commit" },
	{ text: "git status" },
	{ text: "git diff" },
] as const;
