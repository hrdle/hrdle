import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./Button";
import { IconButton } from "./IconButton";

/**
 * Something failed, said where it failed. One shape for every one of them: a
 * lit lamp (the machine reporting a fault) beside words in the text colour,
 * on the surface - no red box, since a page of red boxes is a page nobody
 * reads. A next step, when there is one, sits on the right.
 */
export function ErrorBanner({
	title,
	children,
	action,
	onDismiss,
	dismissLabel,
	className = "",
}: {
	/** What failed: "Could not load the folder". */
	title: ReactNode;
	/** What to try, in a sentence. */
	children?: ReactNode;
	action?: { label: string; onClick: () => void };
	/** Put it away. `dismissLabel` is read aloud, "Close" when absent. */
	onDismiss?: () => void;
	dismissLabel?: string;
	className?: string;
}) {
	const { t } = useTranslation();
	return (
		<div
			role="alert"
			className={`flex items-center gap-3 rounded-card border border-th-border bg-th-surface py-2 pr-2 pl-3.5 text-body ${className}`}
		>
			<div className="min-w-0 flex-1 py-1.5">
				<div className="flex items-center gap-2.5 font-medium text-th-text">
					<span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-lamp glow-lamp" />
					{title}
				</div>
				{children && <div className="mt-0.5 pl-[18px] text-caption text-th-text-muted">{children}</div>}
			</div>
			{action && (
				<Button variant="secondary" onClick={action.onClick}>
					{action.label}
				</Button>
			)}
			{onDismiss && <IconButton label={dismissLabel ?? t("common.close")} icon={<X />} onClick={onDismiss} />}
		</div>
	);
}
