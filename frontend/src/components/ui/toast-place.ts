import type { Box } from "../../utils/keyboard-cover";

/** Between a toast and the keyboard's edge, and the least it keeps from the screen's. */
const GAP = 8;
/** Narrower than this beside the keyboard, a toast is a column of single words. */
const MIN_BESIDE = 240;

/** Where a toast goes instead of its own place, in px of the viewport. */
export type ToastPlace = { top: number } | { left: number; width: number };

/**
 * Where a toast that would stand at `own` goes while the keyboard is at
 * `keyboard`, or null where it stays. It keeps to its column if it can: above
 * the keyboard as far as it stood from the bottom edge, since the composer or
 * the bar it was clear of is there now, or under a keyboard at the top. Where
 * neither has the height (a phone held sideways) it goes beside it, and only
 * then close above it, over the header.
 */
export function placeToast(own: Box, keyboard: Box | null, screen: { width: number; height: number }): ToastPlace | null {
	if (!keyboard) return null;
	const clear =
		own.right <= keyboard.left || own.left >= keyboard.right || own.bottom <= keyboard.top || own.top >= keyboard.bottom;
	if (clear) return null;
	const height = own.bottom - own.top;
	const lifted = keyboard.top - (screen.height - own.bottom) - height;
	if (lifted >= GAP) return { top: lifted };
	const under = keyboard.bottom + GAP;
	if (under + height <= screen.height) return { top: under };
	const before = keyboard.left - 2 * GAP;
	const after = screen.width - keyboard.right - 2 * GAP;
	const width = Math.min(Math.max(before, after), own.right - own.left);
	if (width >= MIN_BESIDE) return { left: before >= after ? keyboard.left - GAP - width : keyboard.right + GAP, width };
	return { top: Math.max(GAP, keyboard.top - GAP - height) };
}
