import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { VOICE_MAX_MS, type VoiceInput, type VoiceStatus } from "../../utils/voice-input";

const BARS = 24;
const TICK_MS = 100;
/** How close to the limit the time left is shown instead of the time gone. */
const COUNTDOWN_MS = 15_000;

/** Speech sits around 0.02 to 0.2 RMS; the square root spreads it over the bar. */
function barHeight(level: number): number {
	return Math.max(12, Math.min(100, Math.round(Math.sqrt(level) * 220)));
}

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
	const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0));
	const [elapsed, setElapsed] = useState(0);

	useEffect(() => {
		if (!recording) return;
		const timer = setInterval(() => {
			setLevels((prev) => [...prev.slice(1), voice.level()]);
			setElapsed(voice.elapsedMs());
		}, TICK_MS);
		return () => clearInterval(timer);
	}, [recording, voice]);

	const left = VOICE_MAX_MS - elapsed;
	return (
		<div className="flex items-center gap-2" data-testid="voice-bar">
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
					<span
						className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-red-500"
						aria-hidden="true"
					/>
					<span
						className="flex h-6 min-w-0 flex-1 items-center gap-[3px] overflow-hidden"
						aria-hidden="true"
					>
						{levels.map((level, i) => (
							<span
								// biome-ignore lint/suspicious/noArrayIndexKey: a bar is its position
								key={i}
								className="w-[3px] shrink-0 rounded-full bg-cv-text-secondary"
								style={{ height: `${barHeight(level)}%` }}
							/>
						))}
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
						className="-my-[6px] -mr-1 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full"
					>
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
