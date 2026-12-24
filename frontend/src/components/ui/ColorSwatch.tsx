import { Ban } from "lucide-react";

/**
 * One color of a row to choose from. The disc shows the color as chosen in
 * every theme, or there would be nothing to choose between; the ring says
 * which one is set.
 */
export function ColorSwatch({
	color,
	label,
	selected,
	onClick,
}: {
	/** Left out for the choice of no color. */
	color?: string;
	/** Read aloud, and shown on hover. */
	label: string;
	selected: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={selected}
			aria-label={label}
			title={label}
			className="grid h-tap w-tap place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text"
		>
			<span
				className={`grid h-7 w-7 place-items-center rounded-full border-2 text-th-text-muted transition-transform ${
					selected ? "scale-110 border-th-text" : color ? "border-transparent" : "border-th-border"
				}`}
				style={{ backgroundColor: color }}
			>
				{!color && <Ban aria-hidden="true" className="h-4 w-4" />}
			</span>
		</button>
	);
}
