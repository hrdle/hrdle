/** How long after a lift the browser may still send that touch's mouse events. */
const LIFT_EVENTS_MS = 400;

let release: (() => void) | null = null;

/**
 * The press going on now does nothing more, until it has ended, however long
 * that takes. For one that began on something else than it would end on: a
 * hold, whose menu opened under the finger, or a tap on a sheet still moving.
 * The browser turns the lift into a mousedown and a click on whatever is there
 * by then: a field, which would take the focus and bring up the keyboard, a
 * row, or the backdrop, which would close it.
 *
 * Only presses: keys, and a click no press came before, go on working.
 */
export function ignorePress(): void {
	release?.();
	let timer: number | undefined;
	const lifted = () => {
		window.clearTimeout(timer);
		timer = window.setTimeout(end, LIFT_EVENTS_MS);
	};
	const stop = (e: MouseEvent) => {
		// Not the press: a click from a keyboard or by code carries no count.
		if (e.type === "click" && e.detail === 0) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.type === "click") end();
	};
	// A new press: the ignored one is over, even if its end was not seen.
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
