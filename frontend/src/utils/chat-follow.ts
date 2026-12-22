/**
 * Whether the chat view follows new messages to the end.
 *
 * It follows until the reader moves up, and that is kept as a fact rather than
 * worked out from the position: a keyboard opening, a reply arriving and the
 * list library correcting its estimates all move the end away from the view,
 * and several of them can land between two scroll events.
 */

export interface ScrollGeometry {
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
}

/**
 * How far from the end still counts as the end for a card the reader opened:
 * the column's own space below the last message, and a line or two.
 */
export function bottomThreshold(bottomSpace: number): number {
	return bottomSpace + 48;
}

export function fromEnd(g: ScrollGeometry): number {
	return g.scrollHeight - g.scrollTop - g.clientHeight;
}

/** What a scroll event came from, as far as it can be told. */
export interface ScrollCause {
	/** The position is one the app or the list library wrote. */
	written: boolean;
	/** A finger, wheel, key or pointer is moving the list, or did a moment ago. */
	byHand: boolean;
	/** What the reader was reading is where it was in the view. */
	still?: boolean;
}

/**
 * Whether the reader scrolled the list from `before` to `now`. A move nothing
 * accounts for - not written, and no size changed - is theirs too: find in page
 * and a screen reader scroll with no input the list hears of. The browser does
 * as well, when something above grows, but so that nothing in view moves; it
 * can tell of it after the new height has been seen.
 */
export function movedByReader(before: ScrollGeometry, now: ScrollGeometry, { written, byHand, still }: ScrollCause): boolean {
	// The browser can send a second event for a move already heard of.
	if (written || now.scrollTop === before.scrollTop) return false;
	return byHand || (!still && before.scrollHeight === now.scrollHeight && before.clientHeight === now.clientHeight);
}

/** After the list scrolled from `before` to `now`. */
export function followAfterScroll(
	following: boolean,
	before: ScrollGeometry,
	now: ScrollGeometry,
	cause: ScrollCause,
	bottomSpace: number,
): boolean {
	// The browser's own clamping, when the view grows or the list shrinks, ends here.
	if (fromEnd(now) <= 1) return true;
	if (!movedByReader(before, now, cause)) return following;
	if (now.scrollTop < before.scrollTop - 1) return false;
	// The empty space below the last message need not be scrolled through.
	if (now.scrollTop > before.scrollTop && fromEnd(now) <= bottomSpace + 8) return true;
	return following;
}

/**
 * After the reader opened or closed a card. Content that now runs past the
 * edge means they are reading it, not waiting at the end.
 */
export function followAfterCard(following: boolean, now: ScrollGeometry, bottomSpace: number): boolean {
	return following && fromEnd(now) <= bottomThreshold(bottomSpace);
}

/**
 * Whether a video is playing in view. The reader is at the end of the list and
 * still must not be carried past what they are watching.
 */
export function watchingVideo(list: Element): boolean {
	const view = list.getBoundingClientRect();
	for (const video of list.querySelectorAll("video")) {
		if (video.paused || video.ended) continue;
		const box = video.getBoundingClientRect();
		if (box.bottom > view.top && box.top < view.bottom) return true;
	}
	return false;
}

/** Whether some of the list's text is selected, which stays so after the finger or the mouse lets go. */
export function selectingIn(list: Element, selection = document.getSelection()): boolean {
	return !!selection && !selection.isCollapsed && (list.contains(selection.anchorNode) || list.contains(selection.focusNode));
}

/** The rows to render with the ones that must stay rendered, in order. */
export function withKept(inRange: number[], kept: number[]): number[] {
	if (kept.length === 0) return inRange;
	return [...new Set([...inRange, ...kept])].sort((a, b) => a - b);
}
