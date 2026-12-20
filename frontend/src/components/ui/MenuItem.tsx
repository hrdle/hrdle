import { Check } from "lucide-react";
import type { ReactNode } from "react";

/**
 * One row of a sheet's menu: a verb, optionally a line under it saying what it
 * does. Full width and 44 at the least, since a menu is read top to bottom by
 * a thumb.
 */
export function MenuItem({
	children,
	hint,
	icon,
	danger = false,
	disabled = false,
	selected,
	onClick,
}: {
	children: ReactNode;
	hint?: ReactNode;
	icon?: ReactNode;
	/** The verb cannot be taken back. Red words, as on a danger button. */
	danger?: boolean;
	disabled?: boolean;
	/**
	 * The row is one choice of a list rather than a verb: a check at its end
	 * when chosen, and focus starts on it when the sheet opens. Left out, the
	 * row is a verb and draws no check.
	 */
	selected?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			disabled={disabled}
			aria-pressed={selected}
			data-autofocus={selected || undefined}
			onClick={onClick}
			className={`flex min-h-tap w-full items-center gap-3 rounded-control px-3 py-2 text-left text-title transition-colors hover:bg-th-surface-hover active:bg-th-surface-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text disabled:cursor-not-allowed disabled:opacity-45 [&_svg]:h-[18px] [&_svg]:w-[18px] [&_svg]:shrink-0 ${
				// Mono and Phosphor give danger no hue, so the row is told by its weight.
				danger ? "text-danger mono:font-semibold phosphor:font-semibold" : "text-th-text"
			} ${selected ? "font-semibold" : ""}`}
		>
			{icon && <span className={danger ? "" : "text-th-text-secondary"}>{icon}</span>}
			<span className="min-w-0 flex-1">
				{children}
				{hint && <span className="block text-caption text-th-text-muted">{hint}</span>}
			</span>
			{selected && <Check aria-hidden="true" className="text-th-text" />}
		</button>
	);
}
