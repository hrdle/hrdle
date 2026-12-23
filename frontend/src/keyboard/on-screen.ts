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

/** A keyboard taking over from another within this long is the same one still up: focus went from field to field. */
const HANDOVER_MS = 150;
let goneAt = Number.NEGATIVE_INFINITY;
/** It has just come up, and nothing has slid it in yet. */
let arriving = false;

/**
 * Slides the keyboard in from the edge it sits at, when it was not up already.
 * What moves is the nearest `data-keyboard-slides` around `keys`: the keyboard's
 * own surface, or (`with`) what stands on it and rides up with it. The boxes the
 * layout measures are outside of what moves, so they are in place from the start.
 */
export function slideKeyboardIn(keys: HTMLElement): void {
	if (!arriving) return;
	arriving = false;
	const el = keys.closest<HTMLElement>("[data-keyboard-slides]");
	if (!el) return;
	const rides = el.dataset.keyboardSlides === "with";
	const down = !keys.closest('[data-docked-keyboard^="top"]');
	slide(el, "keyboardIn", rides ? `${keys.offsetHeight}px` : down ? "100%" : "-100%", notifyKeyboardBox);
}

/** Slides `el` in from `by`, or out to it, and then calls `after`: at once under reduced motion. */
function slide(el: HTMLElement, way: "keyboardIn" | "keyboardOut", by: string, after: () => void): void {
	el.style.setProperty("--keyboard-by", by);
	el.dataset[way] = "";
	const running = el.getAnimations().find((a) => a instanceof CSSAnimation && a.animationName.startsWith("keyboard-"));
	const done = () => {
		// A later slide of the same element has taken over.
		if (running && el.getAnimations().some((a) => a !== running && a instanceof CSSAnimation)) return;
		delete el.dataset[way];
		el.style.removeProperty("--keyboard-by");
		after();
	};
	if (running) running.finished.then(done, done);
	else done();
}

/** The keyboard as it was when it was taken off the page, to be slid out in its place. */
interface Look {
	at: number;
	frame: HTMLElement;
	surface: HTMLElement;
	height: number;
	/** What stood on it, and where. */
	rider: { el: HTMLElement; top: number } | null;
	up: boolean;
}

let look: Look | null = null;
let leaving: HTMLElement | null = null;

/**
 * Remembers how the keyboard looks as `keys` is about to go. The slot around it
 * can go a render later, empty by then.
 */
export function keepKeyboardLook(keys: HTMLElement): void {
	const el = keys.closest<HTMLElement>("[data-keyboard-slides]");
	if (!el) return;
	const rides = el.dataset.keyboardSlides === "with";
	const from = rides ? keys : el;
	const box = from.getBoundingClientRect();
	if (box.height === 0) return;
	const slot = keys.closest<HTMLElement>("[data-docked-keyboard]");
	const up = !!slot?.dataset.dockedKeyboard?.startsWith("top");
	const surface = from.cloneNode(true) as HTMLElement;
	surface.style.margin = "0";
	delete surface.dataset.keyboardIn;
	const frame = document.createElement("div");
	frame.inert = true;
	frame.dataset.keyboardLeaving = "";
	// Its rows are spaced by whether they are in a slot.
	if (slot) frame.dataset.dockedKeyboard = slot.dataset.dockedKeyboard;
	Object.assign(frame.style, {
		position: "fixed",
		left: `${box.left}px`,
		top: `${box.top}px`,
		width: `${box.width}px`,
		height: `${box.height}px`,
		pointerEvents: "none",
		zIndex: keys.closest("[data-field-keyboard]") ? "10050" : "20",
		// Behind its own edge, not over what is past it.
		clipPath: up ? "inset(0 -50px -50px)" : "inset(-50px -50px 0)",
	});
	frame.append(surface);
	look = {
		at: performance.now(),
		frame,
		surface,
		height: box.height,
		rider: rides ? { el, top: el.getBoundingClientRect().top } : null,
		up,
	};
}

/** Slides out what the keyboard looked like, once it is off the page and nothing has taken its place. */
function slideKeyboardOut(): void {
	const was = look;
	look = null;
	if (!was || shown.size > 0 || performance.now() - was.at > HANDOVER_MS) return;
	leaving?.remove();
	const { frame, surface, rider } = was;
	leaving = frame;
	document.body.append(frame);
	// What stood on it goes down with it, by as much as it was lowered.
	const fell = rider?.el.isConnected ? rider.el.getBoundingClientRect().top - rider.top : 0;
	if (rider && fell > 0) slide(rider.el, "keyboardIn", `${-fell}px`, notifyKeyboardBox);
	const by = fell > 0 ? fell : was.height;
	slide(surface, "keyboardOut", `${was.up ? -by : by}px`, () => {
		frame.remove();
		if (leaving === frame) leaving = null;
	});
}

/** Counts `ref`'s element as part of the keyboard for as long as it is mounted. */
export function useKeyboardOnScreen(ref: RefObject<Element | null>): void {
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		if (shown.size === 0 && performance.now() - goneAt > HANDOVER_MS) arriving = true;
		leaving?.remove();
		leaving = null;
		shown.add(el);
		const ro = new ResizeObserver(notifyKeyboardBox);
		ro.observe(el);
		notifyKeyboardBox();
		return () => {
			ro.disconnect();
			shown.delete(el);
			if (shown.size > 0) return notifyKeyboardBox();
			goneAt = performance.now();
			// After this render has laid the page out without it, and before it is painted.
			queueMicrotask(slideKeyboardOut);
			notifyKeyboardBox();
		};
	}, [ref]);
	// Moved to another place by a render, at the same size.
	useLayoutEffect(notifyKeyboardBox);
}
