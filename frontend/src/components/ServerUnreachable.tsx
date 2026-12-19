import { useTranslation } from "react-i18next";
import { currentHostIsTailnet } from "../utils/tailnet";
import { Button } from "./ui/Button";

/**
 * What to say when the server does not answer.
 *
 * Hrdle is served over Tailscale, so from a phone or a tablet the common cause
 * is by far the VPN being off on that device - and the screen that used to be
 * shown said nothing at all, an empty session list that reads like "no sessions
 * exist". Named advice only where the address supports it: a host that is not
 * recognisably tailnet gets the generic line rather than a guess.
 */
function useHint(): string {
	const { t } = useTranslation();
	return currentHostIsTailnet()
		? t("connection.tailscaleHint")
		: t("connection.genericHint");
}

/** One muted line, for a screen that already says the connection failed. */
export function ServerUnreachableHint({
	className = "",
}: {
	className?: string;
}) {
	const hint = useHint();
	return (
		<p className={`text-th-text-muted text-caption max-w-xs text-center ${className}`}>
			{hint}
		</p>
	);
}

/** The whole message, for where a list or a screen would otherwise be blank. */
export function ServerUnreachableNotice({
	onRetry,
	className = "",
}: {
	onRetry?: () => void;
	className?: string;
}) {
	const { t } = useTranslation();
	const hint = useHint();

	return (
		<div
			className={`flex flex-col items-center justify-center gap-2 text-center px-6 py-12 ${className}`}
		>
			<p className="flex items-center gap-2 text-title font-medium text-th-text">
				<span aria-hidden="true" className="h-2 w-2 rounded-full bg-lamp glow-lamp" />
				{t("connection.unreachable")}
			</p>
			<p className="text-body text-th-text-muted max-w-xs leading-relaxed">
				{hint}
			</p>
			{onRetry && (
				<Button variant="primary" onClick={onRetry} className="mt-2">
					{t("connection.retry")}
				</Button>
			)}
			<p className="text-caption text-th-text-faint mt-1">
				{t("connection.retryingAutomatically")}
			</p>
		</div>
	);
}

/** A strip above a list that is still showing what it last managed to load. */
export function ServerUnreachableBanner() {
	const { t } = useTranslation();
	const hint = useHint();

	return (
		<div className="mb-3 rounded-card border border-th-warning/30 bg-th-warning/10 p-2.5 text-body text-th-text-soft">
			<div>{t("connection.staleList")}</div>
			<div className="mt-0.5 text-caption text-th-text-muted">{hint}</div>
		</div>
	);
}
