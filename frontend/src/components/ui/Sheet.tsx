/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the backdrop's click repeats the close button, and Escape is handled on the window */
import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isPhone } from "../../utils/device-type";
import { ignorePress } from "../../utils/ignored-press";
import { IconButton } from "./IconButton";

export const FOCUSABLE =
	'button:not(:disabled), a[href], input:not(:disabled):not([type="radio"]):not([type="hidden"]), input[type="radio"]:checked, select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Where showToast() lands. Inside the focus loop, so a toast's Undo can be reached from a sheet. */
export const TOASTER_ATTR = "data-toaster";

/** The stop Tab moves to from `at`, or null to leave the browser's own move. */
export function nextFocusStop(count: number, at: number, back: boolean): number | null {
	if (count === 0) return null;
	if (back ? at > 0 : at >= 0 && at < count - 1) return null;
	return back ? count - 1 : 0;
}

interface OpenModal {
	/** What had the focus before this, or a modal in it, took it. */
	from?: HTMLElement | null;
	contains: (other: OpenModal) => boolean;
}

/**
 * The open overlays, oldest first. Each one's key listener sits on the window
 * and a listener there cannot stop another, so only the top one acts: a
 * Dialog opened from a Sheet takes Escape, and the Sheet stays. A Dialog
 * rendered inside a Sheet registers before it (React runs a child's effects
 * first), so the top is the newest one that holds no other.
 */
const openModals: OpenModal[] = [];

export function pushModal(modal: OpenModal): () => void {
	openModals.push(modal);
	return () => {
		const at = openModals.indexOf(modal);
		if (at >= 0) openModals.splice(at, 1);
	};
}

export function isTopModal(modal: OpenModal): boolean {
	const innermost = openModals.filter((m) => !openModals.some((o) => o !== m && m.contains(o)));
	return innermost.at(-1) === modal;
}

function visible(el: HTMLElement): boolean {
	return el.getClientRects().length > 0;
}

const TEXT_INPUTS = new Set(["text", "search", "email", "url", "tel", "password", "number"]);

/**
 * A field that brings up the soft keyboard when focused. The terminal's own
 * field (inputmode="none") does not, and gets its focus back: with a
 * hardware keyboard on a tablet, nothing else would send keys to the pane.
 */
export function opensSoftKeyboard(
	el: Pick<HTMLElement, "tagName" | "inputMode" | "isContentEditable"> & { type?: string },
): boolean {
	if (el.inputMode === "none") return false;
	if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
	return el.tagName === "INPUT" && TEXT_INPUTS.has(el.type ?? "text");
}

/**
 * Focus kept inside, Escape to close, focus handed back on the way out.
 * Keys with a modifier are stopped here because the layout behind binds them.
 */
export function useModalKeys(panel: React.RefObject<HTMLElement | null>, onClose: () => void) {
	const close = useRef(onClose);
	close.current = onClose;
	const openedFrom = useRef<HTMLElement | null>(null);

	useEffect(() => {
		const root = panel.current;
		const token: OpenModal & { el: HTMLElement | null } = {
			el: root,
			contains: (other) => !!root && root !== (other as typeof token).el && root.contains((other as typeof token).el),
		};
		const pop = pushModal(token);
		// This runs again when Settings is shown after being hidden, a sheet's in
		// it before its own: the sheet has the focus by then, and still goes back
		// to what it was opened from in there.
		const inner = openModals.find((m) => token.contains(m));
		token.from = inner ? inner.from : (document.activeElement as HTMLElement | null);
		const under = root?.parentElement?.closest('[aria-modal="true"]');
		if (!openedFrom.current || !under?.contains(openedFrom.current)) openedFrom.current = token.from ?? null;
		const opener = openedFrom.current;
		// With a sheet over it already, the focus is the sheet's.
		if (isTopModal(token)) {
			const first =
				root?.querySelector<HTMLElement>("[data-autofocus]") ?? root?.querySelector<HTMLElement>(FOCUSABLE);
			(first ?? root)?.focus({ preventScroll: true });
		}
		const onKeyDown = (e: KeyboardEvent) => {
			if (!isTopModal(token)) return;
			if (e.key === "Escape") {
				// Taken by one over this that has closed already, which left this on top.
				if (e.defaultPrevented) return;
				e.preventDefault();
				e.stopPropagation();
				close.current();
				return;
			}
			if (e.altKey || e.ctrlKey || e.metaKey) e.stopPropagation();
			if (e.key !== "Tab") return;
			const stops = [
				...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []),
				...document.querySelectorAll<HTMLElement>(`[${TOASTER_ATTR}] button`),
			].filter(visible);
			const to = nextFocusStop(stops.length, stops.indexOf(document.activeElement as HTMLElement), e.shiftKey);
			if (to === null && stops.length > 0) return;
			e.preventDefault();
			if (to !== null) stops[to]?.focus();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			pop();
			window.removeEventListener("keydown", onKeyDown, true);
			if (!opener?.isConnected) return;
			// On a touch screen, focusing a text field again opens the soft
			// keyboard the person had just put away.
			if (opensSoftKeyboard(opener) && window.matchMedia("(pointer: coarse)").matches) return;
			opener.focus({ preventScroll: true });
		};
	}, [panel]);
}

export interface SheetProps {
	/** Read aloud as the sheet's name. Shown as its heading when `title` is set. */
	label: string;
	onClose: () => void;
	children: ReactNode;
	/**
	 * Draw `label` as the heading, with a close button beside it that stays
	 * while the body scrolls. Without it, the sheet's own content must offer a
	 * way out (Cancel): a phone has no Escape, and the backdrop above a tall
	 * sheet is a thin strip.
	 */
	title?: boolean;
	/** The close button beside the heading. Off only where the content's own Cancel sits next to it (a Dialog). */
	closeButton?: boolean;
	/** The id of what explains the sheet, read after its name. */
	describedBy?: string;
	/** From below on a phone, in the middle elsewhere. Defaults to this device. */
	phone?: boolean;
	/** The widest it gets in the middle of a larger screen. */
	width?: "sm" | "md" | "lg";
	role?: "dialog" | "alertdialog";
	/** Over the floating keyboard and the onboarding, for what a terminal opens. */
	aboveKeyboard?: boolean;
	/**
	 * What stays under the body while it scrolls: the sheet's one action, and
	 * what has to be read with it. On a phone it takes the body's bottom inset.
	 */
	footer?: ReactNode;
}

const WIDTH = { sm: "max-w-[400px]", md: "max-w-[600px]", lg: "max-w-[800px]" } as const;

/** Still coming in. Nothing runs where motion is reduced. */
function moving(el: HTMLElement | null): boolean {
	return !!el?.getAnimations().some((a) => a.playState === "running");
}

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
	closeButton = true,
	describedBy,
	phone,
	width = "md",
	role = "dialog",
	aboveKeyboard = false,
	footer,
}: SheetProps) {
	const { t } = useTranslation();
	const panel = useRef<HTMLDivElement>(null);
	const headingId = useId();
	const [fromBelow] = useState(() => phone ?? isPhone());
	useModalKeys(panel, onClose);

	return (
		<div
			className={`fixed inset-0 ${aboveKeyboard ? "z-[10005]" : "z-[75]"} flex justify-center bg-[var(--color-overlay)] animate-backdrop-in ${
				fromBelow ? "items-end" : "items-center p-3"
			}`}
			// A row moving under the finger is not the one aimed at, and the one
			// there at the lift is not the one pressed.
			onPointerDownCapture={(e) => {
				if (!moving(panel.current)) return;
				e.stopPropagation();
				ignorePress();
			}}
			onClick={onClose}
		>
			{/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is dialog or alertdialog, both modal */}
			<div
				ref={panel}
				role={role}
				aria-modal="true"
				aria-label={title ? undefined : label}
				aria-labelledby={title ? headingId : undefined}
				aria-describedby={describedBy}
				tabIndex={-1}
				onClick={(e) => e.stopPropagation()}
				className={`flex w-full flex-col border-th-border bg-th-surface text-th-text shadow-sheet outline-none ${
					fromBelow
						? "max-h-[85%] rounded-t-sheet border-t animate-sheet-in"
						: `max-h-full ${WIDTH[width]} rounded-sheet border animate-modal-in`
				}`}
			>
				{(fromBelow || title) && (
					<div className={`shrink-0 ${fromBelow ? "px-4 pt-2" : "px-5 pt-3"}`}>
						{fromBelow && <div aria-hidden="true" className="mx-auto mb-1 h-[5px] w-10 rounded-full bg-th-border" />}
						{title && (
							<div className={`flex items-center gap-2 ${closeButton ? "-mr-2" : "min-h-tap"}`}>
								<h2 id={headingId} className="min-w-0 flex-1 text-title font-semibold text-th-text">
									{label}
								</h2>
								{closeButton && <IconButton label={t("common.close")} icon={<X />} onClick={onClose} />}
							</div>
						)}
					</div>
				)}
				<div
					className={`min-h-0 overflow-y-auto overscroll-contain ${
						fromBelow
							? `px-4 ${footer ? "pb-3" : "pb-[calc(env(safe-area-inset-bottom,0px)+16px)]"} ${title ? "pt-1" : "pt-2"}`
							: `${title ? "px-5 pt-1" : "px-5 pt-5"} ${footer ? "pb-3" : "pb-5"}`
					}`}
				>
					{children}
				</div>
				{footer && (
					<div
						className={`shrink-0 border-t border-th-border pt-3 ${
							fromBelow ? "px-4 pb-[calc(env(safe-area-inset-bottom,0px)+16px)]" : "px-5 pb-5"
						}`}
					>
						{footer}
					</div>
				)}
			</div>
		</div>
	);
}
