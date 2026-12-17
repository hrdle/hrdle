import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	VOICE_MAX_MS,
	type VoiceEnding,
	type VoiceInput,
	type VoiceStatus,
} from "../../utils/voice-input";
import { VoiceWave } from "./VoiceWave";

const TICK_MS = 100;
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
export function VoiceBar({ voice, status }: { voice: VoiceInput; status: VoiceStatus }) {
	const { t } = useTranslation();
	const recording = status === "recording";
	const [elapsed, setElapsed] = useState(0);
	const [ending, setEnding] = useState<VoiceEnding | null>(null);

	useEffect(() => {
		if (!recording) return;
		const read = () => {
			setElapsed(voice.elapsedMs());
			setEnding(voice.ending());
		};
		read();
		const timer = setInterval(read, TICK_MS);
		return () => clearInterval(timer);
	}, [recording, voice]);

	const left = VOICE_MAX_MS - elapsed;
	const quiet = ending?.phase === "quiet" && ending.quietMs >= SHOW_QUIET_MS;
	return (
		<div className="flex min-h-16 items-center gap-2" data-testid="voice-bar">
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
			<span className="sr-only" role="status">
				{t(
					recording
						? "conversation.voiceRecording"
						: status === "starting"
							? "conversation.voiceStarting"
							: "conversation.voiceTranscribing",
				)}
			</span>
			{recording ? (
				<>
					<span className="relative flex min-w-0 flex-1">
						<VoiceWave level={voice.level} />
						{ending && ending.phase !== "speaking" && (quiet || ending.phase === "waiting") && (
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
									: t("conversation.voiceHandsFree")}
							</span>
						)}
					</span>
					<span className="shrink-0 text-cv-text-secondary text-sm tabular-nums">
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
						aria-label={t("conversation.voiceFinish")}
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
									style={{ transition: `stroke-dashoffset ${TICK_MS}ms linear` }}
								/>
							</svg>
						)}
						<span className="flex h-9 w-9 items-center justify-center rounded-full bg-red-600 text-white">
							<span className="h-3 w-3 rounded-[2px] bg-current" aria-hidden="true" />
						</span>
					</button>
				</>
			) : (
				<span
					className="flex min-w-0 flex-1 items-center gap-2 text-cv-text-secondary text-sm"
					aria-hidden="true"
				>
					<span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-cv-text-muted border-t-transparent" />
					<span className="truncate">
						{t(
							status === "starting"
								? "conversation.voiceStarting"
								: "conversation.voiceTranscribing",
						)}
					</span>
				</span>
			)}
		</div>
	);
}
