import type { Rect } from "../../utils/block-move";

const W = 30;
const H = 20;

/** How a window is split, small enough for a button, with one block picked out. */
export function SplitMap({ areas, marked }: { areas: Map<string, Rect>; marked?: string }) {
	return (
		<svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="shrink-0" aria-hidden="true">
			{[...areas].map(([id, r]) => (
				<rect
					key={id}
					x={r.x * W + 0.75}
					y={r.y * H + 0.75}
					width={Math.max(1, r.width * W - 1.5)}
					height={Math.max(1, r.height * H - 1.5)}
					rx={1}
					className={id === marked ? "fill-th-text-secondary" : "fill-th-tint/20"}
				/>
			))}
		</svg>
	);
}
