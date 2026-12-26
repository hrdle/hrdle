import { useTranslation } from "react-i18next";
import type { VoiceInput, VoiceNotice } from "../../utils/voice-input";

const VOICE_NOTICE_KEYS: Record<VoiceNotice, string> = {
	insecure: "conversation.voiceInsecure",
	unsupported: "conversation.voiceUnsupported",
	denied: "conversation.voiceDenied",
	"no-device": "conversation.voiceNoDevice",
	busy: "conversation.voiceBusy",
	failed: "conversation.voiceFailed",
	silent: "conversation.voiceSilent",
	"not-voice": "conversation.voiceNotVoice",
	"not-sent": "conversation.voiceNotSent",
	"ended-touch": "conversation.endedTouch",
	"ended-hidden": "conversation.endedHidden",
	"ended-pane": "conversation.endedPane",
	"ended-mic": "conversation.endedMic",
	"ended-limit": "conversation.endedLimit",
	"not-configured": "conversation.voiceNotConfigured",
	"transcribe-failed": "conversation.voiceTranscribeFailed",
};

/** Nothing went wrong: these say what did not happen, and why. */
const QUIET_NOTICES: ReadonlySet<VoiceNotice> = new Set([
	"silent",
	"not-voice",
	"not-sent",
	"ended-touch",
	"ended-hidden",
	"ended-pane",
	"ended-mic",
	"ended-limit",
]);

/** Why a dictation came to nothing, and what can still be done with it. */
export function VoiceNoticeRow({ voice, notice, canRetry }: { voice: VoiceInput; notice: VoiceNotice; canRetry: boolean }) {
	const { t } = useTranslation();
	return (
		<div
			className={`mx-auto mt-1.5 flex max-w-3xl items-center gap-2 text-xs ${
				QUIET_NOTICES.has(notice)
					? "text-cv-text-secondary"
					: "text-danger"
			}`}
			role="alert"
			data-testid="voice-notice"
		>
			<span className="min-w-0 flex-1">{t(VOICE_NOTICE_KEYS[notice])}</span>
			{canRetry && (
				<button
					type="button"
					onClick={() => void voice.retry()}
					className="min-h-[44px] shrink-0 rounded-full border border-cv-border px-4 text-cv-text hover:bg-cv-surface-hover"
				>
					{t(
						notice === "silent"
							? "conversation.voiceWriteAnyway"
							: "conversation.voiceRetry",
					)}
				</button>
			)}
			<button
				type="button"
				onClick={voice.dismiss}
				aria-label={t("conversation.voiceDismiss")}
				className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-cv-text-muted hover:bg-cv-surface-hover"
			>
				<svg
					className="h-4 w-4"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth={2}
					strokeLinecap="round"
					aria-hidden="true"
				>
					<path d="M6 6l12 12M18 6L6 18" />
				</svg>
			</button>
		</div>
	);
}
