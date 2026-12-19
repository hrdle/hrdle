import type { NamedKey } from "./terminal-keys";

export type Modifier = "ctrl" | "alt" | "shift";

export interface QwertyKey {
	id: string;
	/** What the key shows; a character key shows its character. */
	label?: string;
	char?: string;
	/** The character with Shift, shown small in the corner. */
	shifted?: string;
	named?: NamedKey;
	modifier?: Modifier;
	/** Width against a letter key. */
	width?: number;
	/** Goes on firing while held. */
	repeat?: boolean;
}

const chars = (row: string, shifted = ""): QwertyKey[] =>
	[...row].map((char, i) => ({
		id: char,
		char,
		...(shifted[i] && shifted[i] !== " " ? { shifted: shifted[i] } : {}),
	}));

/** A US layout with the keys a terminal needs where a laptop has them. */
export const QWERTY_ROWS: QwertyKey[][] = [
	[
		...chars("`1234567890-=", "~!@#$%^&*()_+"),
		{ id: "backspace", label: "⌫", named: "backspace", width: 1.6, repeat: true },
	],
	[
		{ id: "tab", label: "Tab", named: "tab", width: 1.4 },
		...chars("qwertyuiop[]\\", "          {}|"),
	],
	[
		{ id: "ctrl", label: "Ctrl", modifier: "ctrl", width: 1.7 },
		...chars("asdfghjkl;'", "         :\""),
		{ id: "enter", label: "↵", named: "enter", width: 1.9 },
	],
	[
		{ id: "shift-left", label: "⇧", modifier: "shift", width: 2.2 },
		...chars("zxcvbnm,./", "       <>?"),
		{ id: "up", label: "↑", named: "up", repeat: true },
		{ id: "shift-right", label: "⇧", modifier: "shift", width: 1.2 },
	],
	[
		{ id: "escape", label: "Esc", named: "escape", width: 1.3 },
		{ id: "alt", label: "Alt", modifier: "alt", width: 1.2 },
		{ id: "space", label: "", named: "space", width: 7, repeat: true },
		{ id: "left", label: "←", named: "left", repeat: true },
		{ id: "down", label: "↓", named: "down", repeat: true },
		{ id: "right", label: "→", named: "right", repeat: true },
	],
];
