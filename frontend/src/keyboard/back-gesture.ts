/**
 * The system's back gesture, where it takes a flick made on a key at the side
 * of the screen. A page can neither refuse the gesture nor see it: the press
 * is cancelled, often before any movement was reported, and a popstate comes
 * once the finger lifts. So a press cancelled there waits for that popstate,
 * which is undone and taken for the flick. A finger that goes back to call the
 * gesture off brings none, and nothing is typed.
 */

/** How far in from a side the gesture can start, in px. Android's widest setting is 40. */
const EDGE = 48;

/** A finger may rest at the end of the gesture before it lifts. */
const WAIT_MS = 3000;

/** The way the gesture goes from where the press began, as a flick's slot, or null where it does not start or went up or down. */
export function backFlick(startX: number, width: number, dx: number, dy: number): 1 | 3 | null {
	if (Math.abs(dy) > Math.abs(dx)) return null;
	if (startX < EDGE) return dx >= 0 ? 3 : null;
	if (startX > width - EDGE) return dx <= 0 ? 1 : null;
	return null;
}

let waiting: { flick: () => void; until: number } | null = null;
/** Until when the popstate of going forward again is expected. */
let returning = 0;

/** A press the system took where its back gesture starts: `flick` runs if a back follows. */
export function awaitBack(flick: () => void): void {
	waiting = { flick, until: performance.now() + WAIT_MS };
}

/** Before every other listener, which would act on the screen: this module has to be loaded first. */
export function listenForBack(): void {
	window.addEventListener(
		"popstate",
		(e) => {
			const now = performance.now();
			if (now < returning) {
				returning = 0;
				e.stopImmediatePropagation();
				return;
			}
			const taken = waiting;
			waiting = null;
			if (!taken || now > taken.until) return;
			e.stopImmediatePropagation();
			returning = now + 1000;
			// Not a new entry in its place: a browser passes over one pushed without a tap.
			window.history.forward();
			taken.flick();
		},
		true,
	);
	// A back that starts anywhere else is meant.
	window.addEventListener(
		"pointerdown",
		() => {
			waiting = null;
		},
		true,
	);
}
