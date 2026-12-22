import { type RefObject, useLayoutEffect } from "react";
import type { Box } from "../utils/keyboard-cover";

/**
 * Where Hrdle's keyboard is on screen now, whoever put it there: the keyboard
 * and the slot it docks in report themselves, so something that has to keep
 * clear of it (a toast) need not know which screens have one.
 */

/**
 * Whether `el` is the handle the keyboard is moved by. A field whose focus
 * went there keeps its keyboard: a screen reader focuses what it presses, and
 * the keyboard would go as it was being moved.
 */
export function isKeyboardHandle(el: EventTarget | null): el is HTMLElement {
	return el instanceof HTMLElement && el.hasAttribute("data-keyboard-move");
}

const shown = new Set<Element>();
const listeners = new Set<() => void>();

export function subscribeKeyboardBox(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Also for whoever lays the screen out clear of the keyboard, once it has: the field is somewhere else then. */
export function notifyKeyboardBox() {
	for (const l of listeners) l();
}

/** Read from the elements each time: a docked keyboard moves without changing size. */
export function keyboardBox(): Box | null {
	let box: Box | null = null;
	for (const el of shown) {
		const r = el.getBoundingClientRect();
		if (r.width === 0 || r.height === 0) continue;
		box = box
			? {
					left: Math.min(box.left, r.left),
					top: Math.min(box.top, r.top),
					right: Math.max(box.right, r.right),
					bottom: Math.max(box.bottom, r.bottom),
				}
			: { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
	}
	return box;
}

/** Counts `ref`'s element as part of the keyboard for as long as it is mounted. */
export function useKeyboardOnScreen(ref: RefObject<Element | null>): void {
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		shown.add(el);
		const ro = new ResizeObserver(notifyKeyboardBox);
		ro.observe(el);
		notifyKeyboardBox();
		return () => {
			ro.disconnect();
			shown.delete(el);
			notifyKeyboardBox();
		};
	}, [ref]);
	// Moved to another place by a render, at the same size.
	useLayoutEffect(notifyKeyboardBox);
}
