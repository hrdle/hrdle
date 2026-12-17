import { Lock, Plus } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { boardGroupOf, boardGroupOfPane } from "../../../../shared/board-groups";
import type { ExtendedSessionResponse } from "../../../../shared/types";
import type { DragState, MoveDrag } from "../../services/move-drag";
import {
	areasOf,
	blockNames,
	blockOf,
	moveSessions,
	type Rect,
	refusal,
	windowsOf,
} from "../../utils/block-move";
import { BOARD_TONE } from "../../utils/board-tone";
import { sessionTitle } from "../../utils/main-session";
import { sessionKeyOf } from "../../utils/sessionKey";
import { DwellLine } from "./DwellLine";

const BANNER_PX = 50;
const GAP_PX = 8;

const railWidth = (stage: number) => (stage <= 1000 ? 190 : 236);

const place = (r: Rect) => ({ left: r.x, top: r.y, width: r.width, height: r.height });

/**
 * The panes, and around them what a drag needs: the sessions to move to on the
 * left and, above, a line saying what letting go would do. The panes are only
 * drawn smaller, never resized, so the programs in them notice nothing.
 *
 * The children come from the layout and keep their identity while the drag's
 * own state changes, which is what keeps every terminal from rendering with
 * each movement of the pointer.
 */
export function MoveStage({
	drag,
	sessions,
	peerName,
	stageRef,
	children,
}: {
	drag: MoveDrag;
	sessions: ExtendedSessionResponse[];
	peerName: (peerId: string | undefined) => string | undefined;
	stageRef: RefObject<HTMLDivElement | null>;
	children: ReactNode;
}) {
	const state = useSyncExternalStore(drag.subscribe, drag.get);
	const stage = stageRef.current;
	const size = { width: stage?.offsetWidth ?? 1, height: stage?.offsetHeight ?? 1 };
	const rail = railWidth(size.width);
	const scale = Math.min((size.width - rail - GAP_PX) / size.width, (size.height - BANNER_PX - GAP_PX) / size.height);
	const viewed = state && sessions.find((s) => sessionKeyOf(s) === state.view.sessionKey);

	const dragging = !!state;
	// The pointer is over other things once the panes have been drawn smaller.
	useEffect(() => {
		if (dragging) drag.look();
	}, [dragging, drag]);

	return (
		<div className="relative min-h-0 flex-1 overflow-hidden">
			<div
				ref={stageRef}
				data-onboarding="terminal"
				data-testid="move-stage"
				className={`h-full select-none ${
					dragging
						? "origin-top-left bg-th-bg shadow-xl [&_[data-block-id]]:outline-2 [&_[data-block-id]]:-outline-offset-2 [&_[data-block-id]]:outline-th-border"
						: ""
				}`}
				style={dragging ? { transform: `translate(${rail}px, ${BANNER_PX}px) scale(${scale})` } : undefined}
			>
				{children}
				{state && viewed && <Overlay state={state} viewed={viewed} size={size} scale={scale} />}
			</div>
			{state && (
				<>
					<Rail state={state} sessions={sessions} width={rail} peerName={peerName} />
					<p
						data-testid="move-banner"
						className="absolute right-0 top-0 flex items-center gap-3 truncate px-3 text-[15px]"
						style={{ left: rail, height: BANNER_PX }}
					>
						<span className={`truncate font-semibold ${state.verdict.ok ? "text-th-text" : "text-th-text-muted"}`}>
							{state.verdict.text}
						</span>
						{state.verdict.note && <span className="truncate text-[13px] text-th-text-muted">{state.verdict.note}</span>}
					</p>
					<div
						ref={drag.setGhost}
						className="pointer-events-none fixed left-0 top-0 z-[80] max-w-64 truncate rounded-lg bg-blue-600 px-3 py-2 text-[14px] font-semibold text-white shadow-xl"
					>
						{state.name}
					</div>
				</>
			)}
		</div>
	);
}

/** What is drawn on the panes, in their own pixels; text is undone of the scale. */
function Overlay({
	state,
	viewed,
	size,
	scale,
}: {
	state: DragState;
	viewed: ExtendedSessionResponse;
	size: { width: number; height: number };
	scale: number;
}) {
	const { t } = useTranslation();
	const text = { fontSize: 15 / scale };
	const { aim, preview, previewBack, view, subject } = state;
	const label =
		aim?.kind === "edge"
			? t(`move.preview.edge.${aim.side}`)
			: aim?.kind === "beside"
				? t(`move.preview.${aim.side}`)
				: t("move.preview.swap");
	const names = blockNames(viewed, t);
	return (
		<div className="absolute inset-0 z-[60]" data-testid="move-overlay">
			{view.pictured && (
				<div className="absolute inset-0 bg-th-bg">
					{[...areasOf(viewed, view.windowId)].map(([id, r]) => {
						const block = blockOf(viewed, id);
						const own = subject.kind === "block" && subject.blockId === id;
						return (
							<div
								key={id}
								className="absolute p-1"
								style={place({
									x: r.x * size.width,
									y: r.y * size.height,
									width: r.width * size.width,
									height: r.height * size.height,
								})}
							>
								<div
									className={`h-full overflow-hidden rounded-lg border-2 border-th-border bg-th-surface p-4 ${own ? "opacity-50" : ""}`}
									style={text}
								>
									<p className="flex items-center gap-2 font-semibold text-th-text">
										{block && (block.agent || block.program) && (
											<span className={`h-2.5 w-2.5 shrink-0 rounded-full ${BOARD_TONE[boardGroupOfPane(block)].dot}`} />
										)}
										<span className="truncate">{names.get(id)}</span>
									</p>
									<p className="mt-1 line-clamp-4 text-th-text-muted">{block?.reply?.text ?? block?.currentPath}</p>
								</div>
							</div>
						);
					})}
				</div>
			)}
			{previewBack && (
				<div className="absolute rounded-lg border-4 border-dashed border-blue-500" style={place(previewBack)} />
			)}
			{preview && (
				<div
					data-testid="move-preview"
					className="absolute flex items-center justify-center rounded-lg border-4 border-blue-500 bg-blue-500/30"
					style={place(preview)}
				>
					<span className="rounded-md bg-blue-600 px-3 py-1 font-semibold text-white" style={text}>
						{label}
					</span>
				</div>
			)}
		</div>
	);
}

function Rail({
	state,
	sessions,
	width,
	peerName,
}: {
	state: DragState;
	sessions: ExtendedSessionResponse[];
	width: number;
	peerName: (peerId: string | undefined) => string | undefined;
}) {
	const { t } = useTranslation();
	const from = state.subject.session;
	// Held still for the drag: a list that reorders itself would put another
	// session under the finger at the moment of the drop.
	const [order] = useState(() => {
		const { own, others } = moveSessions(sessions, from);
		return [...own, ...others].map((s) => sessionKeyOf(s));
	});
	const rows = order.flatMap((key) => sessions.find((s) => sessionKeyOf(s) === key) ?? []);
	return (
		<div
			data-move-scroll="y"
			data-testid="move-rail"
			className="absolute inset-y-0 left-0 flex flex-col gap-1 overflow-y-auto p-1.5 [scrollbar-width:none]"
			style={{ width }}
		>
			<div
				data-move-over="new-session"
				className={`flex min-h-12 shrink-0 items-center gap-2 rounded-lg border-2 border-dashed px-2.5 text-[14px] ${
					state.over === "new-session" ? "border-blue-500 bg-blue-500/15" : "border-th-border text-th-text-secondary"
				}`}
			>
				<Plus className="h-4 w-4 shrink-0" />
				{t("move.newSession")}
			</div>
			{rows.map((s) => {
				const key = sessionKeyOf(s);
				const locked = !!refusal(from, s, t);
				const over = state.over === `session ${key}`;
				const viewed = state.view.sessionKey === key;
				const peer = s.peerId === from.peerId ? undefined : peerName(s.peerId);
				const count = windowsOf(s).length;
				return (
					<div
						key={key}
						data-move-over={`session ${key}`}
						className={`relative flex min-h-12 shrink-0 items-center gap-2 overflow-hidden rounded-lg border-2 px-2.5 py-1 ${
							over ? (locked ? "border-th-text-faint" : "border-blue-500 bg-blue-500/15") : "border-transparent"
						} ${viewed ? "bg-th-surface-active" : "bg-th-surface"} ${locked ? "opacity-55" : ""}`}
					>
						{locked ? (
							<Lock className="h-3.5 w-3.5 shrink-0 text-th-text-muted" />
						) : (
							<span className={`h-2 w-2 shrink-0 rounded-full ${BOARD_TONE[boardGroupOf(s)].dot}`} />
						)}
						<span className="min-w-0 flex-1">
							<span className="line-clamp-2 text-[14px] leading-tight text-th-text">{sessionTitle(s, t)}</span>
							<span className="block truncate text-[13px] text-th-text-muted">
								{key === sessionKeyOf(from) ? t("move.here") : (peer ?? t("move.windows", { count }))}
							</span>
						</span>
						{over && state.dwelling && <DwellLine />}
					</div>
				);
			})}
		</div>
	);
}
