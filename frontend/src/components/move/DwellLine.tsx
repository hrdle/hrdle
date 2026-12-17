import { DWELL_MS } from "../../services/move-drag";

/** Fills while something is held over a place that opens if it stays. */
export function DwellLine() {
	return (
		<span
			aria-hidden="true"
			className="move-dwell absolute inset-x-0 bottom-0 h-[3px] origin-left bg-blue-500"
			style={{ animationDuration: `${DWELL_MS}ms` }}
		/>
	);
}
