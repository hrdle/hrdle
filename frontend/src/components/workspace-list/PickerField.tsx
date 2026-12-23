import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

export const FIELD_CLASS =
	"flex min-h-tap items-center gap-2 rounded-control border border-th-border bg-th-bg px-3 text-left text-body text-th-text focus:outline-none focus-visible:border-th-text-muted";

/**
 * A setting of the new session shown as its value, opening a sheet to change
 * it: a labelled field in a column of them, or a chip in a row.
 */
export function PickerField({
	label,
	labelId,
	valueId,
	value,
	hint,
	compact,
	open,
	onOpen,
	testId,
	icon,
}: {
	label: string;
	labelId: string;
	valueId: string;
	value: ReactNode;
	hint?: string;
	compact: boolean;
	/** Whether its sheet is open; left out for a field that opens none. */
	open?: boolean;
	onOpen: () => void;
	testId?: string;
	/** In place of the chevron. */
	icon?: ReactNode;
}) {
	return (
		<div className={compact ? "min-w-0" : ""}>
			<div className={compact ? "sr-only" : "mb-1 flex items-baseline justify-between gap-2 text-caption text-th-text-secondary"}>
				<span id={labelId}>{label}</span>
				{hint && !compact && <span className="truncate text-th-text-muted">{hint}</span>}
			</div>
			<button
				type="button"
				aria-labelledby={`${labelId} ${valueId}`}
				aria-haspopup={open === undefined ? undefined : "dialog"}
				aria-expanded={open}
				onClick={onOpen}
				data-testid={testId}
				className={`${FIELD_CLASS} ${compact ? "max-w-full" : "w-full"}`}
			>
				<span id={valueId} className="min-w-0 flex-1 truncate">
					{value}
				</span>
				{icon ?? <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-muted" />}
			</button>
		</div>
	);
}
