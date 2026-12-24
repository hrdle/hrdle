import { Plus } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { MoveDrag } from "../../services/move-drag";
import { areasOf, blocksIn, type MoveSession, windowsOf, windowTitle } from "../../utils/block-move";
import { sessionKeyOf } from "../../utils/sessionKey";
import { DwellLine } from "./DwellLine";
import { SplitMap } from "./SplitMap";

/**
 * The windows of the session on screen, in its header. A drag can put a block
 * in one, and a window itself can be dragged along the row or out of it.
 * During a drag the row shows the windows of whichever session is pictured.
 */
export function WindowTabs({
	session,
	sessions,
	drag,
	onSelect,
	onCreate,
}: {
	session: MoveSession;
	sessions: MoveSession[];
	drag: MoveDrag;
	onSelect: (windowId: string) => void;
	onCreate: () => void;
}) {
	const { t } = useTranslation();
	const state = useSyncExternalStore(drag.subscribe, drag.get);
	const viewed = (state && sessions.find((s) => sessionKeyOf(s) === state.view.sessionKey)) || session;
	const activeId = state ? state.view.windowId : session.activeWindowId;
	const windows = windowsOf(viewed);
	const leaving = state?.verdict.ok && state.goal?.kind !== "swap" ? state.subject : undefined;
	const vanishes = (windowId: string) =>
		leaving?.kind === "block" &&
		leaving.session.id === viewed.id &&
		blocksIn(viewed, windowId).length === 1 &&
		blocksIn(viewed, windowId)[0].blockId === leaving.blockId;

	const row = useRef<HTMLElement>(null);
	useEffect(() => {
		if (!activeId) return;
		const tab = row.current?.querySelector<HTMLElement>(`[data-window-id="${CSS.escape(activeId)}"]`);
		tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [activeId]);

	// Once a window has been lifted the finger moves it instead of scrolling the
	// row. React listens passively, and the browser has settled whether a touch
	// can be refused by the time it starts, so this is in place beforehand.
	useEffect(() => {
		const el = row.current;
		const refuseScroll = (e: TouchEvent) => {
			if (drag.get()) e.preventDefault();
		};
		el?.addEventListener("touchmove", refuseScroll, { passive: false });
		return () => el?.removeEventListener("touchmove", refuseScroll);
	}, [drag]);

	const caret = (at: string | null) =>
		state?.caret === at && (
			<span className="absolute inset-y-1 -left-1 z-10 w-1 rounded-full bg-key" aria-hidden="true" />
		);

	return (
		<nav
			ref={row}
			aria-label={t("move.window")}
			data-testid="window-tabs"
			data-move-scroll="x"
			className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
		>
			{windows.map((w) => {
				const name = windowTitle(viewed, w.id, t);
				const active = w.id === activeId;
				const over = state?.over === `window ${w.id}`;
				// While a block is held every other window is somewhere it can go.
				const target = state?.subject.kind === "block" && !active;
				return (
					<div key={w.id} className="relative shrink-0">
						{caret(w.id)}
						<button
							type="button"
							data-window-id={w.id}
							data-move-over={`window ${w.id}`}
							aria-current={active ? "true" : undefined}
							title={name}
							onClick={() => !active && onSelect(w.id)}
							onPointerDown={(e) => {
								if (viewed.main) return;
								drag.press(e, { kind: "window", session: viewed, windowId: w.id }, true);
							}}
							style={{ touchAction: "pan-x", WebkitTouchCallout: "none" }}
							className={`relative flex h-10 max-w-56 select-none items-center gap-2 overflow-hidden rounded-md px-2.5 text-[13px] transition-colors ${
								active
									? "bg-th-surface-active font-medium text-th-text"
									: "text-th-text-secondary hover:bg-th-tint/[0.06] hover:text-th-text"
							} ${over ? "ring-2 ring-inset ring-key bg-th-surface-active text-th-text" : target ? "outline-dashed outline-[1.5px] -outline-offset-[1.5px] outline-th-text-faint" : ""} ${vanishes(w.id) ? "line-through opacity-60" : ""}`}
						>
							<SplitMap
								areas={areasOf(viewed, w.id)}
								marked={state?.subject.kind === "block" ? state.subject.blockId : undefined}
							/>
							<span className="truncate">{name}</span>
							{over && state?.dwelling && <DwellLine />}
						</button>
					</div>
				);
			})}
			{!viewed.main && (
				<div className="relative shrink-0">
					{caret(null)}
					<button
						type="button"
						data-move-over="new-window"
						data-testid="new-window"
						onClick={onCreate}
						aria-label={t("session.newTab")}
						title={t("session.newTab")}
						className="group flex h-[44px] min-w-[44px] items-center justify-center"
					>
						{/* Drawn like the tabs; the button around it is 44px, in px since rem scales. */}
						<span
							className={`flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-md text-th-text-muted group-hover:bg-th-tint/[0.06] group-hover:text-th-text ${
								state?.over === "new-window"
									? "ring-2 ring-inset ring-key bg-th-surface-active px-2.5 text-th-text"
									: state
										? "outline-dashed outline-[1.5px] -outline-offset-[1.5px] outline-th-text-faint px-2.5"
										: ""
							}`}
						>
							<Plus className="h-[18px] w-[18px]" />
							{/* Said in words while something is held, since the plus alone is easy to miss as a place. */}
							{state && <span className="text-[13px]">{t("move.newWindow")}</span>}
						</span>
					</button>
				</div>
			)}
			{/* The rest of the row, so a drop does not have to hit the plus. */}
			<div className="h-10 min-w-0 flex-1" data-move-over={viewed.main ? undefined : "new-window"} />
		</nav>
	);
}
