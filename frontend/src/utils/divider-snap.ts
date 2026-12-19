/**
 * Where a dragged divider lands.
 *
 * While the finger moves, the position snaps to a third, a half or two thirds
 * of the split when it comes within `SNAP_PX` of one: those are the splits
 * people actually want, and hitting one by eye on a touch screen takes several
 * tries. On release it is rounded to a whole cell, so the pane before it ends
 * on a character boundary instead of a sliver of an unused column.
 */

export const SNAP_FRACTIONS = [1 / 3, 1 / 2, 2 / 3] as const;
export const SNAP_PX = 10;

/** `pos` and `length` in px along the split; the snapped position. */
export function snapToFractions(pos: number, length: number, threshold = SNAP_PX): number {
	if (length <= 0) return pos;
	for (const f of SNAP_FRACTIONS) {
		const at = f * length;
		if (Math.abs(pos - at) < threshold) return at;
	}
	return pos;
}

/**
 * Round `pos` (px from the start of the split) so the space before it, less
 * `inset` (a pane's own chrome along this axis: the header strip above a
 * terminal), is a whole number of cells.
 */
export function alignToCells(pos: number, cell: number, inset = 0): number {
	if (!(cell > 0)) return pos;
	const cells = Math.max(1, Math.round((pos - inset) / cell));
	return cells * cell + inset;
}
