import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Field } from "./field";

/** The height of each field's text with the word being composed in it. */
const heights = new WeakMap<Field, number>();

/** How tall `field`'s text is with what is being composed in it, for a field that grows with its text. */
export const composedHeight = (field: Field): number => heights.get(field) ?? 0;

/** What decides where a field breaks its lines, and how its text looks. */
const SAME = [
	"fontFamily",
	"fontSize",
	"fontWeight",
	"fontStyle",
	"fontFeatureSettings",
	"letterSpacing",
	"lineHeight",
	"textAlign",
	"textIndent",
	"textTransform",
	"tabSize",
	"wordBreak",
	"overflowWrap",
	"lineBreak",
	"direction",
	"color",
	"borderRadius",
] as const;

/** Lays `sheet` over `field`, its lines breaking where the field's do. */
function layOver(field: Field, sheet: HTMLElement, text: HTMLElement) {
	const from = getComputedStyle(field);
	for (const name of SAME) sheet.style[name] = from[name];
	const px = (value: string) => Number.parseFloat(value) || 0;
	const [top, bottom, left] = [from.borderTopWidth, from.borderBottomWidth, from.borderLeftWidth].map(px);
	Object.assign(sheet.style, {
		left: `${field.offsetLeft + left}px`,
		top: `${field.offsetTop + top}px`,
		// Without its scroll bar.
		width: `${field.clientWidth}px`,
		height: `${field.offsetHeight - top - bottom}px`,
	});
	text.style.padding = from.padding;
	if (field instanceof HTMLInputElement) {
		// One line, which a field centres whatever its line height.
		sheet.style.lineHeight = `${field.clientHeight - px(from.paddingTop) - px(from.paddingBottom)}px`;
	}
}

/**
 * The word being composed, shown in the field at the caret as a system
 * keyboard shows it. The field's own text is left as it is, since what is in
 * it is saved as a draft, searched for and sent: this is drawn over it, with
 * the same text around the word, and the field's own hidden meanwhile
 * (`data-composing` in `index.css`).
 */
export function ComposingText({ field, children }: { field: Field; children: string }) {
	const sheet = useRef<HTMLDivElement>(null);
	const text = useRef<HTMLDivElement>(null);
	const word = useRef<HTMLSpanElement>(null);
	const [, again] = useState(0);
	const start = field.selectionStart ?? field.value.length;
	const end = field.selectionEnd ?? start;

	useLayoutEffect(() => {
		field.setAttribute("data-composing", "");
		const redraw = () => again((n) => n + 1);
		const size = new ResizeObserver(redraw);
		size.observe(field);
		field.addEventListener("input", redraw);
		// The caret moved by a tap: the word goes in there.
		document.addEventListener("selectionchange", redraw);
		return () => {
			size.disconnect();
			field.removeEventListener("input", redraw);
			document.removeEventListener("selectionchange", redraw);
			field.removeAttribute("data-composing");
			heights.delete(field);
		};
	}, [field]);

	useLayoutEffect(() => {
		const [s, t, w] = [sheet.current, text.current, word.current];
		if (!s || !t || !w) return;
		layOver(field, s, t);
		heights.set(field, t.offsetHeight);
		// As far as the field is scrolled, and on to the word where that is out of sight.
		s.scrollTop = field.scrollTop;
		s.scrollLeft = field.scrollLeft;
		const [box, at] = [s.getBoundingClientRect(), w.getBoundingClientRect()];
		if (at.bottom > box.bottom) s.scrollTop += at.bottom - box.bottom;
		else if (at.top < box.top) s.scrollTop -= box.top - at.top;
		if (at.right > box.right) s.scrollLeft += at.right - box.right;
	});

	if (!field.parentElement) return null;
	const oneLine = field instanceof HTMLInputElement;
	return createPortal(
		<div ref={sheet} aria-hidden="true" className="pointer-events-none absolute z-[1] overflow-hidden">
			<div ref={text} className={oneLine ? "w-max min-w-full whitespace-pre" : "whitespace-pre-wrap [overflow-wrap:break-word]"}>
				{field.value.slice(0, start)}
				<span ref={word} data-composing-text className="border-r-2 border-current underline decoration-1 underline-offset-4">
					{children}
				</span>
				{field.value.slice(end)}
				{/* A last line that is empty has no height of its own. */}
				{"\u200b"}
			</div>
		</div>,
		field.parentElement,
	);
}
