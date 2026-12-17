import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { dismissMoveToast, goToMoved, type MoveToast, undoMove } from "../../services/block-moves";

const UNDO_MS = 12_000;
const NOTICE_MS = 5_000;

/**
 * What a move did, with the way back. It stands above the chat's composer and
 * the phone's bar, and stays while a pointer or the focus is on it.
 */
export function MoveToastView({ toast, phone }: { toast: MoveToast; phone: boolean }) {
	const { t } = useTranslation();
	const total = toast.record ? UNDO_MS : NOTICE_MS;
	const [held, setHeld] = useState(false);
	const left = useRef(total);
	useEffect(() => {
		if (held) return;
		const since = Date.now();
		const timer = window.setTimeout(() => dismissMoveToast(toast.id), left.current);
		return () => {
			window.clearTimeout(timer);
			left.current = Math.max(1500, left.current - (Date.now() - since));
		};
	}, [held, toast.id]);

	const { record } = toast;
	const button =
		"min-h-11 shrink-0 whitespace-nowrap rounded-lg px-3 font-semibold text-blue-300 light:text-blue-700 hover:bg-th-tint/10";
	return (
		<div
			role={toast.error ? "alert" : "status"}
			data-testid="move-toast"
			onPointerEnter={(e) => e.pointerType === "mouse" && setHeld(true)}
			onPointerLeave={() => setHeld(false)}
			onFocus={(e) => e.target.matches(":focus-visible") && setHeld(true)}
			onBlur={() => setHeld(false)}
			className={`fixed z-[72] flex flex-wrap items-center gap-x-1 rounded-xl border border-th-border bg-th-surface-active py-1.5 pl-4 pr-1.5 text-[14px] text-th-text shadow-xl ${
				phone ? "inset-x-2.5 bottom-28" : "bottom-24 left-1/2 w-max max-w-[min(640px,calc(100%-20px))] -translate-x-1/2"
			}`}
		>
			<p className={`min-w-0 py-1.5 pr-2 ${phone && record ? "basis-full" : "flex-1"}`}>{toast.text}</p>
			{record && toast.elsewhere && (
				<button type="button" className={button} onClick={() => void goToMoved(record)}>
					{t("move.go")}
				</button>
			)}
			{record && (
				<button type="button" className={button} data-testid="move-undo" onClick={() => void undoMove(record)}>
					{t("move.undo")}
				</button>
			)}
		</div>
	);
}
