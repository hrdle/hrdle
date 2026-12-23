import { useEffect, useRef, useState } from "react";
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

export interface Pop {
	x: number;
	y: number;
	chars: readonly string[];
	dir: number;
}

/** From a pop-up's middle to the outer edge of a slot beside it, in px. */
const POP_REACH = 80;

/** Where a key's pop-up is centred: over the key, moved in from a screen edge that would cut one of its slots off. */
export function popCenter(pop: Pop, width: number, height: number): { x: number; y: number } {
	let { x, y } = pop;
	if (pop.chars[3]) x = Math.min(x, width - POP_REACH);
	if (pop.chars[1]) x = Math.max(x, POP_REACH);
	if (pop.chars[4]) y = Math.min(y, height - POP_REACH);
	return { x, y };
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
	pop?: { chars: readonly string[]; show: (p: Pop | null) => void },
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
		cx: number;
		cy: number;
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

	const stopRepeat = () => {
		if (timer.current !== null) window.clearTimeout(timer.current);
		timer.current = null;
	};
	useEffect(
		() => () => {
			if (timer.current !== null) window.clearTimeout(timer.current);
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
			cx: r.left + r.width / 2,
			cy: r.top + r.height / 2,
			downAt: pop?.chars[4] ? downThreshold(e.clientY, window.innerHeight) : FLICK_THRESHOLD,
			runsOff: !!pop?.chars[4] && atScreenBottom(r.bottom, window.innerHeight),
		};
		dir.current = 0;
		setDown(true);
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
		if (pop) {
			const shown = pop.chars[d] ? d : 0;
			pop.show({ x: s.cx, y: s.cy, chars: pop.chars, dir: shown });
		}
	};
	const finish = (e: React.PointerEvent<HTMLElement>, fire: boolean) => {
		const s = start.current;
		if (!s || s.id !== e.pointerId) return;
		start.current = null;
		setDown(false);
		stopRepeat();
		pop?.show(null);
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

