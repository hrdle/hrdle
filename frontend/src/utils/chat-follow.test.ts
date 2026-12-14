import { describe, expect, it } from "bun:test";
import {
	type EdgeState,
	afterReaderResize,
	afterScroll,
	bottomThreshold,
} from "./chat-follow";

const SPACE = 128;
const VIEW = 600;
const following: EdgeState = { leftEdge: false, atBottom: true };

/** The list scrolled so that `fromEnd` pixels remain below the viewport. */
function at(scrollHeight: number, fromEnd: number) {
	return { scrollHeight, clientHeight: VIEW, scrollTop: scrollHeight - VIEW - fromEnd };
}

describe("afterReaderResize", () => {
	it("stops following when a card opened near the end runs past the edge", () => {
		// Measured on a Codex pane at 390x844: the opened card left 310px below.
		const next = afterReaderResize(following, at(6281, 310), SPACE);
		expect(next).toEqual({ leftEdge: true, atBottom: false });
	});

	it("keeps following when the opened card still ends within the bottom space", () => {
		const next = afterReaderResize(following, at(2982, 148), SPACE);
		expect(next).toEqual(following);
	});

	it("does not bring back a reader who had already left the edge", () => {
		const away: EdgeState = { leftEdge: true, atBottom: false };
		expect(afterReaderResize(away, at(3000, 0), SPACE)).toEqual(away);
	});
});

describe("afterScroll", () => {
	it("leaves the edge on a move up by hand, however small", () => {
		const next = afterScroll(following, at(3000, 40), true, SPACE);
		expect(next).toEqual({ leftEdge: true, atBottom: false });
	});

	it("counts the bottom space as the end for a programmatic follow", () => {
		const next = afterScroll(following, at(3000, bottomThreshold(SPACE)), false, SPACE);
		expect(next.atBottom).toBe(true);
	});

	it("stops following once scrolled beyond the threshold", () => {
		const next = afterScroll(following, at(3000, bottomThreshold(SPACE) + 1), false, SPACE);
		expect(next.atBottom).toBe(false);
	});

	it("follows again only once the reader reaches the very end", () => {
		const away: EdgeState = { leftEdge: true, atBottom: false };
		// Within the threshold, but short of the empty space below the last message.
		expect(afterScroll(away, at(3000, SPACE + 30), false, SPACE).atBottom).toBe(false);
		expect(afterScroll(away, at(3000, SPACE), false, SPACE)).toEqual(following);
	});
});
