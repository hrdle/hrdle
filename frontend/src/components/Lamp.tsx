import { useLayoutEffect, useRef } from "react";
import type { BoardGroup } from "../../../shared/board-groups";
import { ONE_STILL, stillLevel, watchLamp } from "../utils/lamp-clock";
import {
	BAND_BOX,
	LAMP_SEGMENTS,
	ONE_BOX,
	ONE_PATH,
	segmentPath,
} from "../utils/lamp-geometry";

export type LampState = BoardGroup;
export type LampSize = "sm" | "md" | "lg";

/** Height in px of the band, and of the lone segment beside a row's name. */
const BAND_HEIGHT: Record<LampSize, number> = { sm: 8, md: 12, lg: 16 };
const ONE_HEIGHT: Record<LampSize, number> = { sm: 11, md: 14, lg: 18 };

const SEGMENTS = Array.from({ length: LAMP_SEGMENTS }, (_, i) => i);
const ALL_SEGMENTS = SEGMENTS.map((i) => segmentPath(i)).join("");
const NEEDS_YOU_SEGMENTS = [0, 1, LAMP_SEGMENTS - 2, LAMP_SEGMENTS - 1];

const LIGHT: Record<Exclude<LampState, "idle">, { fill: string; glow: string }> = {
	needsYou: { fill: "var(--lamp-amber)", glow: "glow-amber" },
	working: { fill: "var(--lamp)", glow: "glow-lamp" },
	unseen: { fill: "var(--key)", glow: "glow-key" },
};
/** A sweep that is not an agent's: loading, drawn grey and without glow. */
const IDLE_SCAN = { fill: "var(--lamp-idle)", glow: "" };

export interface LampProps {
	state: LampState;
	/** `band`: the icon's eleven segments. `single`: one, for a row with no room. */
	variant?: "band" | "single";
	size?: LampSize;
	/**
	 * Whose sweep a working lamp is: an agent's (`lamp`, red) or anything else's
	 * (`idle`, grey). A working lamp carries it as `data-scan`, so a count of
	 * agents at work can leave loading out.
	 */
	scan?: "lamp" | "idle";
	/** Names the state for a screen reader; without it the lamp is decoration. */
	label?: string;
	/**
	 * The state as last reported, by a server that has stopped answering: a
	 * working lamp is drawn still, so it does not look like work going on.
	 */
	still?: boolean;
	className?: string;
}

/**
 * A state as the icon's lamp. Needs you lights both ends amber and holds
 * still; Working sweeps; Done · unseen lights the last segment; Idle is dark.
 * Where a segment is lit says the state as much as its colour does, which is
 * what lets Mono, where every lamp is white, still be read.
 */
export function Lamp({
	state,
	variant = "band",
	size = "md",
	scan = "lamp",
	label,
	still = false,
	className = "",
}: LampProps) {
	const ref = useRef<HTMLSpanElement>(null);
	const moving = state === "working" && !still;

	// Re-watched when what is lit changes, so a lamp that starts working
	// joins the clock rather than sweeping from wherever it was drawn.
	// biome-ignore lint/correctness/useExhaustiveDependencies: variant and scan redraw the lit paths, whose new animations must be put back on the clock.
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el || !moving) return;
		return watchLamp(el);
	}, [moving, variant, scan]);

	const light = state === "idle" ? null : state === "working" && scan === "idle" ? IDLE_SCAN : LIGHT[state];
	const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };

	if (variant === "single") {
		const h = ONE_HEIGHT[size];
		const w = (h * ONE_BOX.width) / ONE_BOX.height;
		const viewBox = `0 0 ${ONE_BOX.width} ${ONE_BOX.height}`;
		return (
			<span
				ref={ref}
				{...a11y}
				data-lamp={state}
				data-scan={moving ? scan : undefined}
				className={`relative inline-block shrink-0 ${className}`}
				style={{ width: w, height: h }}
			>
				<svg viewBox={viewBox} width={w} height={h} className="absolute inset-0 overflow-visible" aria-hidden="true">
					<path
						d={ONE_PATH}
						fill={state === "unseen" ? "none" : "var(--lamp-off)"}
						stroke={state === "unseen" ? "var(--key)" : "none"}
						strokeWidth={state === "unseen" ? ONE_BOX.width * 0.32 : 0}
					/>
				</svg>
				{light && state !== "unseen" && (
					<svg
						viewBox={viewBox}
						width={w}
						height={h}
						className={`absolute inset-0 overflow-visible ${light.glow}`}
						aria-hidden="true"
					>
						<path
							d={ONE_PATH}
							fill={light.fill}
							data-one-sweep={moving ? "" : undefined}
							style={{ opacity: state === "working" ? ONE_STILL : 1 }}
						/>
					</svg>
				)}
			</span>
		);
	}

	const h = BAND_HEIGHT[size];
	const w = (h * BAND_BOX.width) / BAND_BOX.height;
	const viewBox = `${BAND_BOX.x} ${BAND_BOX.y} ${BAND_BOX.width} ${BAND_BOX.height}`;
	const lit: { i: number; opacity: number }[] =
		state === "needsYou"
			? NEEDS_YOU_SEGMENTS.map((i) => ({ i, opacity: 1 }))
			: state === "unseen"
				? [{ i: LAMP_SEGMENTS - 1, opacity: 1 }]
				: state === "working"
					? SEGMENTS.map((i) => ({ i, opacity: stillLevel(i) }))
					: [];

	return (
		<span
			ref={ref}
			{...a11y}
			data-lamp={state}
			data-scan={moving ? scan : undefined}
			className={`relative inline-block shrink-0 ${className}`}
			style={{ width: w, height: h }}
		>
			<svg viewBox={viewBox} width={w} height={h} className="absolute inset-0" aria-hidden="true">
				<path d={ALL_SEGMENTS} fill="var(--lamp-off)" />
			</svg>
			{light && (
				<svg
					viewBox={viewBox}
					width={w}
					height={h}
					className={`absolute inset-0 overflow-visible ${light.glow}`}
					aria-hidden="true"
				>
					{lit.map(({ i, opacity }) => (
						<path
							key={i}
							d={segmentPath(i)}
							fill={light.fill}
							data-sweep={moving ? i : undefined}
							style={{ opacity }}
						/>
					))}
				</svg>
			)}
		</span>
	);
}
