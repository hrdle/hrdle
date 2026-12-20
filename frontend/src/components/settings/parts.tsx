import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

/**
 * Where a setting takes effect. `device` is this browser alone, `server` every
 * device that reaches this server, `both` a page holding groups of each.
 */
export type SettingScope = "device" | "server" | "both";

export function ScopeTag({ scope, className = "" }: { scope: SettingScope; className?: string }) {
	const { t } = useTranslation();
	return (
		<span
			className={`inline-flex shrink-0 items-center rounded-chip border px-1.5 py-px text-caption font-medium whitespace-nowrap ${
				scope === "server"
					? "border-th-text-muted text-th-text-soft"
					: "border-th-border text-th-text-muted"
			} ${className}`}
		>
			{t(`settings.scope.${scope}`)}
		</span>
	);
}

/** A titled box of rows, tagged with where its settings take effect. */
export function Group({
	title,
	scope,
	children,
	plain = false,
}: {
	title?: string;
	scope?: SettingScope;
	children: ReactNode;
	/** No box: for content that draws its own (the theme cards). */
	plain?: boolean;
}) {
	return (
		<section className="space-y-2">
			{(title || scope) && (
				<div className="flex items-baseline gap-2.5 px-1">
					{title && <h3 className="text-body font-semibold text-th-text">{title}</h3>}
					{scope && <ScopeTag scope={scope} />}
				</div>
			)}
			{plain ? (
				children
			) : (
				<div className="divide-y divide-th-border-dim overflow-hidden rounded-card border border-th-border-dim bg-th-surface">
					{children}
				</div>
			)}
		</section>
	);
}

/**
 * A setting's name on the left and its control on the right. `stack` puts a
 * wide control (four segments) under the name, where a phone has the width.
 */
export function Row({
	label,
	hint,
	children,
	stack = false,
}: {
	label: ReactNode;
	hint?: ReactNode;
	children?: ReactNode;
	stack?: boolean;
}) {
	return (
		<div
			className={`flex min-h-14 gap-x-4 gap-y-2.5 px-4 py-2.5 ${
				stack ? "flex-col justify-center" : "flex-wrap items-center"
			}`}
		>
			{/* basis is a width only in a row; stacked it would be a height. */}
			<div className={stack ? "min-w-0" : "min-w-0 flex-1 basis-48"}>
				<div className="text-title text-th-text">{label}</div>
				{hint && <div className="mt-0.5 text-body text-th-text-muted">{hint}</div>}
			</div>
			{children !== undefined && <div className={stack ? "" : "ml-auto"}>{children}</div>}
		</div>
	);
}

/** Free text inside a box: a note that belongs to the rows around it. */
export function Note({ children, role }: { children: ReactNode; role?: "alert" | "status" }) {
	return (
		<p role={role} className="px-4 py-2.5 text-body text-th-text-muted">
			{children}
		</p>
	);
}

export const fieldClass =
	"min-h-tap w-full rounded-chip border border-th-border bg-th-bg px-3 py-2 text-body text-th-text placeholder-th-text-faint focus:border-th-text-muted focus:outline-none";
