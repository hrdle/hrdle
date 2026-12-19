import type { ReactNode } from "react";

export function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="space-y-1.5">
			<h2 className="px-1 text-xs font-medium text-th-text-muted">{title}</h2>
			<div className="divide-y divide-th-border overflow-hidden rounded-xl border border-th-border-dim bg-th-surface">
				{children}
			</div>
		</section>
	);
}

/** A setting's name on the left, its control on the right; wraps on a phone. */
export function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
	return (
		<div className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
			{hint ? (
				<span className="min-w-0 flex-1 basis-48">
					<span className="block text-sm text-th-text">{label}</span>
					<span className="mt-0.5 block text-xs text-th-text-muted">{hint}</span>
				</span>
			) : (
				<span className="text-sm text-th-text">{label}</span>
			)}
			<div className="ml-auto">{children}</div>
		</div>
	);
}

export function Segmented<T extends string | number>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: T;
	options: { value: T; label: string }[];
	onChange: (value: T) => void;
}) {
	return (
		<fieldset
			className="inline-flex items-center rounded-lg border-0 bg-th-tint/[0.05] p-0.5"
			aria-label={label}
		>
			{options.map((opt) => {
				const active = opt.value === value;
				return (
					<button
						key={String(opt.value)}
						type="button"
						onClick={() => onChange(opt.value)}
						aria-pressed={active}
						className={`min-h-8 rounded-md px-3 text-[13px] transition-colors ${
							active
								? "bg-th-surface-active font-medium text-th-text light:bg-th-bg light:shadow-sm"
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
