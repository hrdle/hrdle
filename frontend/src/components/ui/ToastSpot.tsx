import { type ReactNode, useLayoutEffect, useRef } from "react";
import { keyboardBox, subscribeKeyboardBox } from "../../keyboard/on-screen";
import type { Box } from "../../utils/keyboard-cover";
import { overlap, placeToast } from "./toast-place";

/** The toasts up, oldest first: one that comes later goes round those before it. */
const spots = new Set<HTMLElement>();

/** The header on screen: `data-keep-clear="header"` marks each layout's, and only one is drawn. */
function headerBox(): Box | null {
	for (const el of document.querySelectorAll('[data-keep-clear="header"]')) {
		const box = el.getBoundingClientRect();
		if (box.width > 0 && box.height > 0) return box;
	}
	return null;
}

function focusedField(): Box | null {
	const el = document.activeElement;
	// xterm's own field is a stand-in for the pane, and moves with its cursor.
	if (!el?.matches("input, textarea") || el.classList.contains("xterm-helper-textarea")) return null;
	return (el.closest('[data-keep-clear="field"]') ?? el).getBoundingClientRect();
}

/**
 * Everything is measured and moved in one go, so nothing is painted in
 * between. Where the toasts do not all fit under the header, they are placed
 * again from the top of the screen, over it.
 */
function placeAll() {
	const keyboard = keyboardBox();
	const header = keyboard && headerBox();
	const field = keyboard && focusedField();
	if (!placeSpots(keyboard, field, header, false) && header) placeSpots(keyboard, field, null, true);
}

/** Only a scroll that carries the field: a pane or a list beside it scrolls on its own, and often. */
function onScroll(e: Event) {
	const field = document.activeElement;
	if (e.target !== field && (e.target as Node).contains(field) && keyboardBox()) placeAll();
}

/** Whether every toast came out clear of everything. */
function placeSpots(keyboard: Box | null, field: Box | null, header: Box | null, pack: boolean): boolean {
	const others: Box[] = [];
	let clear = true;
	for (const el of spots) {
		el.removeAttribute("style");
		const heightAt = (width: number) => {
			Object.assign(el.style, { width: `${width}px`, maxWidth: "none", right: "auto" });
			const fits = [...el.children].every((c) => c.scrollWidth <= c.clientWidth);
			const { height } = el.getBoundingClientRect();
			el.removeAttribute("style");
			return fits ? height : null;
		};
		const place = placeToast({
			own: el.getBoundingClientRect(),
			keyboard,
			header,
			field,
			others,
			screen: { width: window.innerWidth, height: window.innerHeight },
			heightAt,
			pack,
		});
		if (place) {
			Object.assign(el.style, {
				left: `${place.left}px`,
				top: `${place.top}px`,
				width: `${place.width}px`,
				maxWidth: "none",
				right: "auto",
				bottom: "auto",
				translate: "none",
			});
		}
		const box = el.getBoundingClientRect();
		if ([keyboard, header, field, ...others].some((b) => b && overlap(box, b) > 0)) clear = false;
		others.push(box);
	}
	return clear;
}

/**
 * Where a toast stands: at the place `className` gives it, unless Hrdle's
 * keyboard or another toast is there (`placeToast`). Every toast goes through
 * this one, so all of them get out of the way alike.
 */
export function ToastSpot({ className, children, ...attrs }: { className: string; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		spots.add(el);
		const unsubscribe = subscribeKeyboardBox(placeAll);
		window.addEventListener("resize", placeAll);
		// The field being typed into changes, grows with its text, and scrolls.
		document.addEventListener("focusin", placeAll);
		document.addEventListener("input", placeAll);
		document.addEventListener("scroll", onScroll, true);
		return () => {
			unsubscribe();
			window.removeEventListener("resize", placeAll);
			document.removeEventListener("focusin", placeAll);
			document.removeEventListener("input", placeAll);
			document.removeEventListener("scroll", onScroll, true);
			spots.delete(el);
			placeAll();
		};
	}, []);
	useLayoutEffect(placeAll);

	return (
		<div {...attrs} ref={ref} className={`pointer-events-none fixed ${className}`}>
			{children}
		</div>
	);
}
