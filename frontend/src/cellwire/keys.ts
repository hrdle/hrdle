/**
 * A key press as the bytes xterm.js sent for it, so a pane sees the same
 * input whichever renderer is on. Cursor keys are always in normal mode:
 * the page never learns DECCKM, and xterm.js on this page never did either.
 *
 * Returns null for a printable key with no modifier, which the caller sends
 * as itself, and for what is not the terminal's at all.
 */

const CURSOR: Record<string, string> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" };
const TILDE: Record<string, number> = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
const SS3: Record<string, string> = { F1: "P", F2: "Q", F3: "R", F4: "S" };

function modifier(e: KeyboardEvent): number {
	return (e.shiftKey ? 1 : 0) | (e.altKey ? 2 : 0) | (e.ctrlKey ? 4 : 0) | (e.metaKey ? 8 : 0);
}

const CTRL_DIGIT: Record<string, string> = { "2": "\x00", "3": "\x1b", "4": "\x1c", "5": "\x1d", "6": "\x1e", "7": "\x1f", "8": "\x7f" };
const CTRL_PUNCT: Record<string, string> = { "@": "\x00", " ": "\x00", "[": "\x1b", "\\": "\x1c", "]": "\x1d", "^": "\x1e", _: "\x1f", "/": "\x1f", "?": "\x7f" };

export function encodeKey(e: KeyboardEvent, isMac: boolean): string | null {
	const mod = modifier(e);
	const key = e.key;
	if (key in CURSOR) {
		const c = CURSOR[key];
		return mod ? `\x1b[1;${mod + 1}${c}` : `\x1b[${c}`;
	}
	if (key in TILDE) {
		const n = TILDE[key];
		return mod ? `\x1b[${n};${mod + 1}~` : `\x1b[${n}~`;
	}
	if (key in SS3) return mod ? `\x1b[1;${mod + 1}${SS3[key]}` : `\x1bO${SS3[key]}`;
	switch (key) {
		case "Enter":
			return e.altKey ? "\x1b\r" : "\r";
		case "Backspace":
			if (e.ctrlKey) return "\x08";
			return e.altKey ? "\x1b\x7f" : "\x7f";
		case "Tab":
			if (e.shiftKey) return "\x1b[Z";
			return e.altKey ? "\x1b\t" : "\t";
		case "Escape":
			return e.altKey ? "\x1b\x1b" : "\x1b";
	}
	// Command is the browser's and the app's, never the pane's.
	if (e.metaKey) return null;
	if (key.length !== 1) return null;
	if (e.ctrlKey && !e.altKey) {
		const lower = key.toLowerCase();
		if (lower >= "a" && lower <= "z") return String.fromCharCode(lower.charCodeAt(0) - 96);
		if (key in CTRL_DIGIT) return CTRL_DIGIT[key];
		if (key in CTRL_PUNCT) return CTRL_PUNCT[key];
		return null;
	}
	// Option composes characters on a Mac, as xterm.js left it.
	if (e.altKey && !e.ctrlKey && !isMac) return `\x1b${key}`;
	return null;
}
