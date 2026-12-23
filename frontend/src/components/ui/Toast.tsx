import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isPhone } from "../../utils/device-type";
import { dismissToast, getToasts, subscribeToasts, type ToastItem } from "../../utils/toast";
import { TOASTER_ATTR } from "./Sheet";
import { ToastSpot } from "./ToastSpot";

/**
 * A short note about something that just happened, with at most a way back.
 * It stays while a pointer or the keyboard focus is on it, so nobody loses
 * the Undo they were reaching for.
 */
export function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: () => void }) {
	const [held, setHeld] = useState(false);
	const left = useRef(toast.ms);
	const dismiss = useRef(onDismiss);
	dismiss.current = onDismiss;

	useEffect(() => {
		if (held) return;
		const since = Date.now();
		const timer = window.setTimeout(() => dismiss.current(), left.current);
		return () => {
			window.clearTimeout(timer);
			left.current = Math.max(1500, left.current - (Date.now() - since));
		};
	}, [held]);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the pointer only holds the timer; nothing is activated here
		<div
			role={toast.error ? "alert" : "status"}
			onPointerEnter={(e) => e.pointerType === "mouse" && setHeld(true)}
			onPointerLeave={() => setHeld(false)}
			onFocus={(e) => e.target.matches(":focus-visible") && setHeld(true)}
			onBlur={() => setHeld(false)}
			className="pointer-events-auto flex w-full flex-wrap items-center gap-1 rounded-card border border-th-border bg-th-surface-active py-1 pr-1 pl-4 text-body text-th-text shadow-float animate-toast-in"
		>
			{toast.error && <span aria-hidden="true" className="mr-1.5 h-2 w-2 shrink-0 rounded-full bg-lamp glow-lamp" />}
			<p className="min-w-0 flex-1 basis-16 py-2.5 pr-2">{toast.text}</p>
			{toast.actions.map((a) => (
				<button
					key={a.label}
					type="button"
					// A press takes no focus: a field losing it puts the keyboard away, and
					// the toast moves from under the finger before it lifts.
					onMouseDown={(e) => e.preventDefault()}
					onClick={() => {
						a.run();
						dismiss.current();
					}}
					className="ml-auto min-h-tap shrink-0 whitespace-nowrap rounded-control px-3 font-semibold text-th-text underline-offset-4 hover:bg-th-tint/10 hover:underline"
				>
					{a.label}
				</button>
			))}
		</div>
	);
}

/**
 * Where showToast() lands. Mounted once beside <App />. Above the phone's bar
 * and the chat's composer, which own the bottom edge, and above every Sheet:
 * an Undo for something done from a sheet has to be reachable while it is
 * still open. An open keyboard moves it out of the way (`ToastSpot`).
 */
export function Toaster() {
	const toasts = useSyncExternalStore(subscribeToasts, getToasts);
	const [phone] = useState(isPhone);
	if (toasts.length === 0) return null;
	return (
		<ToastSpot
			{...{ [TOASTER_ATTR]: "" }}
			className={`z-[10006] flex flex-col gap-2 ${
				phone ? "inset-x-2.5 bottom-28" : "bottom-24 left-1/2 w-[min(480px,calc(100%-20px))] -translate-x-1/2"
			}`}
		>
			{toasts.map((t) => (
				<Toast key={t.id} toast={t} onDismiss={() => dismissToast(t.id)} />
			))}
		</ToastSpot>
	);
}
