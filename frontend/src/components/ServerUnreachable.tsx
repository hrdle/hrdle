import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatRelativeTime } from "../utils/format";
import { currentHostIsTailnet } from "../utils/tailnet";
import { Button } from "./ui/Button";
import { ErrorBanner } from "./ui/ErrorBanner";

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

/**
 * A strip above a list that is still showing what it last managed to load.
 * Being cut off is not a state of any session, so it is said here, once, with
 * when the list was last confirmed; the sessions below keep their last state,
 * held still. `name` is a peer's, for when only that machine is gone - the
 * hint about this device's VPN is then beside the point.
 */
export function ServerUnreachableBanner({
	name,
	since,
	className = "",
}: {
	name?: string;
	/** When the list was last received, in ms since the epoch. */
	since?: number;
	className?: string;
}) {
	const { t, i18n } = useTranslation();
	const hint = useHint();
	useNow(30_000);
	// Under a minute reads "now" or a count of seconds, neither of which is what
	// "last confirmed" wants to say.
	const ago =
		since && Date.now() - since >= 60_000
			? formatRelativeTime(new Date(since).toISOString(), t, i18n.language)
			: "";

	return (
		<ErrorBanner
			title={name ? t("connection.unreachableAt", { name }) : t("connection.unreachable")}
			className={className}
		>
			<span className="block">
				{ago
					? t("connection.frozen", { ago })
					: since
						? t("connection.frozenJustNow")
						: t("connection.frozenUnknown")}
			</span>
			{!name && <span className="block">{hint}</span>}
		</ErrorBanner>
	);
}

/** Re-render every `ms`, for a relative time that has to keep counting. */
function useNow(ms: number): void {
	const [, setTick] = useState(0);
	useEffect(() => {
		const id = window.setInterval(() => setTick((n) => n + 1), ms);
		return () => window.clearInterval(id);
	}, [ms]);
}
