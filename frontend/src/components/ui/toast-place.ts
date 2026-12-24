import type { Box } from "../../utils/keyboard-cover";

const GAP = 8;
/** Narrower than this a toast is a column of single words, and its buttons no longer fit. */
const MIN_WIDTH = 110;

export interface ToastSurroundings {
	/** Where the toast stands by itself. */
	own: Box;
	keyboard: Box | null;
	/** The header's row of controls. */
	header: Box | null;
	/** Stand as high as there is room for, to leave the most to the toasts after it. */
	pack?: boolean;
	/** The field being typed into. */
	field: Box | null;
	/** The toasts that were up before this one. */
	others: readonly Box[];
	screen: { width: number; height: number };
	/** How tall the toast is at a width, or null where its buttons do not fit. */
	heightAt: (width: number) => number | null;
}

export interface ToastPlace {
	left: number;
	top: number;
	width: number;
}

export const overlap = (a: Box, b: Box) =>
	Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
	Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

const boxOf = ({ left, top, width }: ToastPlace, height: number): Box => ({ left, top, right: left + width, bottom: top + height });

/**
 * Where a toast goes instead of its own place, or null where it stays: the
 * first place that covers neither the keyboard, the field being typed into,
 * the header nor another toast. Looked for above the keyboard, beside it,
 * then under it. Where there is none, it may cover the header, then the
 * field, then a toast, and the keyboard only if the screen leaves nothing else.
 */
export function placeToast({ own, keyboard, header, field, others, screen, heightAt, pack }: ToastSurroundings): ToastPlace | null {
	const inWay = (box: Box, boxes: readonly (Box | null)[]) => boxes.some((b) => b && overlap(box, b) > 0);
	// Its own place is one that is clear of the header by design.
	if (!inWay(own, [keyboard, field, ...others])) return null;

	const width = own.right - own.left;
	const height = own.bottom - own.top;
	const places: { place: ToastPlace; box: Box }[] = [];
	/** Every height in a column at which the toast touches something it has to clear, nearest to `from` first. */
	const column = (left: number, w: number, h: number, from: number, top: number, bottom: number) => {
		const edges = [header, field, ...others].flatMap((b) => (b ? [b.top - GAP - h, b.bottom + GAP] : []));
		const start = pack ? top : from;
		for (const y of [start, top, bottom - h, ...edges].sort((a, b) => Math.abs(a - start) - Math.abs(b - start))) {
			if (y < top || y + h > bottom) continue;
			const place = { left, top: y, width: w };
			places.push({ place, box: boxOf(place, h) });
		}
	};

	if (!keyboard) {
		column(own.left, width, height, own.top, GAP, screen.height - GAP);
	} else {
		// As far above it as from the bottom edge: the line being typed is there now.
		column(own.left, width, height, keyboard.top - (screen.height - own.bottom) - height, GAP, keyboard.top - GAP);
		const sides = [
			{ left: GAP, room: keyboard.left - 2 * GAP },
			{ left: keyboard.right + GAP, room: screen.width - keyboard.right - 2 * GAP },
		].sort((a, b) => b.room - a.room);
		for (const { left, room } of sides) {
			const w = Math.min(width, room);
			const h = w >= MIN_WIDTH ? heightAt(w) : null;
			if (h !== null) column(left, w, h, Math.min(own.top, screen.height - GAP - h), GAP, screen.height - GAP);
		}
		column(own.left, width, height, keyboard.bottom + GAP, keyboard.bottom + GAP, screen.height);
	}

	for (const avoid of [[keyboard, field, ...others, header], [keyboard, field, ...others], [keyboard, ...others], [keyboard]]) {
		const found = places.find((p) => !inWay(p.box, avoid));
		if (found) return found.place;
	}
	if (!keyboard) return null;
	const above = keyboard.top >= screen.height - keyboard.bottom;
	return { left: own.left, width, top: above ? GAP : Math.max(GAP, screen.height - GAP - height) };
}
