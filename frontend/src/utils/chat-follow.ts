/**
 * Whether the chat view follows new messages to the end.
 *
 * It follows only while the reader is at the live edge. Being at the edge is
 * read off the scroll geometry, so it has to be read again whenever the
 * geometry changes - not only when the list scrolls. A tool card the reader
 * opens near the end grows the list below them without a scroll event, and a
 * verdict left over from before it would carry the next message's follow
 * straight past the output they opened it to read.
 */

export interface ScrollGeometry {
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
}

export interface EdgeState {
	/** The reader left the edge on purpose; only reaching the very end clears it. */
	leftEdge: boolean;
	/** New messages scroll into view. */
	atBottom: boolean;
}

/**
 * How far from the end still counts as the end. Following aligns the last
 * message to the viewport's edge and leaves the column's own bottom space
 * unscrolled below it, so the space itself has to count as "at the end".
 */
export function bottomThreshold(bottomSpace: number): number {
	return bottomSpace + 48;
}

function fromEnd(g: ScrollGeometry): number {
	return g.scrollHeight - g.scrollTop - g.clientHeight;
}

function settle(
	leftEdge: boolean,
	g: ScrollGeometry,
	bottomSpace: number,
): EdgeState {
	return {
		leftEdge,
		atBottom: !leftEdge && fromEnd(g) <= bottomThreshold(bottomSpace),
	};
}

/**
 * After the list scrolled. A move up by the reader's own hand leaves the edge
 * however close to it they still are: the threshold is for where a
 * programmatic follow lands, not for what a finger meant.
 */
export function afterScroll(
	state: EdgeState,
	g: ScrollGeometry,
	movedUpByHand: boolean,
	bottomSpace: number,
): EdgeState {
	let leftEdge = state.leftEdge;
	if (movedUpByHand) leftEdge = true;
	else if (fromEnd(g) <= bottomSpace + 8) leftEdge = false;
	return settle(leftEdge, g, bottomSpace);
}

/**
 * After the list changed size because of something the reader did in it
 * (opened or closed a card). Content that now runs past the edge means they
 * are reading it, not waiting at the end; content that shrank back is left to
 * the scroll event its clamping fires.
 */
export function afterReaderResize(
	state: EdgeState,
	g: ScrollGeometry,
	bottomSpace: number,
): EdgeState {
	const leftEdge =
		state.leftEdge || fromEnd(g) > bottomThreshold(bottomSpace);
	return settle(leftEdge, g, bottomSpace);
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

/** The rows to render with the ones that must stay rendered, in order. */
export function withKept(inRange: number[], kept: number[]): number[] {
	if (kept.length === 0) return inRange;
	return [...new Set([...inRange, ...kept])].sort((a, b) => a - b);
}
