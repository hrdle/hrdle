import type { Box } from "./keyboard-cover";

type Side = "top" | "bottom" | "left" | "right";

export interface Insets {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

/**
 * What a chat drawn in `area` stays clear of the keyboard by: it keeps the
 * largest part beside it, read from where the keyboard is now (its pane is
 * not in the cover, so no answer from the server is waited for). Null when
 * the keyboard does not reach it. `head` is the strip drawn above the area,
 * which goes with the chat when the chat is kept below the keyboard.
 */
export function chatClearance(area: Box, keyboard: Box, head = 0): Insets | null {
	if (keyboard.right <= area.left || keyboard.left >= area.right) return null;
	if (keyboard.bottom <= area.top - head || keyboard.top >= area.bottom) return null;
	const side = largestSide(area, keyboard, head);
	const at = (n: number) => Math.max(0, Math.ceil(n));
	switch (side) {
		case "top":
			return { top: 0, right: 0, bottom: at(area.bottom - keyboard.top), left: 0 };
		case "bottom":
			return { top: at(keyboard.bottom - area.top + head), right: 0, bottom: 0, left: 0 };
		case "left":
			return { top: 0, right: at(area.right - keyboard.left), bottom: 0, left: 0 };
		case "right":
			return { top: 0, right: 0, bottom: 0, left: at(keyboard.right - area.left) };
	}
}

/**
 * The least a part must leave the chat to be any use: its field (about 100px
 * with its row of buttons) and some of the conversation; a field narrower
 * than this cannot show a word being typed.
 */
const CHAT_MIN_HEIGHT = 160;
const CHAT_MIN_WIDTH = 200;

function largestSide(area: Box, keyboard: Box, head: number): Side {
	const width = area.right - area.left;
	const height = area.bottom - area.top;
	const above = keyboard.top - area.top;
	const below = area.bottom - keyboard.bottom - head;
	const left = keyboard.left - area.left;
	const right = area.right - keyboard.right;
	const parts: [Side, number, boolean][] = [
		["top", above * width, above >= CHAT_MIN_HEIGHT],
		["bottom", below * width, below >= CHAT_MIN_HEIGHT],
		["left", left * height, left >= CHAT_MIN_WIDTH],
		["right", right * height, right >= CHAT_MIN_WIDTH],
	];
	// Largest of the parts that hold the chat, else of them all: with none,
	// the most room still shows the most.
	const usable = parts.filter((p) => p[2]);
	return (usable.length ? usable : parts).reduce((best, part) => (part[1] > best[1] ? part : best))[0];
}
