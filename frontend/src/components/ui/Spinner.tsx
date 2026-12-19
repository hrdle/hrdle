import type { ReactNode } from "react";
import { Lamp, type LampSize } from "../Lamp";

/**
 * Something that is not an agent is busy: a file loading, a list fetching.
 * The lamp's sweep in grey, so it is never mistaken for an agent working,
 * which is the one sweep drawn red. Under reduced motion it holds still with
 * the centre lit, as every lamp does.
 *
 * Not a live region: one that appears already holding its words is not read
 * by most screen readers. The place that waits says so instead - aria-busy on
 * the region being filled, or role="status" on a container that stays while
 * its words change.
 */
export function Spinner({
	label,
	children,
	size = "sm",
	className = "",
}: {
	/** What is busy, read aloud. Shown beside the lamp when there are no children. */
	label: string;
	/** Words beside the lamp, when they say more than `label`. */
	children?: ReactNode;
	size?: LampSize;
	className?: string;
}) {
	const text = children ?? label;
	return (
		<span className={`inline-flex items-center gap-2.5 text-body text-th-text-secondary ${className}`}>
			<Lamp state="working" scan="idle" size={size} />
			<span>{text}</span>
			{children !== undefined && <span className="sr-only">{label}</span>}
		</span>
	);
}
