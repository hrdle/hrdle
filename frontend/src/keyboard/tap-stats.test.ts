import { beforeEach, describe, expect, test } from "bun:test";
import { type Box, merge, summarize, type Tap, TapRecorder, type TapStats } from "./tap-stats";

/** Keys 80 by 50 in a row. */
const box = (id: string): Box => {
	const left = "abcd".indexOf(id) * 80;
	return { id, left, right: left + 80, top: 0, bottom: 50 };
};
const tap = (x: number, given: string, drawn = given): Tap => ({ group: "kana/off", x, y: 25, drawn: box(drawn), given: box(given) });

let all: TapStats;
let recorder: TapRecorder;
beforeEach(() => {
	all = {};
	recorder = new TapRecorder((s) => {
		all = merge(all, s);
	});
});
const type = (t: Tap, slot = 0, at = 0) => {
	recorder.pressed(t);
	recorder.released(slot, at);
};
/** `first` typed, deleted and typed again as `second`. */
const retype = (first: Tap, second: Tap, slots = [0, 0], after = 100) => {
	type(first, slots[0]);
	recorder.deleted(0);
	type(second, slots[1], after);
	recorder.other();
	return all["kana/off"];
};

describe("why a press was put right", () => {
	test("a slip to the key beside, counted for the key meant", () => {
		const { fixes, taps } = retype(tap(82, "b"), tap(40, "a"));
		expect(fixes).toEqual({ "slip|b|a": { n: 1, x: 42, y: 0, xx: 42 * 42, yy: 0 } });
		expect(taps.a.n).toBe(2);
		expect(taps.b).toBeUndefined();
	});

	test("the same key flicked another way", () => {
		expect(Object.keys(retype(tap(40, "a"), tap(40, "a"), [1, 2]).fixes)).toEqual(["flick|a|1>2"]);
	});

	test("a guess that took the press from the key meant", () => {
		const g = retype(tap(78, "b", "a"), tap(70, "a"));
		expect(Object.keys(g.fixes)).toEqual(["guess|b|a"]);
		expect(g.redirected).toBe(1);
	});

	test("a key far from it is a change of mind, and the press was for its own", () => {
		const { fixes, taps } = retype(tap(20, "a"), tap(280, "d"));
		expect(Object.keys(fixes)).toEqual(["other|a|d"]);
		expect(taps.a.n).toBe(1);
	});
});

describe("nothing is put right", () => {
	test("by the same typed again, a pause, a second deletion or another key between", () => {
		expect(retype(tap(40, "a"), tap(40, "a")).fixes).toEqual({});
		expect(retype(tap(82, "b"), tap(40, "a"), [0, 0], 6000).fixes).toEqual({});
		for (const between of [() => recorder.deleted(0), () => recorder.other()]) {
			type(tap(82, "b"));
			recorder.deleted(0);
			between();
			type(tap(40, "a"));
			recorder.other();
		}
		expect(all["kana/off"].fixes).toEqual({});
	});

	test("by a key typed on without deleting", () => {
		type(tap(82, "b"));
		type(tap(40, "a"));
		recorder.other();
		expect(all["kana/off"].fixes).toEqual({});
		expect(summarize(Object.values(all)).taps).toBe(2);
	});
});

test("a press taken back types nothing and counts for nothing", () => {
	recorder.pressed(tap(40, "a"));
	recorder.other();
	recorder.released(0);
	expect(all).toEqual({});
});

test("neither the order of the keys nor a time is kept", () => {
	for (const k of ["d", "b", "c", "a"]) type(tap(40, k));
	recorder.other();
	expect(Object.keys(all["kana/off"].taps)).toEqual(["a", "b", "c", "d"]);
	expect(Object.keys(all["kana/off"].taps.a)).toEqual(["n", "x", "y", "xx", "yy"]);
});

test("the mean offset and the spread around it", () => {
	for (const x of [40, 50, 44, 46]) type(tap(x, "a"));
	recorder.other();
	const { mean, spread, taps } = summarize(Object.values(all));
	expect(taps).toBe(4);
	expect(mean[0]).toBeCloseTo(5);
	expect(spread[0]).toBeCloseTo(Math.sqrt(13));
	expect(summarize([]).mean).toEqual([0, 0]);
});
