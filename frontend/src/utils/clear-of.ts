import type { Box } from "./keyboard-cover";

/**
 * Where to put something of this size so that `obstacle` neither hides it nor
 * is hidden by it: as near above, below, left or right as fits on the screen,
 * in that order, or where it was when nowhere does.
 */
export function clearOf(
	want: { left: number; top: number; width: number; height: number },
	obstacle: Box,
	screen: { width: number; height: number },
	gap: number,
): { left: number; top: number } {
	const { left, top, width, height } = want;
	const apart =
		left + width <= obstacle.left || left >= obstacle.right || top + height <= obstacle.top || top >= obstacle.bottom;
	if (apart) return { left, top };
	const above = obstacle.top - gap - height;
	if (above >= 0) return { left, top: above };
	const below = obstacle.bottom + gap;
	if (below + height <= screen.height) return { left, top: below };
	const before = obstacle.left - gap - width;
	if (before >= 0) return { left: before, top };
	const after = obstacle.right + gap;
	if (after + width <= screen.width) return { left: after, top };
	return { left, top };
}
