/**
 * A quantity as a row of slanted segments lit in the key colour: never a state
 * colour, because how much is not how things stand. Fine enough that 62 and
 * 68 differ, and the segment the value ends in is lit by its share, so a
 * value never rounds to a neighbour's look.
 */
export function SegmentMeter({
	value,
	segments = 24,
	label,
	className = "",
}: {
	/** 0..1; clamped. */
	value: number;
	segments?: number;
	/** Read aloud; without it the meter is decoration beside a number. */
	label?: string;
	className?: string;
}) {
	const lit = Math.min(Math.max(value, 0), 1) * segments;
	const a11y = label
		? { role: "meter", "aria-label": label, "aria-valuenow": Math.round(value * 100), "aria-valuemin": 0, "aria-valuemax": 100 }
		: { "aria-hidden": true };
	return (
		<span {...a11y} className={`flex h-2.5 -skew-x-[14deg] gap-[2px] ${className}`}>
			{Array.from({ length: segments }, (_, i) => {
				const share = Math.min(Math.max(lit - i, 0), 1);
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: the segments are a fixed row
					<span key={i} className="relative flex-1 bg-th-tint/[0.08]">
						{share > 0 && (
							<span className="absolute inset-0 bg-key" style={{ opacity: share }} />
						)}
					</span>
				);
			})}
		</span>
	);
}
