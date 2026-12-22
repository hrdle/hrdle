import { useEffect, useRef, useSyncExternalStore } from "react";
import { storageKey } from "../utils/app-storage";

/**
 * Putting Hrdle's keyboard away by swiping the screen beside it, and the count
 * of how often that was done, which ends the hint in the keyboard's band.
 */

/** How a keyboard is put away: a swipe over the screen, or the header's button where it stays up by design. */
export type PutAway = "swipe" | "button";

/** Put away this often by the way the hint names, a person has learned it. */
const LEARNED = 3;

const KEYS: Record<PutAway, string> = {
	swipe: storageKey("keyboard-put-away-swipe"),
	button: storageKey("keyboard-put-away-button"),
};

const counts: Partial<Record<PutAway, number>> = {};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

function count(way: PutAway): number {
	let n = counts[way];
	if (n === undefined) {
		try {
			n = Number(localStorage.getItem(KEYS[way])) || 0;
		} catch {
			n = 0;
		}
		counts[way] = n;
	}
	return n;
}

export function countPutAway(way: PutAway) {
	const n = count(way);
	if (n >= LEARNED) return;
	counts[way] = n + 1;
	try {
		localStorage.setItem(KEYS[way], String(n + 1));
	} catch {
		// Counted for this page at least.
	}
	for (const l of listeners) l();
}

export function usePutAwayLearned(way: PutAway): boolean {
	return useSyncExternalStore(subscribe, () => count(way) >= LEARNED, () => true);
}

/** How far a finger goes before it is a swipe rather than an unsteady tap. */
const SWIPE_PX = 10;

/** Resting this long first, a finger is selecting text: browsers and the terminal both start a selection by it. */
export const HOLD_MS = 400;

/** Up or down far enough, and more so than sideways: a row scrolled sideways is not a swipe. */
export function isSwipe(dx: number, dy: number): boolean {
	return Math.abs(dy) > SWIPE_PX && Math.abs(dy) > Math.abs(dx);
}

/** The page's own selection: one inside a field is collapsed here. */
const selecting = () => window.getSelection()?.isCollapsed === false;

/**
 * Where a swipe leaves the keyboard up: on the keyboard, in the field, in a
 * list of candidates for the word being typed (`data-keeps-keyboard`), and on
 * whatever a finger drags for itself, which says so with its `touch-action`
 * (a handle, a terminal, the window tabs).
 */
function keepsKeyboard(start: Element, field: Element | null): boolean {
	if (field?.contains(start)) return true;
	if (start.closest("[data-soft-keyboard], [data-docked-keyboard], [data-field-keyboard], [data-keeps-keyboard]")) return true;
	for (let el: Element | null = start; el; el = el.parentElement) {
		const action = getComputedStyle(el).touchAction;
		if (action === "none" || action === "pan-x") return true;
	}
	return false;
}

/**
 * Calls `onAway` when a finger swipes the screen while `up`. Touches rather
 * than scrolling, which a reply arriving in the chat does by itself.
 */
export function useSwipeAway(up: boolean, field: () => Element | null, onAway: () => void) {
	const latest = useRef({ field, onAway });
	latest.current = { field, onAway };
	useEffect(() => {
		if (!up) return;
		let from: { x: number; y: number; at: number } | null = null;
		const onStart = (e: TouchEvent) => {
			const start = e.target as Element | null;
			// A second finger is a pinch.
			from =
				e.touches.length === 1 && start instanceof Element && !keepsKeyboard(start, latest.current.field())
					? { x: e.touches[0].clientX, y: e.touches[0].clientY, at: e.timeStamp }
					: null;
		};
		const onMove = (e: TouchEvent) => {
			if (!from || !isSwipe(e.touches[0].clientX - from.x, e.touches[0].clientY - from.y)) return;
			const held = e.timeStamp - from.at >= HOLD_MS;
			from = null;
			if (held || selecting()) return;
			countPutAway("swipe");
			latest.current.onAway();
		};
		document.addEventListener("touchstart", onStart, { capture: true, passive: true });
		document.addEventListener("touchmove", onMove, { capture: true, passive: true });
		return () => {
			document.removeEventListener("touchstart", onStart, true);
			document.removeEventListener("touchmove", onMove, true);
		};
	}, [up]);
}
