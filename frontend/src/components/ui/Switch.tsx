/**
 * On or off, and nothing else. On is the lit key's face, so an enabled row
 * reads at a glance in every theme. The track is 52x30; the part that takes a
 * tap is 44 high and as wide as the track.
 */
export function Switch({
	checked,
	onChange,
	label,
	disabled = false,
	className = "",
}: {
	checked: boolean;
	onChange: (checked: boolean) => void;
	/** Read aloud. The row's visible name usually says the same. */
	label: string;
	disabled?: boolean;
	className?: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			disabled={disabled}
			onClick={() => onChange(!checked)}
			className={`group inline-flex min-h-tap shrink-0 items-center justify-center rounded-full focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
		>
			<span
				aria-hidden="true"
				className={`relative block h-[30px] w-[52px] rounded-full transition-colors group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-th-text ${
					checked ? "bg-key glow-key" : "bg-th-surface-active"
				}`}
			>
				<span
					className={`absolute top-1 left-1 h-[22px] w-[22px] rounded-full transition-transform motion-reduce:transition-none ${
						checked ? "translate-x-[22px] bg-key-text" : "bg-th-text-muted"
					}`}
				/>
			</span>
		</button>
	);
}
