import { useTranslation } from "react-i18next";
import { AUTO_SEND_GRACE_MS, type AutoSendStatus } from "../../utils/auto-send";
import { VoiceWave } from "./VoiceWave";

/**
 * The composer's bottom row while a dictated draft is about to go. Touching
 * anything on the page stops it; the button is what a screen reader presses,
 * whose press is a click with no touch before it.
 */
export function AutoSendBar({
	status,
	onStop,
	low,
}: {
	status: AutoSendStatus;
	onStop: () => void;
	/** As high as the buttons it stands in for (see VoiceBar). */
	low?: boolean;
}) {
	const { t } = useTranslation();
	const stopped = status === "stopped";
	return (
		<button
			type="button"
			// Keeps the caret, and a phone's keyboard, where they were.
			onMouseDown={(e) => e.preventDefault()}
			onClick={onStop}
			className={`relative flex w-full flex-col justify-center pr-1 text-left ${low ? "h-[44px]" : "min-h-16 gap-2"}`}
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
			{/* Shortening towards the send button. Once it has run out, whether the
			    agent will take a prompt is being asked, and nothing moves. */}
			{status === "counting" ? (
				<VoiceWave stage="countdown" durationMs={AUTO_SEND_GRACE_MS} className="flex h-5 w-full" />
			) : (
				<span className="block h-5" aria-hidden="true" />
			)}
		</button>
	);
}
