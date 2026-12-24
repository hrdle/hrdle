/**
 * Room for Hrdle's keyboard when it types into a field outside the panes:
 * what sits over the keyboard is laid out clear of it (the whole app only
 * when the keyboard spans the screen, the way the system keyboard shortens
 * `--vh`), and the caret is scrolled into what is left.
 */

export interface Rect {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

export type Edge = "top" | "bottom";

/**
 * What a keyboard at `keyboard`, put at the screen's `edge`, takes from an
 * area at `area`: the rows from its top down when it is at the bottom, from
 * its bottom up when at the top. Nothing when it does not reach the area.
 * The edge is the keyboard's, not guessed from where it falls in the area: a
 * band along the bottom of the screen has a keyboard at the bottom reaching
 * past its middle.
 */
export function roomFor(area: Rect, keyboard: Rect, edge: Edge): { top: number; bottom: number } {
	const none = { top: 0, bottom: 0 };
	if (keyboard.right <= area.left || keyboard.left >= area.right) return none;
	if (keyboard.bottom <= area.top || keyboard.top >= area.bottom) return none;
	return edge === "bottom"
		? { top: 0, bottom: Math.ceil(area.bottom - keyboard.top) }
		: { top: Math.ceil(keyboard.bottom - area.top), bottom: 0 };
}

export interface Room {
	top: number;
	bottom: number;
	left?: number;
	right?: number;
}

/**
 * The least a page (a part as large as its layer, which lays itself out in
 * whatever it is given) needs to be any use beside or above a keyboard: on
 * a phone held sideways an editor above the keyboard was left no line of text.
 */
const PAGE_MIN_WIDTH = 320;
const PAGE_MIN_HEIGHT = 280;

/**
 * What a layer over the screen gives up for a keyboard reaching `part`, the
 * box in it that holds the field (a dialog rather than its backdrop, or the
 * band itself along an edge): the rows above or below the keyboard while the
 * screen has the height `part` needs there, else the width beside the
 * keyboard while it has the width, so a dialog on a short screen keeps its
 * height; with neither, the larger of the two. Nothing when the keyboard does
 * not reach `part`.
 */
export function layerRoom(screen: Rect, layer: Rect, part: Rect, keyboard: Rect, edge: Edge): Room {
	const reached = roomFor(part, keyboard, edge);
	if (!reached.top && !reached.bottom) return { top: 0, bottom: 0 };
	const width = part.right - part.left;
	const height = part.bottom - part.top;
	const needWidth = width >= layer.right - layer.left - 2 ? Math.min(width, PAGE_MIN_WIDTH) : width;
	const needHeight = height >= layer.bottom - layer.top - 2 ? Math.min(height, PAGE_MIN_HEIGHT) : height;
	const rows = roomFor(layer, keyboard, edge);
	const tall = edge === "bottom" ? keyboard.top - screen.top : screen.bottom - keyboard.bottom;
	const onRight = keyboard.left + keyboard.right > screen.left + screen.right;
	const wide = onRight ? keyboard.left - screen.left : screen.right - keyboard.right;
	const beside = besideRoom(screen, layer, keyboard);
	if (needHeight <= tall) return rows;
	if (needWidth <= wide) return beside;
	return tall * (screen.right - screen.left) >= wide * (screen.bottom - screen.top) ? rows : beside;
}

/** The width a layer gives up to stand beside the keyboard, on the side with more of the screen. */
export function besideRoom(screen: Rect, layer: Rect, keyboard: Rect): Room {
	const onRight = keyboard.left + keyboard.right > screen.left + screen.right;
	return onRight
		? { top: 0, bottom: 0, right: Math.max(0, Math.ceil(layer.right - keyboard.left)) }
		: { top: 0, bottom: 0, left: Math.max(0, Math.ceil(keyboard.right - layer.left)) };
}

/**
 * `#root` takes the room: everything in it, a dialog's backdrop included
 * (`#root`'s transform is what a `position: fixed` child is laid out
 * against), is drawn clear of the keyboard. The system keyboard and this
 * one are never up together, so the two never add up.
 */
export function setRootRoom(room: { top: number; bottom: number }) {
	const style = document.documentElement.style;
	style.setProperty("--kb-room-top", `${room.top}px`);
	style.setProperty("--kb-room-bottom", `${room.bottom}px`);
}

export function clearRootRoom() {
	const style = document.documentElement.style;
	style.removeProperty("--kb-room-top");
	style.removeProperty("--kb-room-bottom");
}

/**
 * One part of the screen takes the room instead of the whole app: `el` is
 * padded by it, so what it holds is laid out clear of the keyboard while its
 * own box, and everything beside it, stays where it is. Returns the undo.
 */
export function padBy(el: HTMLElement, room: Room): () => void {
	if (!room.top && !room.bottom && !room.left && !room.right) return () => {};
	const s = el.style;
	const was = { top: s.paddingTop, bottom: s.paddingBottom, left: s.paddingLeft, right: s.paddingRight, bg: s.backgroundColor };
	if (room.top) s.paddingTop = `${room.top}px`;
	if (room.bottom) s.paddingBottom = `${room.bottom}px`;
	if (room.left) s.paddingLeft = `${room.left}px`;
	if (room.right) s.paddingRight = `${room.right}px`;
	// A part that draws nothing itself would show what is behind it there.
	if (getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)") el.style.backgroundColor = "var(--color-th-bg)";
	return () => {
		s.paddingTop = was.top;
		s.paddingBottom = was.bottom;
		s.paddingLeft = was.left;
		s.paddingRight = was.right;
		s.backgroundColor = was.bg;
	};
}

/**
 * Where the caret of a text area is, as the browser would lay its text out:
 * a copy of the text up to the caret in a box styled as the field.
 */
function caretRect(field: HTMLTextAreaElement): { top: number; bottom: number } {
	const box = field.getBoundingClientRect();
	const style = getComputedStyle(field);
	const copy = document.createElement("div");
	for (const prop of [
		"boxSizing",
		"width",
		"paddingTop",
		"paddingRight",
		"paddingBottom",
		"paddingLeft",
		"borderTopWidth",
		"borderRightWidth",
		"borderBottomWidth",
		"borderLeftWidth",
		"fontFamily",
		"fontSize",
		"fontWeight",
		"lineHeight",
		"letterSpacing",
		"tabSize",
		"textIndent",
		"wordBreak",
		"overflowWrap",
	] as const) {
		copy.style[prop] = style[prop];
	}
	copy.style.position = "fixed";
	copy.style.visibility = "hidden";
	copy.style.top = "0";
	copy.style.left = "-10000px";
	copy.style.whiteSpace = style.whiteSpace === "nowrap" ? "pre" : "pre-wrap";
	copy.textContent = field.value.slice(0, field.selectionEnd ?? field.value.length);
	const mark = document.createElement("span");
	mark.textContent = "\u200b";
	copy.appendChild(mark);
	document.body.appendChild(copy);
	const top = box.top + mark.offsetTop - field.scrollTop;
	const height = mark.offsetHeight || Number.parseFloat(style.lineHeight) || 16;
	copy.remove();
	return { top, bottom: top + height };
}

/** Scrolls a text area's own text until its caret is in view, as typing in it does. */
export function revealInField(field: HTMLTextAreaElement) {
	const caret = caretRect(field);
	const box = field.getBoundingClientRect();
	if (caret.bottom > box.bottom) field.scrollTop += caret.bottom - box.bottom;
	else if (caret.top < box.top) field.scrollTop -= box.top - caret.top;
}

/**
 * Scrolls what holds the field until its caret (a text field: the field
 * itself) is inside every scrolling box around it, as the browser does
 * for the system keyboard.
 */
export function revealCaret(field: HTMLInputElement | HTMLTextAreaElement) {
	const margin = 8;
	let { top, bottom } = field instanceof HTMLTextAreaElement ? caretRect(field) : field.getBoundingClientRect();
	for (let p = field.parentElement; p && p !== document.body; p = p.parentElement) {
		if (p.scrollHeight <= p.clientHeight) continue;
		if (!/(auto|scroll)/.test(getComputedStyle(p).overflowY)) continue;
		const r = p.getBoundingClientRect();
		const was = p.scrollTop;
		if (bottom > r.bottom - margin) p.scrollTop += bottom - (r.bottom - margin);
		else if (top < r.top + margin) p.scrollTop -= r.top + margin - top;
		const moved = p.scrollTop - was;
		top -= moved;
		bottom -= moved;
	}
}
