import { useSyncExternalStore } from "react";
import { storageKey } from "../utils/app-storage";

/**
 * Where presses land and which are put right, for judging the keyboard. Kept
 * on this device and only sums: no times and no order, so that what was typed
 * cannot be read back out of it.
 */

/** Why a press was deleted and another made in its place. */
export type Cause =
	/** It landed on the key beside the one meant. */
	| "slip"
	/** The right key, flicked the wrong way. */
	| "flick"
	/** The key guessed, where the one under the finger was meant. */
	| "guess"
	/** Somewhere else altogether: a change of mind, most likely. */
	| "other";
export const CAUSES: readonly Cause[] = ["slip", "flick", "guess", "other"];
/** Those that are mistakes of the finger or the keyboard. */
export const MISTAKES: readonly Cause[] = ["slip", "flick", "guess"];

/** Sums of how far presses landed from the middle of the key meant, in px. */
export interface Offsets {
	n: number;
	x: number;
	y: number;
	xx: number;
	yy: number;
}

export interface TapGroup {
	/** A key's width and height as last seen, in px. */
	key: [number, number];
	/** Presses given to another key than the one under the finger. */
	redirected: number;
	/** By the key meant. */
	taps: Record<string, Offsets>;
	/** By `cause|typed|meant`; for a flick, `flick|key|typed slot>meant slot`. */
	fixes: Record<string, Offsets>;
}

/** By `layout/guessing`, such as `kana/strong`. */
export type TapStats = Record<string, TapGroup>;

export interface Box {
	id: string;
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface Tap {
	group: string;
	/** Both in px from the same corner of the keyboard. */
	x: number;
	y: number;
	/** The key under the finger, if it was on one, and the one given the press. */
	drawn: Box | null;
	given: Box;
}

/** A key deleted and pressed again later than this is not one put right. */
const RETYPE_MS = 5000;

const none = (): Offsets => ({ n: 0, x: 0, y: 0, xx: 0, yy: 0 });
const offsets = (tap: Tap, from: Box): Offsets => {
	const x = tap.x - (from.left + from.right) / 2;
	const y = tap.y - (from.top + from.bottom) / 2;
	return { n: 1, x, y, xx: x * x, yy: y * y };
};
const sum = (a: Offsets, b: Offsets): Offsets => ({ n: a.n + b.n, x: a.x + b.x, y: a.y + b.y, xx: a.xx + b.xx, yy: a.yy + b.yy });
/** In an order of their own: that of a record's keys would be the order they were first pressed in. */
const sorted = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
const mergeSums = (a: Record<string, Offsets>, b: Record<string, Offsets>) => {
	const out = { ...a };
	for (const [k, v] of Object.entries(b)) out[k] = sum(out[k] ?? none(), v);
	return sorted(out);
};

export function merge(a: TapStats, b: TapStats): TapStats {
	const out = { ...a };
	for (const [name, g] of Object.entries(b)) {
		const was = out[name];
		out[name] = {
			key: g.key,
			redirected: (was?.redirected ?? 0) + g.redirected,
			taps: mergeSums(was?.taps ?? {}, g.taps),
			fixes: mergeSums(was?.fixes ?? {}, g.fixes),
		};
	}
	return sorted(out);
}

/** Why `was` was typed again as `now`, or null where the same was typed twice. */
export function causeOf(was: Tap & { slot: number }, now: Tap & { slot: number }): Cause | null {
	if (was.given.id === now.given.id) return was.slot === now.slot ? null : "flick";
	if (was.drawn && was.drawn.id !== was.given.id && was.drawn.id === now.given.id) return "guess";
	const { left, right, top, bottom } = now.given;
	const dx = Math.max(left - was.x, was.x - right, 0);
	const dy = Math.max(top - was.y, was.y - bottom, 0);
	return dx <= (right - left) / 2 && dy <= (bottom - top) / 2 ? "slip" : "other";
}

/** Follows the presses as they are made. A press counts once the next one shows whether it is put right. */
export class TapRecorder {
	private down: Tap | null = null;
	private last: (Tap & { slot: number }) | null = null;
	/** When `last` was deleted. */
	private deletedAt: number | null = null;

	constructor(private readonly add: (stats: TapStats) => void) {}

	pressed(tap: Tap): void {
		this.down = tap;
	}

	/** The key pressed was let go of, flicked to `slot`. */
	released(slot: number, now = performance.now()): void {
		const tap = this.down && { ...this.down, slot };
		this.down = null;
		if (!tap) return;
		const was = this.last;
		const again = was && this.deletedAt !== null && now - this.deletedAt < RETYPE_MS && was.group === tap.group;
		const cause = again ? causeOf(was, tap) : null;
		if (was && cause) this.count(was, cause, tap);
		else this.settle();
		this.last = tap;
		this.deletedAt = null;
	}

	deleted(now = performance.now()): void {
		if (this.last && this.deletedAt === null) this.deletedAt = now;
		// A second goes past the last press, to something typed before it.
		else this.settle();
	}

	/** Something else was pressed: what comes next puts nothing right. */
	other(): void {
		this.down = null;
		this.settle();
	}

	private settle(): void {
		if (this.last) this.count(this.last, null, this.last);
		this.last = null;
		this.deletedAt = null;
	}

	private count(tap: Tap & { slot: number }, cause: Cause | null, meant: Tap & { slot: number }): void {
		const { given, drawn } = tap;
		// Where someone changed their mind, the press was for the key it typed.
		const key = cause === "other" ? given : meant.given;
		const landed = offsets(tap, key);
		const what = cause === "flick" ? `${given.id}|${tap.slot}>${meant.slot}` : `${given.id}|${meant.given.id}`;
		this.add({
			[tap.group]: {
				key: [Math.round(key.right - key.left), Math.round(key.bottom - key.top)],
				redirected: drawn?.id === given.id ? 0 : 1,
				taps: { [key.id]: landed },
				fixes: cause ? { [`${cause}|${what}`]: landed } : {},
			},
		});
	}
}

export interface Summary {
	taps: number;
	redirected: number;
	causes: Record<Cause, number>;
	/** Mean offset from the middle of the key meant, and the spread around it, in px. */
	mean: [number, number];
	spread: [number, number];
}

export function summarize(groups: readonly TapGroup[]): Summary {
	const causes: Record<Cause, number> = { slip: 0, flick: 0, guess: 0, other: 0 };
	let all = none();
	let redirected = 0;
	for (const g of groups) {
		redirected += g.redirected;
		for (const o of Object.values(g.taps)) all = sum(all, o);
		for (const [name, o] of Object.entries(g.fixes)) causes[name.split("|")[0] as Cause] += o.n;
	}
	const n = all.n || 1;
	const [mx, my] = [all.x / n, all.y / n];
	const deviation = (squares: number, mean: number) => Math.sqrt(Math.max(0, squares / n - mean * mean));
	return { taps: all.n, redirected, causes, mean: [mx, my], spread: [deviation(all.xx, mx), deviation(all.yy, my)] };
}

const KEY = storageKey("keyboard-tap-stats");
const SAVE_AFTER_MS = 2000;

/** What is saved, which another tab may have added to. */
function saved(): TapStats {
	try {
		const { v, stats } = JSON.parse(localStorage.getItem(KEY) ?? "{}");
		return v === 1 ? stats : {};
	} catch {
		return {};
	}
}

let unsaved: TapStats = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let snapshot: TapStats | null = null;
const listeners = new Set<() => void>();
const changed = () => {
	snapshot = null;
	for (const l of listeners) l();
};

function save(): void {
	if (timer) clearTimeout(timer);
	timer = null;
	if (!Object.keys(unsaved).length) return;
	write(merge(saved(), unsaved));
	unsaved = {};
	changed();
}

function write(stats: TapStats): void {
	try {
		localStorage.setItem(KEY, JSON.stringify({ v: 1, stats }));
	} catch {
		// Without room for it, what was measured is let go.
	}
}

export const tapRecorder = new TapRecorder((stats) => {
	unsaved = merge(unsaved, stats);
	snapshot = null;
	timer ??= setTimeout(save, SAVE_AFTER_MS);
});

if (typeof document !== "undefined") {
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") save();
	});
}

const stats = () => {
	snapshot ??= merge(saved(), unsaved);
	return snapshot;
};

/** Takes everything measured away, and gives back what puts it there again. */
export function clearTapStats(): () => void {
	tapRecorder.other();
	const had = merge(saved(), unsaved);
	unsaved = {};
	localStorage.removeItem(KEY);
	changed();
	return () => {
		write(merge(had, saved()));
		changed();
	};
}

/** The same function every time: a new one would be subscribed again at each render, and what it reads be new each time. */
const subscribe = (listener: () => void) => {
	const onStorage = (e: StorageEvent) => {
		// Another tab measured, or cleared.
		if (e.key === KEY) changed();
	};
	// With no one listening, another tab's was not heard of.
	if (!listeners.size) snapshot = null;
	listeners.add(listener);
	window.addEventListener("storage", onStorage);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", onStorage);
	};
};
export const useTapStats = () => useSyncExternalStore(subscribe, stats);
