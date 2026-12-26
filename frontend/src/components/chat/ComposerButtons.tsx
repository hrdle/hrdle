import { useTranslation } from "react-i18next";

/** Starts a dictation, in the chat's box and under a pane's keys alike. */
export function MicButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
	const { t } = useTranslation();
	return (
		<button
			type="button"
			// Keeps the caret where it was.
			onMouseDown={(e) => e.preventDefault()}
			onClick={onClick}
			disabled={disabled}
			aria-label={t("conversation.voiceStart")}
			className="-my-[6px] -mr-1 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-cv-text-secondary hover:bg-cv-surface-hover disabled:opacity-40"
			data-testid="chat-mic"
		>
			<svg
				className="h-5 w-5"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth={2}
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<rect x="9" y="3" width="6" height="11" rx="3" />
				<path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
			</svg>
		</button>
	);
}

/** The plus, for a button of class `group` that adds something to what is being written. */
export function PlusFace({ open }: { open?: boolean }) {
	return (
		<span
			className={`flex h-9 w-9 items-center justify-center rounded-full border border-cv-border ${
				open
					? "bg-cv-surface-hover text-cv-text"
					: "text-cv-text-secondary group-hover:bg-cv-surface-hover"
			}`}
		>
		<svg
			className="h-[18px] w-[18px]"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={2}
			strokeLinecap="round"
			aria-hidden="true"
		>
			<path d="M12 5v14M5 12h14" />
		</svg>
		</span>
	);
}
