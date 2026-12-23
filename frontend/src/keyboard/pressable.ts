import { type SetStateAction, useEffect, useRef, useState } from "react";
import { atScreenBottom, downThreshold, FLICK_THRESHOLD, flickDirection } from "./layouts";

export function vibrate(ms = 6) {
	try {
		navigator.vibrate?.(ms);
	} catch {
		// Not every browser lets a page vibrate.
	}
}

/**
 * When any key last finished a press. The click a browser makes after a tap
 * lands on whatever is under the finger by then, which is another key when the
 * press changed the row (a candidate picked, the band put back), so a click
 * this soon after is that tap's, whichever key it reaches.
 */
let lastPress = 0;

/** The guide to what a pressed key types, and which of it the finger is on. */
export interface Pop {
	/** The middle of the key. */
	x: number;
	/** The key's upper edge. */
	top: number;
	chars: readonly string[];
	dir: number;
}

export type ShowPop = (next: SetStateAction<Pop | null>) => void;

/** The guide's radius, and how far it keeps from its key and the screen's edges, in px. */
export const POP_RADIUS = 46;
const POP_GAP = 4;

/** Where a key's guide is centred: above the key, clear of the finger on it, and whole on the screen. */
export function popCenter(pop: Pop, width: number): { x: number; y: number } {
	const inset = POP_RADIUS + POP_GAP;
	return {
		x: Math.max(inset, Math.min(pop.x, width - inset)),
		y: Math.max(inset, pop.top - inset),
	};
}

/**
 * Pointer handling shared by every key that can be flicked: the direction the
 * finger went decides which of the key's slots it meant, and the slot is
 * reported on release. Keys with one action report slot 0.
 */
const REPEAT_AFTER_MS = 420;
const REPEAT_EVERY_MS = 70;

export function usePressable(
	onRelease: (dir: 0 | 1 | 2 | 3 | 4) => void,
	pop?: { chars: readonly string[]; show: ShowPop },
	repeat = false,
	/** Called as the finger goes down, for a key whose effect starts there (a modifier). */
	onDown?: () => void,
	/** Called when the system takes the press back, so what `onDown` started can be undone. */
	onCancel?: () => void,
) {
	const start = useRef<{
		x: number;
		y: number;
		id: number;
		/** How far down is a flick, from where this press began. */
		downAt: number;
		/** A key with a flick down that can run off the screen. */
		runsOff: boolean;
	} | null>(null);
	const dir = useRef<0 | 1 | 2 | 3 | 4>(0);
	const [down, setDown] = useState(false);
	const timer = useRef<number | null>(null);
	const repeated = useRef(false);
	const release = useRef(onRelease);
	release.current = onRelease;
	/** This key's guide while it is up. Another finger's key may have put its own in its place. */
	const shown = useRef<Pop | null>(null);
	const show = useRef(pop?.show);
	show.current = pop?.show;
	const putUp = (next: Pop) => {
		shown.current = next;
		show.current?.(next);
	};
	const takeDown = () => {
		const mine = shown.current;
		shown.current = null;
		if (mine) show.current?.((up) => (up === mine ? null : up));
	};

	const stopRepeat = () => {
		if (timer.current !== null) window.clearTimeout(timer.current);
		timer.current = null;
	};
	// A key taken off the screen under the finger never hears it lift.
	// biome-ignore lint/correctness/useExhaustiveDependencies: both read refs alone
	useEffect(
		() => () => {
			stopRepeat();
			takeDown();
		},
		[],
	);

	const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
		// Keeps the field focused, so the caret and its selection stay put.
		e.preventDefault();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// A synthetic pointer cannot be captured.
		}
		const r = e.currentTarget.getBoundingClientRect();
		start.current = {
			x: e.clientX,
			y: e.clientY,
			id: e.pointerId,
			downAt: pop?.chars[4] ? downThreshold(e.clientY, window.innerHeight) : FLICK_THRESHOLD,
			runsOff: !!pop?.chars[4] && atScreenBottom(r.bottom, window.innerHeight),
		};
		dir.current = 0;
		setDown(true);
		if (pop) putUp({ x: r.left + r.width / 2, top: r.top, chars: pop.chars, dir: 0 });
		onDown?.();
		vibrate();
		repeated.current = false;
		if (repeat) {
			// Held down, the key goes on firing, as the system's backspace does.
			const tick = (delay: number) => {
				timer.current = window.setTimeout(() => {
					repeated.current = true;
					release.current(0);
					tick(REPEAT_EVERY_MS);
				}, delay);
			};
			tick(REPEAT_AFTER_MS);
		}
	};
	const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		const d = flickDirection(e.clientX - s.x, e.clientY - s.y, s.downAt);
		if (d === dir.current) return;
		dir.current = d;
		if (d) stopRepeat();
		if (d) vibrate(4);
		if (shown.current) putUp({ ...shown.current, dir: shown.current.chars[d] ? d : 0 });
	};
	const finish = (e: React.PointerEvent<HTMLElement>, fire: boolean) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		start.current = null;
		setDown(false);
		stopRepeat();
		takeDown();
		lastPress = performance.now();
		if (fire && !repeated.current) onRelease(dir.current);
		if (!fire) onCancel?.();
	};
	return {
		down,
		handlers: {
			// Assistive technology that only clicks still presses the key.
			onClick: () => {
				if (performance.now() - lastPress < 1000) return;
				onRelease(0);
			},
			onPointerDown,
			onPointerMove,
			onPointerUp: (e: React.PointerEvent<HTMLElement>) => finish(e, true),
			// The system takes a finger that runs down off the screen, and by then
			// the flick was made and shown. Any other press it takes was going
			// home or was no press, and types nothing.
			onPointerCancel: (e: React.PointerEvent<HTMLElement>) =>
				finish(e, dir.current === 4 && !!start.current?.runsOff),
		},
	};
}

