import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { ATTENDED_MS, DWELL_MS, ViewingReporter } from "./viewing";

let now = 1_000_000;
let timers: Array<{ id: number; at: number; fn: () => void }> = [];
let nextId = 1;
let online = true;
let sent: string[][] = [];

function advance(ms: number) {
	const end = now + ms;
	for (;;) {
		const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
		if (!due) break;
		timers = timers.filter((t) => t !== due);
		now = due.at;
		setSystemTime(new Date(now));
		due.fn();
	}
	now = end;
	setSystemTime(new Date(now));
}

function page(): ViewingReporter {
	return new ViewingReporter(
		(ids) => {
			if (online) sent.push(ids);
			return online;
		},
		{
			setTimeout: (fn, ms) => {
				timers.push({ id: nextId, at: now + ms, fn });
				return nextId++;
			},
			clearTimeout: (id) => {
				timers = timers.filter((t) => t.id !== id);
			},
		},
	);
}

beforeEach(() => {
	timers = [];
	sent = [];
	online = true;
	setSystemTime(new Date(now));
});
afterEach(() => setSystemTime());

describe("ViewingReporter", () => {
	test("a pane that stays up is reported once, and its going at once", () => {
		const p = page();
		p.show(["a"]);
		expect(sent).toEqual([]);
		advance(DWELL_MS);
		p.show(["a"]);
		advance(DWELL_MS);
		p.show([]);
		expect(sent).toEqual([["a"], []]);
	});

	test("the pane drawn on the way to the one asked for is not seen", () => {
		const p = page();
		p.show(["first"]);
		advance(DWELL_MS / 2);
		p.show(["asked"]);
		advance(DWELL_MS);
		expect(sent).toEqual([["asked"]]);
	});

	test("a pane that stays while another joins it is not dropped in between", () => {
		const p = page();
		p.show(["a"]);
		advance(DWELL_MS);
		p.show(["a", "b"]);
		advance(DWELL_MS);
		expect(sent).toEqual([["a"], ["a", "b"]]);
	});

	test("a hidden page shows nothing, and picking it up shows the pane again", () => {
		const p = page();
		p.show(["a"]);
		advance(DWELL_MS);
		p.setHidden(true);
		advance(60 * 60_000);
		p.setHidden(false);
		advance(DWELL_MS);
		expect(sent).toEqual([["a"], [], ["a"]]);
	});

	test("what covers the panes hides them until the last cover is gone", () => {
		const p = page();
		p.show(["a"]);
		advance(DWELL_MS);
		const one = p.cover();
		const two = p.cover();
		one();
		one();
		advance(DWELL_MS);
		expect(sent).toEqual([["a"], []]);
		two();
		advance(DWELL_MS);
		expect(sent).toEqual([["a"], [], ["a"]]);
	});

	test("a page nobody touches stops counting, and the next touch counts at once", () => {
		const p = page();
		p.show(["a"]);
		advance(DWELL_MS);
		advance(ATTENDED_MS / 2);
		p.touched();
		advance(ATTENDED_MS - 1);
		expect(sent).toEqual([["a"]]);
		advance(1);
		expect(sent).toEqual([["a"], []]);
		p.touched();
		expect(sent).toEqual([["a"], [], ["a"]]);
		advance(ATTENDED_MS);
		expect(sent.at(-1)).toEqual([]);
	});

	test("a new socket is told again, and one that came back to an empty room is not", () => {
		const p = page();
		p.show(["a"]);
		advance(DWELL_MS);
		p.connected();
		expect(sent).toEqual([["a"], ["a"]]);
		online = false;
		advance(8 * 60 * 60_000);
		online = true;
		p.connected();
		expect(sent).toEqual([["a"], ["a"]]);
		p.touched();
		expect(sent.at(-1)).toEqual(["a"]);
		expect(sent).toHaveLength(3);
	});
});
