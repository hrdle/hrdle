import { CTRL_ENTER_INPUT } from "../../../shared/types";

export interface Modifiers {
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
}

export const NO_MODIFIERS: Modifiers = { ctrl: false, alt: false, shift: false };

export type NamedKey =
	| "enter"
	| "tab"
	| "backspace"
	| "escape"
	| "space"
	| "up"
	| "down"
	| "left"
	| "right";

export type TerminalKey =
	| { char: string; shifted?: string }
	| { named: NamedKey };

const ARROW_FINAL: Partial<Record<NamedKey, string>> = {
	up: "A",
	down: "B",
	right: "C",
	left: "D",
};

/** The control code a character makes with Ctrl, as xterm sends it. */
export function controlCode(char: string): string | null {
	const c = char.toLowerCase();
	if (c >= "a" && c <= "z") return String.fromCharCode(c.charCodeAt(0) - 96);
	switch (c) {
		case "@":
		case "2":
		case " ":
			return "\x00";
		case "[":
		case "3":
			return "\x1b";
		case "\\":
		case "4":
			return "\x1c";
		case "]":
		case "5":
			return "\x1d";
		case "^":
		case "6":
			return "\x1e";
		case "_":
		case "-":
		case "/":
		case "7":
			return "\x1f";
		case "8":
		case "?":
			return "\x7f";
		default:
			return null;
	}
}

/**
 * The bytes a key sends to a terminal with the modifiers held, as xterm sends
 * them. Alt is an ESC in front; an arrow carries its modifiers in the CSI.
 */
export function keySequence(key: TerminalKey, mods: Modifiers): string {
	if ("char" in key) {
		const char = mods.shift ? (key.shifted ?? key.char.toUpperCase()) : key.char;
		const sent = mods.ctrl ? (controlCode(char) ?? char) : char;
		return mods.alt ? `\x1b${sent}` : sent;
	}
	const arrow = ARROW_FINAL[key.named];
	if (arrow) {
		const m = 1 + (mods.shift ? 1 : 0) + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
		return m === 1 ? `\x1b[${arrow}` : `\x1b[1;${m}${arrow}`;
	}
	const esc = mods.alt ? "\x1b" : "";
	switch (key.named) {
		case "enter":
			if (mods.ctrl) return CTRL_ENTER_INPUT;
			// Claude Code and most REPLs read a backslash before Enter as a line
			// continuation, which is what Shift+Enter means everywhere else.
			if (mods.shift) return "\\\r";
			return `${esc}\r`;
		case "tab":
			return mods.shift ? "\x1b[Z" : `${esc}\t`;
		case "backspace":
			return mods.ctrl ? `${esc}\x08` : `${esc}\x7f`;
		case "escape":
			return "\x1b";
		case "space":
			return mods.ctrl ? `${esc}\x00` : `${esc} `;
		default:
			return "";
	}
}
