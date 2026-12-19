import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { VoiceInput, VoiceStatus } from "../../utils/voice-input";
import { useVoiceClock } from "./useVoiceClock";

type Step = "waiting" | "listening" | "transcribing" | "sending";

/** What the machine does is told by its words; the one lit chip is the recording itself. */
const UNLIT = "border border-cv-border text-cv-text";

const LOOK: Record<Step, { tone: string; icon: React.ReactNode; hears: boolean }> = {
	waiting: {
		tone: UNLIT,
		icon: <path d="M12 4v10M9 7v4M15 7v4M6 11a6 6 0 0 0 12 0M12 17v3" />,
		hears: true,
	},
	listening: {
		tone: "glow-lamp bg-lamp text-white mono:text-key-text phosphor:text-key-text",
		icon: <path d="M4 10v4M8 6v12M12 3v18M16 6v12M20 10v4" />,
		hears: true,
	},
	transcribing: {
		tone: UNLIT,
		icon: <path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />,
		hears: false,
	},
	sending: {
		tone: UNLIT,
		icon: <path d="M12 19V5M5 12l7-7 7 7" />,
		hears: false,
	},
};

/** How long the strip may be out of sight, behind a sheet or a list, before the microphone goes. */
const COVERED_MS = 1000;
const LOOK_EVERY_MS = 250;

/**
 * What a conversation is doing, in one place that does not move while the row
 * under it changes, and that the microphone is open at all. An open microphone
 * nobody can see is one nobody remembers, so behind something else it ends.
 */
export function ConversationStrip({
	voice,
	status,
	sending,
	onCovered,
}: {
	voice: VoiceInput;
	status: VoiceStatus;
	sending: boolean;
	onCovered: () => void;
}) {
	const { t } = useTranslation();
	const { ending } = useVoiceClock(voice, status === "recording");
	const step: Step =
		sending || status === "holding"
			? "sending"
			: status === "transcribing"
				? "transcribing"
				: ending && ending.phase !== "waiting"
					? "listening"
					: "waiting";
	const { tone, icon, hears } = LOOK[step];

	const ref = useRef<HTMLDivElement>(null);
	const covered = useRef(onCovered);
	covered.current = onCovered;
	useEffect(() => {
		let since: number | null = null;
		const timer = setInterval(() => {
			const box = ref.current?.getBoundingClientRect();
			if (!box) return;
			const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
			if (ref.current?.contains(top)) since = null;
			else if (since === null) since = Date.now();
			else if (Date.now() - since >= COVERED_MS) covered.current();
		}, LOOK_EVERY_MS);
		return () => clearInterval(timer);
	}, []);

	return (
		<div
			ref={ref}
			className="mr-1 flex items-center justify-between gap-3 border-cv-border border-t pt-2"
			data-testid="conversation-strip"
			data-step={step}
		>
			<span
				className={`flex items-center gap-1.5 rounded-full py-1 pr-3 pl-2 font-medium text-sm ${tone}`}
				role="status"
			>
				<svg
					className="h-4 w-4 shrink-0"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth={2}
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					{icon}
				</svg>
				{t(`conversation.step.${step}`)}
			</span>
			<span className="flex min-w-0 items-center gap-1.5 text-cv-text-secondary text-xs">
				<span
					className={`h-2 w-2 shrink-0 rounded-full ${hears ? "bg-lamp" : "border border-cv-text-muted"}`}
					aria-hidden="true"
				/>
				<span className="truncate">
					{t(hears ? "conversation.micOpen" : "conversation.micPaused")}
				</span>
			</span>
		</div>
	);
}
