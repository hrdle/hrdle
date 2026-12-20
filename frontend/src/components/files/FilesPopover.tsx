import { type ReactNode, useEffect, useRef } from "react";

/**
 * A small panel hung from a button in the file screen's bars: the text
 * settings, the create menu, Open with. Put away by a press outside it or
 * Escape.
 */
export function FilesPopover({
	open,
	onClose,
	placement,
	trigger,
	children,
	className = "",
}: {
	open: boolean;
	onClose: () => void;
	/** Up from a bar at the bottom, down from one at the top. */
	placement: "up" | "down";
	trigger: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onDown = (e: PointerEvent) => {
			if (!ref.current?.contains(e.target as Node)) onClose();
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				onClose();
			}
		};
		document.addEventListener("pointerdown", onDown);
		document.addEventListener("keydown", onKey, true);
		return () => {
			document.removeEventListener("pointerdown", onDown);
			document.removeEventListener("keydown", onKey, true);
		};
	}, [open, onClose]);

	return (
		<div ref={ref} className="relative shrink-0">
			{trigger}
			{open && (
				<div
					className={`absolute right-0 z-30 rounded-card border border-th-border bg-th-surface p-1.5 shadow-float ${
						placement === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
					} ${className}`}
				>
					{children}
				</div>
			)}
		</div>
	);
}
