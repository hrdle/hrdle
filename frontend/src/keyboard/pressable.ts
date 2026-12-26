import { type SetStateAction, useEffect, useRef, useState } from "react";
import { awaitBack, backFlick } from "./back-gesture";
import { layerFlickOn, vibrationOn } from "./eight-way";
import { atScreenBottom, downThreshold, FLICK_THRESHOLD, type FlickSlot, flickSlot, goesDown, textSlot } from "./layouts";

export function vibrate(ms = 6) {
	if (!vibrationOn()) return;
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
	key: { left: number; right: number; top: number; bottom: number };
	chars: readonly string[];
	dir: number;
	/** Seen through, for a key whose effect is under its guide. */
	clear?: boolean;
}

/** How a key's guide differs from the others'. */
export interface GuideLook {
	clear?: boolean;
	/** What the guide stands above, where that is above the key. */
	above?: () => Element | null;
}

export type ShowPop = (next: SetStateAction<Pop | null>) => void;

/** The guide's radius, and how far it keeps from its key and the screen's edges, in px. */
export const POP_RADIUS = 46;
const POP_GAP = 4;

/**
 * Where a key's guide is centred: above the key, clear of the finger on it, and
 * whole on the screen. A keyboard at the top of the screen leaves no room above
 * its first row, and the guide stands beside the key there.
 */
export function popCenter({ key }: Pick<Pop, "key">, width: number): { x: number; y: number } {
	const inset = POP_RADIUS + POP_GAP;
	const within = (x: number) => Math.max(inset, Math.min(x, width - inset));
	if (key.top >= 2 * inset) return { x: within((key.left + key.right) / 2), y: key.top - inset };
	return {
		x: key.right + 2 * inset <= width ? key.right + inset : within(key.left - inset),
		y: Math.max(inset, (key.top + key.bottom) / 2),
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
	/** `again`: this press has already sent it, and is held. */
	onRelease: (dir: FlickSlot, again: boolean) => void,
	/** `flickPx`: how far a flick is, on a key that has to be slid further than the others. */
	/** `text`: a key of kana or letters, where a short flick counts (see `textSlot`). */
	pop?: { chars: readonly string[]; show: ShowPop; flickPx?: number; look?: GuideLook; text?: boolean },
	/** Held down, it goes on firing: from the press on, or, for `"flick"`, once flicked and in that direction. */
	repeat: boolean | "flick" = false,
	/** Called as the finger goes down, for a key whose effect starts there (a modifier). */
	onDown?: () => void,
	/** Called when the system takes the press back, so what `onDown` started can be undone. */
	onCancel?: () => void,
) {
	const start = useRef<{
		x: number;
		y: number;
		id: number;
		/** How far it has gone. A cancel says no place of its own. */
		dx: number;
		dy: number;
		/** Where it has been, from there. */
		/** How far down is a flick, from where this press began. */
		downAt: number;
		/** A key with a flick down that can run off the screen. */
		runsOff: boolean;
	} | null>(null);
	const dir = useRef<FlickSlot>(0);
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
	const turn = (chars: readonly string[]) => {
		const mine = shown.current;
		if (!mine) return;
		const next = { ...mine, chars, dir: chars[dir.current] ? dir.current : 0 };
		shown.current = next;
		show.current?.((up) => (up === mine ? next : up));
	};
	const takeDown = () => {
		const mine = shown.current;
		shown.current = null;
		if (mine) show.current?.((up) => (up === mine ? null : up));
	};

	const startRepeat = (to: FlickSlot) => {
		const tick = (delay: number) => {
			timer.current = window.setTimeout(() => {
				const again = repeated.current;
				repeated.current = true;
				release.current(to, again);
				tick(REPEAT_EVERY_MS);
			}, delay);
		};
		tick(REPEAT_AFTER_MS);
	};
	const stopRepeat = () => {
		if (timer.current !== null) window.clearTimeout(timer.current);
		timer.current = null;
	};
	// Another finger can change what the key types while it is held.
	const typed = pop?.chars.join("\n");
	// biome-ignore lint/correctness/useExhaustiveDependencies: the characters changing is the trigger
	useEffect(() => {
		if (pop) turn(pop.chars);
	}, [typed]);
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
			dx: 0,
			dy: 0,
			downAt: pop?.chars[4] ? downThreshold(e.clientY, window.innerHeight) : FLICK_THRESHOLD,
			runsOff: !!pop?.chars[4] && atScreenBottom(r.bottom, window.innerHeight),
		};
		dir.current = 0;
		setDown(true);
		if (pop) {
			const over = pop.look?.above?.()?.getBoundingClientRect().top ?? r.top;
			const { left, right, bottom } = r;
			putUp({ key: { left, right, top: Math.min(r.top, over), bottom }, chars: pop.chars, dir: 0, clear: pop.look?.clear });
		}
		onDown?.();
		vibrate();
		repeated.current = false;
		// A second finger on the same key takes it over from the first.
		stopRepeat();
		// As the system's backspace does.
		if (repeat === true) startRepeat(0);
	};
	const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		const [dx, dy] = [e.clientX - s.x, e.clientY - s.y];
		[s.dx, s.dy] = [dx, dy];
		let d = pop?.text ? textSlot(dx, dy, s.downAt, pop.chars, dir.current) : flickSlot(dx, dy, s.downAt, pop?.chars);
		if (pop?.chars[d] && Math.hypot(dx, dy) < (pop.flickPx ?? 0)) d = 0;
		if (d === dir.current) return;
		dir.current = d;
		if (d || repeat === "flick") stopRepeat();
		if (d && repeat === "flick") {
			// What was sent on the way was for another direction.
			repeated.current = false;
			startRepeat(d);
		}
		if (d) vibrate(4);
		if (pop) turn(pop.chars);
	};
	const finish = (e: React.PointerEvent<HTMLElement>, fire: boolean) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		start.current = null;
		setDown(false);
		stopRepeat();
		takeDown();
		lastPress = performance.now();
		if (fire && !repeated.current) onRelease(dir.current, false);
		if (!fire) onCancel?.();
	};
	return {
		down,
		handlers: {
			// Assistive technology that only clicks still presses the key.
			onClick: () => {
				if (performance.now() - lastPress < 1000) return;
				onRelease(0, false);
			},
			onPointerDown,
			onPointerMove,
			onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
				// Chrome reports no movement under about 15px until the finger lifts.
				if (pop?.text) onPointerMove(e);
				finish(e, true);
			},
			// The system takes a finger that runs down off the screen, and by then
			// the flick was made and shown. Any other press it takes was going
			// home or was no press, and types nothing.
			onPointerCancel: (e: React.PointerEvent<HTMLElement>) => {
				const s = start.current;
				const back = s?.id === e.pointerId && layerFlickOn() ? backFlick(s.x, window.innerWidth, s.dx, s.dy) : null;
				finish(e, goesDown(dir.current) && !!s?.runsOff);
				if (back)
					awaitBack(() => {
						if (pop?.chars[back]) release.current(back, false);
					});
			},
		},
	};
}

