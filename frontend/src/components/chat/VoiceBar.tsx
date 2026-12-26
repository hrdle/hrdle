import { useTranslation } from "react-i18next";
import {
	VOICE_MAX_MS,
	type VoiceInput,
	type VoiceNotice,
	type VoiceStatus,
} from "../../utils/voice-input";
import { VOICE_TICK_MS, useVoiceClock } from "./useVoiceClock";
import { VoiceWave } from "./VoiceWave";

/** How close to the limit the time left is shown instead of the time gone. */
const COUNTDOWN_MS = 15_000;
/** Shorter than this is the gap between two words, and a count there only flickers. */
const SHOW_QUIET_MS = 400;

const RING_RADIUS = 20;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

function clock(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Keeps the caret, and a phone's keyboard, where they were. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/** The composer's bottom row while a dictation is under way. */
export function VoiceBar({
	voice,
	status,
	continuous,
	sendsItself,
	notice,
	low,
}: {
	voice: VoiceInput;
	status: VoiceStatus;
	notice: VoiceNotice | null;
	/** The strip above says what is going on, so this says only what to do about it. */
	continuous: boolean;
	/** Left alone, what is being written down will go out. */
	sendsItself: boolean;
	/** As high as the buttons it stands in for, so that the keys over it stay where they are. */
	low?: boolean;
}) {
	const { t } = useTranslation();
	const recording = status === "recording";
	const { elapsed, ending } = useVoiceClock(voice, recording);

	const wave = low ? "flex h-[44px] min-w-0 flex-1" : undefined;
	const left = VOICE_MAX_MS - elapsed;
	const quiet = ending?.phase === "quiet" && ending.quietMs >= SHOW_QUIET_MS;
	const waiting = ending?.phase === "waiting";
	// Neon is sound the microphone picked up. A conversation waiting for its next
	// words, or a sound just judged not to be a voice, is a line that does not move.
	const still = waiting && (continuous || notice === "not-voice");
	return (
		<div className={`flex items-center gap-2 ${low ? "h-[44px]" : "min-h-16"}`} data-testid="voice-bar">
			<button
				type="button"
				onMouseDown={keepFocus}
				onClick={voice.cancel}
				aria-label={t("conversation.voiceCancel")}
				className="-my-[6px] -ml-2 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-cv-text-secondary hover:bg-cv-surface-hover"
			>
				<svg
					className="h-5 w-5"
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
			{!continuous && (
				<span className="sr-only" role="status">
					{t(
						recording
							? "conversation.voiceRecording"
							: status === "starting"
								? "conversation.voiceStarting"
								: "conversation.voiceTranscribing",
					)}
				</span>
			)}
			{recording ? (
				<>
					<span className="relative flex min-w-0 flex-1">
						{/* Hours can be spent waiting: a still line is drawn once, the wave sixty times a second. */}
						<VoiceWave stage={still ? "still" : "voice"} level={voice.level} className={wave} />
						{ending && ending.phase !== "speaking" && (quiet || waiting) && (
							// Over the wave rather than beside it, which would move the
							// controls each time the person draws breath.
							<span
								className="pointer-events-none absolute inset-x-0 bottom-0 truncate text-center text-cv-text-secondary text-xs tabular-nums"
								aria-hidden="true"
								data-testid="voice-ending"
								data-phase={ending.phase}
							>
								{quiet
									? t("conversation.voiceEndsIn", {
											seconds: Math.max(1, Math.ceil((ending.silenceMs - ending.quietMs) / 1000)),
										})
									: t(
											continuous
												? "conversation.voiceSpeakAnytime"
												: sendsItself
													? "conversation.voiceHandsFree"
													: "conversation.voiceEndsItself",
										)}
							</span>
						)}
					</span>
					<span
						className={`shrink-0 text-cv-text-secondary text-sm tabular-nums ${continuous && waiting ? "invisible" : ""}`}
					>
						{left <= COUNTDOWN_MS
							? t("conversation.voiceTimeLeft", {
									seconds: Math.max(0, Math.ceil(left / 1000)),
								})
							: clock(elapsed)}
					</span>
					<button
						type="button"
						onMouseDown={keepFocus}
						onClick={() => void voice.finish()}
						aria-label={t(
							continuous ? "conversation.voiceEndConversation" : "conversation.voiceFinish",
						)}
						className="relative -my-[6px] -mr-1 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full"
					>
						{quiet && (
							<svg
								className="-rotate-90 absolute inset-0 text-cv-text"
								viewBox="0 0 44 44"
								fill="none"
								stroke="currentColor"
								strokeWidth={2.5}
								strokeLinecap="round"
								aria-hidden="true"
							>
								<circle
									cx="22"
									cy="22"
									r={RING_RADIUS}
									strokeDasharray={RING_LENGTH}
									strokeDashoffset={
										RING_LENGTH * Math.min(1, ending.quietMs / ending.silenceMs)
									}
									style={{ transition: `stroke-dashoffset ${VOICE_TICK_MS}ms linear` }}
								/>
							</svg>
						)}
						<span className="glow-lamp flex h-9 w-9 items-center justify-center rounded-full bg-lamp text-white mono:text-key-text phosphor:text-key-text">
							<span className="h-3 w-3 rounded-[2px] bg-current" aria-hidden="true" />
						</span>
					</button>
				</>
			) : (
				<>
					<span className="relative flex min-w-0 flex-1" aria-hidden="true">
						{/* Writing down is the machine's: its lamp, over where the voice was. */}
						<VoiceWave stage={status === "transcribing" ? "scan" : "still"} className={wave} />
						<span
							className="pointer-events-none absolute inset-x-0 bottom-0 truncate text-center text-cv-text-secondary text-xs"
							data-testid="voice-step"
							data-status={status}
						>
							{t(
								status === "starting"
									? "conversation.voiceStarting"
									: status === "holding"
										? "conversation.autoSendGoing"
										: "conversation.voiceTranscribing",
							)}
						</span>
					</span>
					{status === "transcribing" && sendsItself && (
						<span className="shrink-0 pr-1 text-cv-text-secondary text-xs" aria-hidden="true">
							{t("conversation.autoSendHint")}
						</span>
					)}
				</>
			)}
		</div>
	);
}
