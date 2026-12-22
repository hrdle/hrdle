import { useEffect, useState } from "react";

/** More of the page than an address bar or a hardware keyboard's suggestion strip covers, less than any keyboard. */
const KEYBOARD_MIN_PX = 120;

/** A screen being turned reports its two heights apart, and a keyboard told to go takes a moment. */
const SETTLE_MS = 300;

/** How long the system's keyboard is given to go once closed from here. */
const CLOSING_MS = 500;

/** One back within this long of going is the same one, brought up again by whatever did before. */
const BACK_MS = 3000;

/** Closed this often and still back, it is given way to, or the two would take turns for good. */
const MAX_CLOSINGS = 2;

/** Whether what is hidden below the visible part of the page is a keyboard. A pinch makes that part smaller by its scale. */
export function coversLikeKeyboard(layoutHeight: number, view: { height: number; scale: number }): boolean {
	return layoutHeight - view.height * view.scale > KEYBOARD_MIN_PX;
}

export function systemKeyboardUp(): boolean {
	const view = window.visualViewport;
	return !!view && coversLikeKeyboard(window.innerHeight, view);
}

/**
 * Closes the system's keyboard over a field with `inputmode="none"`. Chrome
 * closes it only as a field's mode becomes `none`, so one that comes up later,
 * as Android puts back what it had on return to the app, stays.
 *
 * The policy is there for the moment of the call, which it is a condition of.
 * Left on, Chrome would no longer close the keyboard by itself when the focus
 * comes from a field that uses it.
 */
function closeOver(field: Element): boolean {
	const { virtualKeyboard } = navigator as Navigator & { virtualKeyboard?: { hide(): void } };
	if (!virtualKeyboard) return false;
	field.setAttribute("virtualkeyboardpolicy", "manual");
	virtualKeyboard.hide();
	// Both are read as the next frame is drawn.
	window.setTimeout(() => field.removeAttribute("virtualkeyboardpolicy"), 100);
	return true;
}

/**
 * Keeps Hrdle's keyboard and the system's from being up together. The system's
 * is closed when the field in use is not meant to have it. Where it is (a
 * password), or it does not close or keeps coming back, this is true and Hrdle's is to step aside
 * until it is gone.
 */
export function useStepAside(): boolean {
	const [aside, setAside] = useState(false);

	useEffect(() => {
		const view = window.visualViewport;
		if (!view) return;
		let timer: number | undefined;
		let up = false;
		let goneAt = Number.NEGATIVE_INFINITY;
		let closings = 0;
		// Once true, the system's is not closed again until it has gone.
		let givenWay = false;
		let closing = false;

		const act = () => {
			timer = undefined;
			if (!systemKeyboardUp()) return;
			const field = document.activeElement;
			const quiet = field?.getAttribute("inputmode") === "none";
			if (quiet && !givenWay && !closing && closings < MAX_CLOSINGS && closeOver(field)) {
				closing = true;
				closings++;
				timer = window.setTimeout(act, CLOSING_MS);
				return;
			}
			// Over a field meant to have it, nothing was tried: the next field's is closed.
			if (quiet) givenWay = true;
			setAside(true);
		};
		const check = () => {
			const was = up;
			up = systemKeyboardUp();
			if (up) {
				if (!was && performance.now() - goneAt > BACK_MS) closings = 0;
				timer ??= window.setTimeout(act, SETTLE_MS);
				return;
			}
			if (was) goneAt = performance.now();
			window.clearTimeout(timer);
			timer = undefined;
			closing = false;
			if (givenWay) closings = 0;
			givenWay = false;
			setAside(false);
		};
		check();
		view.addEventListener("resize", check);
		window.addEventListener("resize", check);
		document.addEventListener("focusin", check);
		return () => {
			window.clearTimeout(timer);
			view.removeEventListener("resize", check);
			window.removeEventListener("resize", check);
			document.removeEventListener("focusin", check);
		};
	}, []);

	return aside;
}
