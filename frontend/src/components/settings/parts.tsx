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
export function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
			<span className="text-sm text-th-text">{label}</span>
			<div className="ml-auto">{children}</div>
		</div>
	);
}
