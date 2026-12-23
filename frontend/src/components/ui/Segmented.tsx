export interface SegmentedOption<T> {
	value: T;
	label: string;
	/** The segment a tutorial step points at. */
	onboarding?: string;
}

/**
 * One choice of a few, all in view. A segment is drawn 38 high inside a 3px
 * well; the well's edge belongs to the segment beside it, so a finger still
 * has 44.
 */
export function Segmented<T extends string | number>({
	label,
	value,
	options,
	onChange,
	block = false,
	className = "",
}: {
	/** The group's name, read aloud. */
	label: string;
	value: T;
	options: readonly SegmentedOption<T>[];
	onChange: (value: T) => void;
	/** Stretch across the row, the segments sharing it. */
	block?: boolean;
	className?: string;
}) {
	return (
		<fieldset
			aria-label={label}
			className={`m-0 min-w-0 border-0 ${block ? "flex" : "inline-flex"} items-stretch rounded-control bg-th-bg p-[3px] light:bg-th-surface-active/60 ${className}`}
		>
			{options.map((opt) => {
				const on = opt.value === value;
				return (
					<button
						key={String(opt.value)}
						type="button"
						aria-pressed={on}
						data-onboarding={opt.onboarding}
						onClick={() => onChange(opt.value)}
						className={`relative min-h-[38px] min-w-tap rounded-[7px] px-3 text-body transition-colors before:absolute before:inset-x-0 before:-inset-y-[3px] before:content-[''] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text ${
							block ? "flex-1" : ""
						} ${
							on
								? "bg-th-surface-active font-semibold text-th-text light:bg-th-bg light:shadow-float"
								: "text-th-text-muted hover:text-th-text-soft"
						}`}
					>
						{opt.label}
					</button>
				);
			})}
		</fieldset>
	);
}
