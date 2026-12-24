import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { dismissMoveToast, goToMoved, type MoveToast, undoMove } from "../../services/block-moves";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { ToastSpot } from "../ui/ToastSpot";

const NOTICE_MS = 5_000;

const secondsLeft = (expiresAt: number) => Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));

/**
 * What a move did, with the way back. A move stays up for as long as it can
 * be taken back, counting down, since that is what the Undo is worth; a note
 * goes after a few seconds unless a pointer or the focus is on it. It stands
 * above the chat's composer; on a phone it goes under the header and the
 * block tabs, since for a minute at the bottom it would sit on the line being
 * typed into. An open keyboard moves it out of the way (`ToastSpot`).
 */
export function MoveToastView({ toast, phone }: { toast: MoveToast; phone: boolean }) {
	const { t } = useTranslation();
	const { record } = toast;
	const [held, setHeld] = useState(false);
	const left = useRef(NOTICE_MS);
	const [seconds, setSeconds] = useState(() => (record ? secondsLeft(record.expiresAt) : 0));

	useEffect(() => {
		if (!record) return;
		const tick = () => {
			const s = secondsLeft(record.expiresAt);
			setSeconds(s);
			if (s === 0) dismissMoveToast(toast.id);
		};
		const timer = window.setInterval(tick, 1000);
		return () => window.clearInterval(timer);
	}, [record, toast.id]);

	useEffect(() => {
		if (record || held) return;
		const since = Date.now();
		const timer = window.setTimeout(() => dismissMoveToast(toast.id), left.current);
		return () => {
			window.clearTimeout(timer);
			left.current = Math.max(1500, left.current - (Date.now() - since));
		};
	}, [record, held, toast.id]);

	return (
		<ToastSpot
			className={`z-[72] ${
				phone ? "inset-x-2.5 top-[calc(var(--phone-chrome-bottom,0px)+8px)]" : "bottom-24 left-1/2 w-max max-w-[min(640px,calc(100%-20px))] -translate-x-1/2"
			}`}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the pointer only holds the timer; nothing is activated here */}
			<div
				role={toast.error ? "alert" : "status"}
				data-testid="move-toast"
				onPointerEnter={(e) => e.pointerType === "mouse" && setHeld(true)}
				onPointerLeave={() => setHeld(false)}
				onFocus={(e) => e.target.matches(":focus-visible") && setHeld(true)}
				onBlur={() => setHeld(false)}
				className="pointer-events-auto flex w-full flex-wrap items-center gap-1 rounded-card border border-th-border bg-th-surface-active py-1 pr-1 pl-4 text-body text-th-text shadow-float animate-toast-in"
			>
				{toast.error && <span aria-hidden="true" className="mr-0.5 h-2 w-2 shrink-0 rounded-full bg-lamp glow-lamp" />}
				<p className={`min-w-0 py-2.5 pr-2 ${phone && record ? "basis-full pb-0" : "flex-1"}`}>{toast.text}</p>
				{record && (
					<>
						{phone ? (
							<span className="flex-1" />
						) : (
							<span aria-hidden="true" className="mx-1 h-6 w-px shrink-0 bg-th-border" />
						)}
						{toast.elsewhere && (
							<Button variant="quiet" onClick={() => void goToMoved(record)}>
								{t("move.go")}
							</Button>
						)}
						<Button variant="primary" data-testid="move-undo" onClick={() => void undoMove(record)}>
							{t("move.undo")}
							{/* Inside a live region: a number read out every second is noise. */}
							<span aria-hidden="true" className="instrument text-caption font-medium">{seconds}s</span>
						</Button>
						<IconButton label={t("common.close")} icon={<X />} onClick={() => dismissMoveToast(toast.id)} />
					</>
				)}
			</div>
		</ToastSpot>
	);
}
