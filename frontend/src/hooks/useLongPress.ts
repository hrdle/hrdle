import { useRef } from "react";

const HOLD_MS = 600;
/** Browsers repeat a touch as mouse events; one this soon after it is that. */
const EMULATED_MOUSE_MS = 1000;

/** How long after a lift the browser may still send that touch's mouse events. */
const LIFT_EVENTS_MS = 400;

let release: (() => void) | null = null;

/**
 * What a hold opened answers nothing until the press that opened it has ended,
 * however long that takes. Lifting is the end of the hold, not a choice, but
 * the browser turns it into a mousedown and a click on whatever is under the
 * finger by then: a field, which would take the focus and bring up the
 * keyboard, a row of a menu, or the backdrop, which would close it.
 */
function ignoreUntilLifted() {
	release?.();
	let timer: number | undefined;
	const lifted = () => {
		window.clearTimeout(timer);
		timer = window.setTimeout(end, LIFT_EVENTS_MS);
	};
	const stop = (e: MouseEvent) => {
		// A keyboard's click carries no count, and is not the press.
		if (e.type === "click" && e.detail === 0) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.type === "click") end();
	};
	// A new press: the one that opened it is over, even if its end was not seen.
	const pressed = (e: PointerEvent) => {
		if (e.isPrimary) end();
	};
	const listeners = [
		["pointerup", lifted],
		["touchend", lifted],
		["touchcancel", lifted],
		["pointerdown", pressed],
		["mousedown", stop],
		["click", stop],
	] as [string, EventListener][];
	const end = () => {
		window.clearTimeout(timer);
		for (const [type, listener] of listeners) window.removeEventListener(type, listener, { capture: true });
		if (release === end) release = null;
	};
	release = end;
	for (const [type, listener] of listeners) window.addEventListener(type, listener, { capture: true });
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
		ignoreUntilLifted();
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
