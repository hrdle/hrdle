import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const GAP = 6;
/** The most of the screen's height it covers. */
const MOST = 0.4;

/**
 * Every candidate, over what is above the keyboard, so that the keys stay
 * there to type on with. Seen through, as it lies on the field and the
 * conversation. `beside` is what it is as wide as; `keyboard` what it stands on.
 */
export function CandidatePanel({
	beside,
	keyboard,
	strayMs,
	children,
}: {
	beside: RefObject<HTMLElement | null>;
	keyboard: RefObject<HTMLElement | null>;
	/** How long it goes on taking touches once a word is picked: a second one is not for what was behind it. */
	strayMs: number;
	children: ReactNode;
}) {
	const el = useRef<HTMLDivElement>(null);
	const [shield, setShield] = useState(false);
	const height = useRef(0);
	useEffect(() => {
		if (!shield) return;
		const timer = window.setTimeout(() => setShield(false), strayMs);
		return () => window.clearTimeout(timer);
	}, [shield, strayMs]);

	// Of every render: the keyboard moves with its slot, and the words come in pieces.
	useLayoutEffect(() => {
		const [panel, across, keys] = [el.current, beside.current, keyboard.current];
		if (!panel) return;
		// With the words gone it stays as large as they made it.
		panel.style.height = children ? "auto" : `${height.current}px`;
		if (!across || !keys || !children) return;
		const { left, width } = across.getBoundingClientRect();
		const { top, bottom } = keys.getBoundingClientRect();
		const above = top >= window.innerHeight - bottom;
		const room = (above ? top : window.innerHeight - bottom) - GAP * 2;
		Object.assign(panel.style, {
			left: `${left + GAP}px`,
			width: `${width - GAP * 2}px`,
			top: above ? "auto" : `${bottom + GAP}px`,
			bottom: above ? `${window.innerHeight - top + GAP}px` : "auto",
			maxHeight: `${Math.min(room, window.innerHeight * MOST)}px`,
		});
		height.current = panel.offsetHeight;
		panel.querySelector("[data-chosen]")?.scrollIntoView({ block: "nearest" });
	});

	if (!children && !shield) return null;
	return createPortal(
		<div
			ref={el}
			data-candidate-panel={children ? "" : undefined}
			data-keeps-keyboard
			aria-hidden={!children || undefined}
			onClickCapture={(e) => {
				if ((e.target as Element).closest("button")) setShield(true);
			}}
			className={`fixed z-[10055] flex touch-pan-y select-none flex-wrap content-start gap-1.5 overflow-y-auto overscroll-contain rounded-2xl p-2 [&_button]:max-w-full [&_button]:overflow-hidden [&_button]:text-ellipsis ${
				children ? "border border-th-text/30 bg-th-surface/60 shadow-xl" : ""
			}`}
		>
			{children}
		</div>,
		document.body,
	);
}
