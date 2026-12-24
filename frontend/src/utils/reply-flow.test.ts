import { describe, expect, test } from "bun:test";
import { type Band, bandsOf, flowDuration, frontAt, partAfter, saidSince } from "./reply-flow";

const box = (top: number, left: number, right: number, height = 20): Band => ({ top, bottom: top + height, left, right });

describe("how long a reply takes", () => {
	test("a line is quick and nothing is slow", () => {
		expect(flowDuration(1)).toBe(300);
		expect(flowDuration(5)).toBe(500);
		expect(flowDuration(1000)).toBe(1500);
	});
});

describe("lines", () => {
	test("boxes side by side are one line, boxes below are the next", () => {
		expect(bandsOf([box(30, 0, 50), box(0, 60, 90), box(2, 0, 40, 16)])).toEqual([
			{ top: 0, bottom: 20, left: 0, right: 90 },
			{ top: 30, bottom: 50, left: 0, right: 50 },
		]);
	});
});

describe("the front", () => {
	const bands = [box(0, 0, 100), box(20, 10, 110)];
	test("runs along one line and then the next", () => {
		expect(frontAt(bands, 0)).toEqual({ top: 0, bottom: 20, right: 0 });
		expect(frontAt(bands, 0.25)).toEqual({ top: 0, bottom: 20, right: 50 });
		expect(frontAt(bands, 0.75)).toEqual({ top: 20, bottom: 40, right: 60 });
		expect(frontAt(bands, 1)).toEqual({ top: 20, bottom: 40, right: 110 });
	});
	test("stays within the lines past either end", () => {
		expect(frontAt(bands, 2)).toEqual(frontAt(bands, 1));
		expect(frontAt(bands, -1)).toEqual(frontAt(bands, 0));
	});
});

test("lines measured again keep as much out, wherever they have moved to", () => {
	const before = [box(0, 0, 100), box(30, 0, 100)];
	const now = [box(0, 0, 100), box(330, 0, 100), box(360, 0, 200)];
	expect(frontAt(now, partAfter(0.5, before, now))).toEqual({ top: 0, bottom: 20, right: 100 });
	expect(partAfter(1, [box(0, 0, 300)], [box(0, 0, 100)])).toBe(1);
});

describe("what was said since", () => {
	const a = { id: "a", words: "one" };
	test("a new message, or more of the same one", () => {
		expect(saidSince(null, a, ["a"])).toBe(true);
		expect(saidSince(a, { id: "b", words: "one" }, ["a", "b"])).toBe(true);
		expect(saidSince(a, { id: "a", words: "one\n\ntwo" }, ["a"])).toBe(true);
	});
	test("nothing, when only something else arrived", () => {
		expect(saidSince(a, { ...a }, ["a", "tool"])).toBe(false);
		expect(saidSince(a, null, [])).toBe(false);
	});
	test("nothing, when the transcript was wound back to an older reply", () => {
		expect(saidSince({ id: "b", words: "two" }, a, ["a"])).toBe(false);
	});
	test("messages without an id are told apart by their words", () => {
		expect(saidSince({ words: "one" }, { words: "one" }, [undefined])).toBe(false);
		expect(saidSince({ words: "one" }, { words: "two" }, [undefined, undefined])).toBe(true);
	});
});
