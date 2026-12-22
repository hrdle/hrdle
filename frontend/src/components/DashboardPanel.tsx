import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { BarChart3, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AgentProvider } from "../../../shared/types";
import { setDashboardSide, snapSide, useDashboardSide } from "../utils/dashboard-side";
import { Dashboard } from "./dashboard/Dashboard";
import { GrabBar } from "./ui/GrabBar";

interface OpenPanelProps {
	onClose: () => void;
	/** The agent in use, shown first in the dashboard's picker. */
	defaultAgent?: AgentProvider;
	/**
	 * Files open beside the panes rather than over them, so nothing needs the
	 * panel raised, and the tablet's keyboard may sit over it.
	 */
	flat?: boolean;
}

/**
 * The dashboard beside the panes, at the side this device put it: taken hold
 * of by its header and settling at the nearer side when let go, as the docked
 * keyboard does. The side is a flex `order`, not a place in the tree, because
 * moving the element would reload the files' frames and lose its scroll.
 */
function OpenPanel({ onClose, defaultAgent, flat }: OpenPanelProps) {
	const { t } = useTranslation();

	const side = useDashboardSide();
	const el = useRef<HTMLDivElement>(null);
	const start = useRef<{ x: number; id: number } | null>(null);
	const [dx, setDx] = useState<number | null>(null);

	const onDown = (e: PointerEvent<HTMLDivElement>) => {
		if (start.current || e.button !== 0 || (e.target as Element).closest("[data-dashboard-close]")) return;
		start.current = { x: e.clientX, id: e.pointerId };
		e.currentTarget.setPointerCapture(e.pointerId);
		setDx(0);
	};
	const onMove = (e: PointerEvent<HTMLDivElement>) => {
		const s = start.current;
		if (s?.id === e.pointerId) setDx(e.clientX - s.x);
	};
	const onUp = (e: PointerEvent<HTMLDivElement>) => {
		if (start.current?.id !== e.pointerId) return;
		start.current = null;
		setDx(null);
		const box = el.current?.getBoundingClientRect();
		const row = el.current?.parentElement?.getBoundingClientRect();
		if (!box || !row || e.type === "pointercancel") return;
		setDashboardSide(snapSide(box.left + box.width / 2, row));
	};
	const onHandleKey = (e: KeyboardEvent) => {
		if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
		if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
		e.preventDefault();
		setDashboardSide(e.key === "ArrowLeft" ? "left" : "right");
	};

	return (
		<div
			ref={el}
			data-dashboard-panel={side}
			className={`w-[360px] xl:w-[420px] 2xl:w-[480px] shrink-0 flex flex-col bg-th-bg border-th-border ${
				side === "left" ? "-order-1 border-r" : "border-l"
			} ${flat ? (dx === null ? "" : "z-30") : "z-[60]"} ${dx === null ? "" : "shadow-2xl"}`}
			style={{ transform: dx === null ? undefined : `translateX(${dx}px)` }}
		>
			{/* Header */}
			<div
				data-dashboard-header
				className={`relative shrink-0 select-none px-4 pt-3 pb-3 border-b border-th-tint/[0.06] ${
					dx === null ? "cursor-grab" : "cursor-grabbing"
				}`}
				style={{ touchAction: "none" }}
				// Moving it leaves the field being typed into with the focus.
				onMouseDown={(e) => {
					if (!(e.target as Element).closest("[data-dashboard-close]")) e.preventDefault();
				}}
				onPointerDown={onDown}
				onPointerMove={onMove}
				onPointerUp={onUp}
				onPointerCancel={onUp}
			>
				<button
					type="button"
					data-dashboard-handle
					aria-label={t(side === "left" ? "dashboard.moveRight" : "dashboard.moveLeft")}
					className="absolute inset-y-0 left-1/2 flex w-16 -translate-x-1/2 cursor-[inherit] items-center justify-center rounded-lg"
					// A key or a screen reader's activation; a finger's tap (which has a
					// count) is a drag that went nowhere.
					onClick={(e) => {
						if (e.detail === 0) setDashboardSide(side === "left" ? "right" : "left");
					}}
					onKeyDown={onHandleKey}
				>
					<GrabBar />
				</button>
				<div className="flex items-center justify-between max-w-lg">
					<h2 className="inline-flex items-center gap-1.5 px-1 text-sm font-medium text-th-text">
						<BarChart3 className="w-4 h-4" />
						{t("dashboard.title")}
					</h2>
					<div className="flex items-center gap-1">
						<button
							type="button"
							data-dashboard-close
							onClick={onClose}
							aria-label={t("common.close")}
							className="p-2 rounded-lg text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06] transition-colors"
						>
							<X className="w-[18px] h-[18px]" />
						</button>
					</div>
				</div>
			</div>

			{/* Content. Dashboard scrolls itself, so this wrapper must not — two
			    nested scrollers meant a flick could move either one, and which
			    depended on where the finger landed. */}
			<div className="flex-1 min-h-0 flex flex-col">
				<Dashboard className="flex-1 min-h-0" compact defaultAgent={defaultAgent} />
			</div>
		</div>
	);
}

/**
 * Mounted only while open: closed with a finger still on its header, it hears
 * no release, and a drag kept from then would hold off every later one.
 */
export function DashboardPanel({ isOpen, ...props }: OpenPanelProps & { isOpen: boolean }) {
	return isOpen ? <OpenPanel {...props} /> : null;
}
