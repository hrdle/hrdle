/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the backdrop's click repeats the close button, and Escape is handled on the window */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { isPhone } from "../../utils/device-type";

export const FOCUSABLE =
	'button:not(:disabled), a[href], input:not(:disabled):not([type="radio"]), input[type="radio"]:checked, select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** The stop Tab moves to from `at`, or null to leave the browser's own move. */
export function nextFocusStop(count: number, at: number, back: boolean): number | null {
	if (count === 0) return null;
	if (back ? at > 0 : at >= 0 && at < count - 1) return null;
	return back ? count - 1 : 0;
}

/**
 * Focus kept inside, Escape to close, focus handed back on the way out.
 * Keys with a modifier are stopped here because the layout behind binds them.
 */
function useModalKeys(panel: React.RefObject<HTMLElement | null>, onClose: () => void) {
	const close = useRef(onClose);
	close.current = onClose;

	useEffect(() => {
		const opener = document.activeElement as HTMLElement | null;
		const root = panel.current;
		const first = root?.querySelector<HTMLElement>("[data-autofocus]") ?? root?.querySelector<HTMLElement>(FOCUSABLE);
		(first ?? root)?.focus({ preventScroll: true });
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				close.current();
				return;
			}
			if (e.altKey || e.ctrlKey || e.metaKey) e.stopPropagation();
			if (e.key !== "Tab") return;
			const stops = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
			const to = nextFocusStop(stops.length, stops.indexOf(document.activeElement as HTMLElement), e.shiftKey);
			if (to === null && stops.length > 0) return;
			e.preventDefault();
			if (to !== null) stops[to]?.focus();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			if (opener?.isConnected) opener.focus({ preventScroll: true });
		};
	}, [panel]);
}

export interface SheetProps {
	/** Read aloud as the sheet's name. Shown as its heading when `title` is set. */
	label: string;
	onClose: () => void;
	children: ReactNode;
	/** Draw `label` as the heading. */
	title?: boolean;
	/** From below on a phone, in the middle elsewhere. Defaults to this device. */
	phone?: boolean;
	/** The widest it gets in the middle of a larger screen. */
	width?: "sm" | "md" | "lg";
	role?: "dialog" | "alertdialog";
	/** Over the floating keyboard and the onboarding, for what a terminal opens. */
	aboveKeyboard?: boolean;
}

const WIDTH = { sm: "max-w-[400px]", md: "max-w-[600px]", lg: "max-w-[800px]" } as const;

/**
 * Everything that is laid over the screen: a phone's sheet from the bottom,
 * under the thumb, or a panel in the middle of a tablet's. One frame, so one
 * backdrop, one layer, one way out.
 */
export function Sheet({
	label,
	onClose,
	children,
	title = false,
	phone,
	width = "md",
	role = "dialog",
	aboveKeyboard = false,
}: SheetProps) {
	const panel = useRef<HTMLDivElement>(null);
	const [fromBelow] = useState(() => phone ?? isPhone());
	useModalKeys(panel, onClose);

	return (
		<div
			className={`fixed inset-0 ${aboveKeyboard ? "z-[10005]" : "z-[75]"} flex justify-center bg-[var(--color-overlay)] animate-backdrop-in ${
				fromBelow ? "items-end pt-6" : "items-center p-3"
			}`}
			onClick={onClose}
		>
			{/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is dialog or alertdialog, both modal */}
			<div
				ref={panel}
				role={role}
				aria-modal="true"
				aria-label={label}
				tabIndex={-1}
				onClick={(e) => e.stopPropagation()}
				className={`max-h-full w-full overflow-y-auto overscroll-contain border-th-border bg-th-surface text-th-text shadow-sheet outline-none ${
					fromBelow
						? "rounded-t-sheet border-t px-4 pt-2 pb-[calc(env(safe-area-inset-bottom,0px)+16px)] animate-sheet-in"
						: `${WIDTH[width]} rounded-sheet border p-5 animate-modal-in`
				}`}
			>
				{fromBelow && <div aria-hidden="true" className="mx-auto mb-3 h-[5px] w-10 rounded-full bg-th-border" />}
				{title && <h2 className="mb-3 text-title font-semibold text-th-text">{label}</h2>}
				{children}
			</div>
		</div>
	);
}
