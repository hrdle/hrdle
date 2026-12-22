/**
 * Room for Hrdle's keyboard when it types into a field outside the panes:
 * the app is laid out above (or below) it, the way the system keyboard
 * shortens `--vh`, and the caret is scrolled into what is left.
 */

export interface Rect {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

/**
 * What a keyboard at `keyboard` takes from an area at `area`: the rows above
 * it when it sits in the lower half, the rows below it otherwise. Nothing
 * when it does not reach the area.
 */
export function roomFor(area: Rect, keyboard: Rect): { top: number; bottom: number } {
	const none = { top: 0, bottom: 0 };
	if (keyboard.right <= area.left || keyboard.left >= area.right) return none;
	if (keyboard.bottom <= area.top || keyboard.top >= area.bottom) return none;
	const below = keyboard.top > area.top + (area.bottom - area.top) / 2;
	return below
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
 * What a layer over the screen gives up for a keyboard reaching `part`, the
 * box in it that holds the field (a dialog rather than its backdrop): the
 * rows above or below the keyboard, as `roomFor`, unless `part` is taller
 * than they leave and fits in the width beside the keyboard, which then is
 * the room, so a dialog on a short screen keeps its height. Nothing when the
 * keyboard does not reach `part`.
 */
export function layerRoom(layer: Rect, part: Rect, keyboard: Rect): Room {
	const reached = roomFor(part, keyboard);
	if (!reached.top && !reached.bottom) return { top: 0, bottom: 0 };
	const rows = roomFor(layer, keyboard);
	const height = layer.bottom - layer.top - rows.top - rows.bottom;
	if (part.bottom - part.top <= height) return rows;
	const onRight = keyboard.left + (keyboard.right - keyboard.left) / 2 > layer.left + (layer.right - layer.left) / 2;
	const side = onRight ? { right: Math.ceil(layer.right - keyboard.left) } : { left: Math.ceil(keyboard.right - layer.left) };
	const width = layer.right - layer.left - (side.right ?? side.left ?? 0);
	return part.right - part.left <= width ? { top: 0, bottom: 0, ...side } : rows;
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
