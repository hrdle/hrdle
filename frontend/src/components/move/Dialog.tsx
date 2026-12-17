/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the backdrop's click repeats the cancel button, and Escape is handled on the window */
import { type ReactNode, useEffect, useRef } from "react";

const FOCUSABLE = "button:not(:disabled), input:checked";

/** A dialog in the middle of the screen, or at the bottom of a phone's, under the thumb. */
export function Dialog({
	label,
	phone,
	onClose,
	children,
}: {
	label: string;
	phone: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	const panel = useRef<HTMLDivElement>(null);
	const close = useRef(onClose);
	close.current = onClose;

	useEffect(() => {
		const opener = document.activeElement as HTMLElement | null;
		panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				close.current();
				return;
			}
			// Keys that act on the layout behind it.
			if (e.altKey || e.ctrlKey || e.metaKey) e.stopPropagation();
			if (e.key !== "Tab") return;
			const stops = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
			const at = stops.indexOf(document.activeElement as HTMLElement);
			if (e.shiftKey ? at > 0 : at >= 0 && at < stops.length - 1) return;
			e.preventDefault();
			stops.at(e.shiftKey ? -1 : 0)?.focus();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			if (opener?.isConnected) opener.focus({ preventScroll: true });
		};
	}, []);

	return (
		<div
			className={`fixed inset-0 z-[75] flex justify-center bg-[var(--color-overlay)] animate-backdrop-in ${
				phone ? "items-end pt-6" : "items-center p-3"
			}`}
			onClick={onClose}
		>
			<div
				ref={panel}
				role="dialog"
				aria-modal="true"
				aria-label={label}
				onClick={(e) => e.stopPropagation()}
				className={`max-h-full w-full overflow-y-auto overscroll-contain bg-th-surface text-th-text shadow-xl animate-modal-in ${
					phone ? "rounded-t-2xl px-4 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+16px)]" : "max-w-[600px] rounded-xl p-5"
				}`}
			>
				{children}
			</div>
		</div>
	);
}
