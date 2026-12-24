import { type Ref, useImperativeHandle, useState } from "react";
import { createPortal } from "react-dom";
import { POP_RADIUS, type Pop, popCenter, type ShowPop } from "./pressable";

/** Where each character sits from the guide's middle, in px, for [center, left, up, right, down]. */
const SLOTS: ReadonlyArray<readonly [number, number]> = [
	[0, 0],
	[-30, 0],
	[0, -30],
	[30, 0],
	[0, 30],
];

/**
 * What a pressed key types, drawn above the finger. It keeps its own state,
 * because a press would otherwise draw the whole keyboard again to show it.
 */
export function FlickGuide({ ref }: { ref: Ref<ShowPop> }) {
	const [pop, setPop] = useState<Pop | null>(null);
	useImperativeHandle(ref, () => setPop, []);
	if (!pop) return null;
	const { x, y } = popCenter(pop, window.innerWidth);
	// Above every layer a keyboard is drawn in, a field's over a dialog (10050) included.
	return createPortal(
		<div
			data-testid="flick-pop"
			aria-hidden
			className={`pointer-events-none fixed z-[10060] rounded-full border border-th-text/30 font-semibold text-th-text ${
				pop.clear ? "bg-th-surface-active/45" : "bg-th-surface-active shadow-xl"
			}`}
			style={{
				left: x - POP_RADIUS,
				top: y - POP_RADIUS,
				width: POP_RADIUS * 2,
				height: POP_RADIUS * 2,
			}}
		>
			{pop.chars.map((c, i) => {
				if (!c) return null;
				const on = i > 0 && i === pop.dir;
				const word = [...c].length > 1;
				return (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: the slot is the identity
						key={i}
						data-on={on || undefined}
						className={`absolute left-1/2 top-1/2 grid h-[30px] min-w-[30px] place-items-center whitespace-nowrap rounded-full leading-none ${
							word ? "px-1.5 text-[12px]" : i === 0 ? "text-[26px]" : on ? "text-[20px]" : "text-[17px]"
						} ${on ? `z-10 text-th-bg ${pop.clear ? "bg-th-text/70" : "bg-th-text"}` : ""}`}
						style={{
							transform: `translate(calc(-50% + ${SLOTS[i][0]}px), calc(-50% + ${SLOTS[i][1]}px))`,
						}}
					>
						{/* ゛ and ゜ are drawn in the top left of their square. */}
						{/^[゛゜]/.test(c) ? <span className="translate-x-[0.3em] translate-y-[0.3em]">{c}</span> : c}
					</span>
				);
			})}
		</div>,
		document.body,
	);
}
