import { useRef } from "react";

const HOLD_MS = 600;
/** Browsers repeat a touch as mouse events; one this soon after it is that. */
const EMULATED_MOUSE_MS = 1000;

/**
 * The click a finger makes on lifting from a hold lands on whatever the hold
 * opened - a sheet's backdrop, which closes it, or a row of a menu, which runs
 * it. Lifting is the end of the hold, not a choice.
 */
function swallowLiftClick() {
	const stop = (e: Event) => {
		e.preventDefault();
		e.stopPropagation();
	};
	window.addEventListener("click", stop, { capture: true, once: true });
	window.setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 400);
}

/**
 * Press-and-hold or right click, for something whose plain click does
 * something else.
 *
 * The timer lives in a ref because the session list re-renders on every server
 * push: a render mid-press would hand the DOM fresh handlers whose own timer is
 * empty, and the pending menu could then never be cancelled on release.
 */
export function useLongPress(onLongPress: (() => void) | undefined) {
	const timerRef = useRef<number | null>(null);
	const firedRef = useRef(false);
	const touchedAtRef = useRef(0);
	const onLongPressRef = useRef(onLongPress);
	onLongPressRef.current = onLongPress;

	const cancel = () => {
		if (timerRef.current === null) return;
		clearTimeout(timerRef.current);
		timerRef.current = null;
	};
	const fire = () => {
		cancel();
		if (firedRef.current) return;
		firedRef.current = true;
		onLongPressRef.current?.();
	};
	const start = () => {
		cancel();
		firedRef.current = false;
		if (onLongPressRef.current) timerRef.current = window.setTimeout(fire, HOLD_MS);
	};

	return {
		/** Whether this click is the end of a press that already opened the menu. */
		consumeLongPress: (e: React.MouseEvent) => {
			const fired = firedRef.current;
			firedRef.current = false;
			// A keyboard's click carries no count, and no press comes before it.
			return fired && e.detail > 0;
		},
		handlers: {
			onTouchStart: () => {
				touchedAtRef.current = Date.now();
				start();
			},
			onTouchMove: cancel,
			onTouchEnd: () => {
				touchedAtRef.current = Date.now();
				cancel();
				if (firedRef.current) swallowLiftClick();
			},
			onTouchCancel: cancel,
			onMouseDown: (e: React.MouseEvent) => {
				if (Date.now() - touchedAtRef.current < EMULATED_MOUSE_MS) return;
				if (e.button === 0) start();
				else firedRef.current = false;
			},
			onMouseUp: cancel,
			onMouseLeave: cancel,
			onContextMenu: (e: React.MouseEvent) => {
				e.preventDefault();
				// On a touch screen the hold raises this event as well.
				fire();
			},
		},
	};
}

/** Keeps the browser's own text selection and callout off a held element. */
export const LONG_PRESS_STYLE = {
	touchAction: "pan-y",
	WebkitTouchCallout: "none",
	WebkitUserSelect: "none",
} as const;
