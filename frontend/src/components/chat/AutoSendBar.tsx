import { useTranslation } from "react-i18next";
import { AUTO_SEND_GRACE_MS, type AutoSendStatus } from "../../utils/auto-send";

/**
 * The composer's bottom row while a dictated draft is about to go. Touching
 * anything on the page stops it; the button is what a screen reader presses,
 * whose press is a click with no touch before it.
 */
export function AutoSendBar({ status, onStop }: { status: AutoSendStatus; onStop: () => void }) {
	const { t } = useTranslation();
	const stopped = status === "stopped";
	return (
		<button
			type="button"
			// Keeps the caret, and a phone's keyboard, where they were.
			onMouseDown={(e) => e.preventDefault()}
			onClick={onStop}
			className="relative flex min-h-16 w-full flex-col justify-center gap-2 pr-1 text-left"
			data-testid="auto-send-bar"
		>
			<span className="flex items-baseline justify-between gap-3" role="status">
				<span className="text-cv-text text-sm">
					{t(stopped ? "conversation.autoSendStopped" : "conversation.autoSendSoon")}
				</span>
				{!stopped && (
					<span className="text-cv-text-secondary text-xs">{t("conversation.autoSendHint")}</span>
				)}
			</span>
			<span
				className="block h-1 w-full overflow-hidden rounded-full bg-cv-surface-hover"
				aria-hidden="true"
			>
				{!stopped && (
					<span
						className="block h-full origin-left rounded-full bg-cv-accent"
						style={{ animation: `auto-send-grace ${AUTO_SEND_GRACE_MS}ms linear forwards` }}
					/>
				)}
			</span>
		</button>
	);
}
