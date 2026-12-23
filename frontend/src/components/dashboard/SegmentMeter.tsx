const SEGMENTS = 24;

/**
 * A quantity as a row of slanted segments lit in the key colour: never a state
 * colour, because how much is not how things stand. Fine enough that 62 and
 * 68 differ, and the segment the value ends in is lit by its share, so a
 * value never rounds to a neighbour's look. Decoration beside a number, so it
 * is hidden from a screen reader.
 */
export function SegmentMeter({
	value,
}: {
	/** 0..1; clamped. */
	value: number;
}) {
	const lit = Math.min(Math.max(value, 0), 1) * SEGMENTS;
	return (
		<span aria-hidden="true" className="flex h-2.5 -skew-x-[14deg] gap-[2px]">
			{Array.from({ length: SEGMENTS }, (_, i) => {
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
