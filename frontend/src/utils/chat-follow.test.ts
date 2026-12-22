import { describe, expect, it } from "bun:test";
import { bottomThreshold, followAfterCard, followAfterScroll, movedByReader, selectingIn, watchingVideo, withKept } from "./chat-follow";

const SPACE = 128;

/** The list scrolled so that `fromEnd` pixels remain below the view. */
function at(scrollHeight: number, fromEnd: number, clientHeight = 600) {
	return { scrollHeight, clientHeight, scrollTop: scrollHeight - clientHeight - fromEnd };
}

const hand = { written: false, byHand: true };
const none = { written: false, byHand: false };
const app = { written: true, byHand: false };

describe("followAfterScroll", () => {
	it("goes on following when the view shrank and the list grew before the event came", () => {
		// Recorded on a tablet: a keyboard opened and a reply arrived.
		const before = { scrollTop: 3139, scrollHeight: 4046, clientHeight: 907 };
		expect(followAfterScroll(true, before, { scrollTop: 2858, scrollHeight: 4046, clientHeight: 625 }, none, SPACE)).toBe(true);
		expect(followAfterScroll(true, before, { scrollTop: 3421, scrollHeight: 6886, clientHeight: 625 }, app, SPACE)).toBe(true);
	});

	it("goes on following whatever position the app or the library wrote", () => {
		expect(followAfterScroll(true, at(3000, 0), at(3000, 500), app, SPACE)).toBe(true);
	});

	it("stops on a move up by hand, however small, also while the list grows", () => {
		expect(followAfterScroll(true, at(3000, 0), at(3000, 40), hand, SPACE)).toBe(false);
		expect(followAfterScroll(true, at(3000, 0), at(3200, 240), hand, SPACE)).toBe(false);
	});

	it("stops on a move up nothing else accounts for, as find in page makes", () => {
		expect(followAfterScroll(true, at(3000, 0), at(3000, 900), none, SPACE)).toBe(false);
	});

	it("does not take the browser clamping the position for a move up", () => {
		expect(followAfterScroll(true, at(3000, 0, 300), at(3000, 0, 600), hand, SPACE)).toBe(true);
	});

	it("follows again once the reader comes down into the space below the last message", () => {
		expect(followAfterScroll(false, at(3000, 400), at(3000, SPACE + 30), hand, SPACE)).toBe(false);
		expect(followAfterScroll(false, at(3000, 400), at(3000, SPACE), hand, SPACE)).toBe(true);
	});

	it("does not bring back a reader above the end because sizes changed", () => {
		expect(followAfterScroll(false, at(3000, 400), at(2700, 100), none, SPACE)).toBe(false);
		expect(followAfterScroll(false, at(3000, 400), at(3000, 100), app, SPACE)).toBe(false);
	});
});

describe("movedByReader", () => {
	it("is not a second event for a position already heard of", () => {
		expect(movedByReader(at(3000, 400), at(3000, 400), none)).toBe(false);
		expect(movedByReader(at(3000, 400), at(3000, 400), hand)).toBe(false);
	});

	it("is not a move that came with a change of size and no hand", () => {
		expect(movedByReader(at(3000, 400), at(3400, 400), none)).toBe(false);
		expect(movedByReader(at(3000, 400), at(3400, 400), hand)).toBe(true);
	});

	it("is not a move that left what is being read where it was, unless by hand", () => {
		// Recorded on a tablet: a picture above loaded, and the browser moved the
		// list to make up for it after the new height had been seen.
		const before = { scrollTop: 8265, scrollHeight: 13339, clientHeight: 600 };
		const now = { ...before, scrollTop: 8665 };
		expect(movedByReader(before, now, { ...none, still: true })).toBe(false);
		expect(movedByReader(before, now, none)).toBe(true);
		expect(movedByReader(before, now, { ...hand, still: true })).toBe(true);
	});
});

describe("followAfterCard", () => {
	it("stops when a card opened near the end runs past the edge", () => {
		// Measured on a Codex pane at 390x844: the opened card left 310px below.
		expect(followAfterCard(true, at(6281, 310), SPACE)).toBe(false);
	});

	it("goes on when the opened card still ends within the bottom space", () => {
		expect(followAfterCard(true, at(2982, bottomThreshold(SPACE)), SPACE)).toBe(true);
	});

	it("does not bring back a reader who had left the end", () => {
		expect(followAfterCard(false, at(3000, 0), SPACE)).toBe(false);
	});
});

describe("what a started video keeps", () => {
	const list = (videos: { paused?: boolean; ended?: boolean; top: number; bottom: number }[]) =>
		({
			getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
			querySelectorAll: () =>
				videos.map((v) => ({
					paused: v.paused ?? false,
					ended: v.ended ?? false,
					getBoundingClientRect: () => ({ top: v.top, bottom: v.bottom }),
				})),
		}) as unknown as Element;

	it("the list does not follow while one plays in view", () => {
		expect(watchingVideo(list([{ top: 200, bottom: 400 }]))).toBe(true);
		expect(watchingVideo(list([{ top: 450, bottom: 700 }]))).toBe(true);
	});

	it("it follows past one that is paused, over, or out of view", () => {
		expect(watchingVideo(list([]))).toBe(false);
		expect(watchingVideo(list([{ top: 200, bottom: 400, paused: true }]))).toBe(false);
		expect(watchingVideo(list([{ top: 200, bottom: 400, ended: true }]))).toBe(false);
		expect(watchingVideo(list([{ top: -300, bottom: 90 }]))).toBe(false);
	});

	it("its row stays in the rendered set, in order and once", () => {
		expect(withKept([10, 11, 12], [])).toEqual([10, 11, 12]);
		expect(withKept([10, 11, 12], [2, 11, 30])).toEqual([2, 10, 11, 12, 30]);
	});
});

describe("selecting text", () => {
	const inside = {} as Node;
	const list = { contains: (node: Node | null) => node === inside } as unknown as Element;
	const selection = (isCollapsed: boolean, anchorNode: Node | null, focusNode: Node | null) =>
		({ isCollapsed, anchorNode, focusNode }) as Selection;

	it("is some of the list's text selected, from either end", () => {
		expect(selectingIn(list, selection(false, inside, inside))).toBe(true);
		expect(selectingIn(list, selection(false, {} as Node, inside))).toBe(true);
	});

	it("is not a caret, nor a selection elsewhere", () => {
		expect(selectingIn(list, selection(true, inside, inside))).toBe(false);
		expect(selectingIn(list, selection(false, {} as Node, null))).toBe(false);
		expect(selectingIn(list, null)).toBe(false);
	});
});
