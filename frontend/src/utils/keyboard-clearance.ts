import type { PaneFit } from "../../../shared/types";
import type { Box } from "./keyboard-cover";

export interface Insets {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

/**
 * What a chat drawn in `area` stays clear of the keyboard by: it keeps the
 * part on `side`, the side the server left the pane's terminal, so the chat
 * and the terminal behind it give way the same way. Null when the keyboard
 * does not reach it. Until the server has said, it keeps the largest part.
 * `head` is the strip drawn above the area, which goes with the chat when
 * the chat is kept below the keyboard.
 */
export function chatClearance(area: Box, keyboard: Box, fitSide: PaneFit["side"] | undefined, head = 0): Insets | null {
	if (keyboard.right <= area.left || keyboard.left >= area.right) return null;
	if (keyboard.bottom <= area.top - head || keyboard.top >= area.bottom) return null;
	const side = fitSide ?? largestSide(area, keyboard, head);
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

function largestSide(area: Box, keyboard: Box, head: number): PaneFit["side"] {
	const width = area.right - area.left;
	const height = area.bottom - area.top;
	const parts: [PaneFit["side"], number][] = [
		["top", (keyboard.top - area.top) * width],
		["bottom", (area.bottom - keyboard.bottom - head) * width],
		["left", (keyboard.left - area.left) * height],
		["right", (area.right - keyboard.right) * height],
	];
	return parts.reduce((best, part) => (part[1] > best[1] ? part : best))[0];
}
