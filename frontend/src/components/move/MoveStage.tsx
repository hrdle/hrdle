import { Lock, Plus } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useServerReachable } from "../../hooks/usePeers";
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
import { sessionTitle } from "../../utils/main-session";
import { toHomeShortPath } from "../../utils/path";
import { sessionKeyOf } from "../../utils/sessionKey";
import { Lamp } from "../Lamp";
import { DwellLine } from "./DwellLine";
import { SplitMap } from "./SplitMap";

const BANNER_PX = 52;
const GAP_PX = 12;

const railWidth = (stage: number) => (stage <= 1000 ? 210 : 248);

const place = (r: Rect) => ({ left: r.x, top: r.y, width: r.width, height: r.height });

/**
 * The panes, and around them what a drag needs: the sessions to move to on the
 * right and, above, a line saying what letting go would do. The panes are only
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
	const { t } = useTranslation();
	const state = useSyncExternalStore(drag.subscribe, drag.get);
	const stage = stageRef.current;
	const size = { width: stage?.offsetWidth ?? 1, height: stage?.offsetHeight ?? 1 };
	const rail = railWidth(size.width);
	const scale = Math.min(
		(size.width - rail - 2 * GAP_PX) / size.width,
		(size.height - BANNER_PX - GAP_PX) / size.height,
	);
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
						? "origin-top-left bg-th-bg shadow-float outline outline-1 outline-th-border [&_[data-block-id]]:outline-1 [&_[data-block-id]]:-outline-offset-1 [&_[data-block-id]]:outline-th-border"
						: ""
				}`}
				style={dragging ? { transform: `translate(${GAP_PX}px, ${BANNER_PX}px) scale(${scale})` } : undefined}
			>
				{children}
				{state && viewed && <Overlay state={state} viewed={viewed} size={size} scale={scale} />}
			</div>
			{state && (
				<>
					<div
						className="absolute top-0 flex items-center justify-center px-2"
						style={{ left: GAP_PX, width: size.width * scale, height: BANNER_PX }}
					>
						<p
							data-testid="move-banner"
							className={`max-w-full truncate rounded-control px-4 py-2 text-body ${
								state.verdict.ok
									? "bg-key font-semibold text-key-text"
									: "border border-th-border bg-th-surface-active text-th-text-secondary"
							}`}
						>
							{[
								state.verdict.text,
								state.verdict.ok ? t("move.banner.drop") : undefined,
								t(state.touch ? "move.banner.cancelTouch" : "move.banner.cancelKeys"),
							]
								.filter(Boolean)
								.join(" · ")}
							{state.verdict.note && <span className="ml-2 font-normal opacity-80">{state.verdict.note}</span>}
						</p>
					</div>
					<Rail state={state} sessions={sessions} width={rail} peerName={peerName} />
					<Ghost state={state} setRef={drag.setGhost} />
				</>
			)}
		</div>
	);
}

/** What follows the pointer: the block's strip, picked up. */
function Ghost({ state, setRef }: { state: DragState; setRef: (el: HTMLElement | null) => void }) {
	const { t } = useTranslation();
	const still = useServerReachable() === false;
	const { subject } = state;
	const block = subject.kind === "block" ? blockOf(subject.session, subject.blockId) : undefined;
	const lamp = block ? boardGroupOfPane(block) : undefined;
	return (
		<div ref={setRef} className="pointer-events-none fixed left-0 top-0 z-[80] w-60">
			<div className="-rotate-[1.5deg] overflow-hidden rounded-control border border-key bg-th-bg shadow-float">
				<div className="flex items-center gap-2 bg-th-surface-active px-2.5 py-1.5 text-caption">
					{lamp ? (
						<Lamp variant="single" still={still} state={lamp} size="sm" />
					) : (
						subject.kind === "window" && <SplitMap areas={areasOf(subject.session, subject.windowId)} />
					)}
					<span className="truncate font-semibold text-th-text">{state.name}</span>
					{lamp && <span className="shrink-0 text-th-text-muted">{t(`board.${lamp}`)}</span>}
				</div>
				{block?.currentPath && (
					<p className="truncate px-2.5 py-1 font-mono text-caption text-th-text-muted">
						{toHomeShortPath(block.currentPath)}
					</p>
				)}
			</div>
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
	const still = useServerReachable() === false;
	const text = { fontSize: 15 / scale };
	const { aim, preview, previewBack, view, subject, hole } = state;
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
						const lamp = block && (block.agent || block.program) ? boardGroupOfPane(block) : undefined;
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
									className={`h-full overflow-hidden rounded-control border border-th-border bg-th-surface p-4 ${own ? "opacity-50" : ""}`}
									style={text}
								>
									<p className="flex items-center gap-2 font-semibold text-th-text">
										{lamp && <Lamp variant="single" still={still} state={lamp} />}
										<span className="truncate">{names.get(id)}</span>
										{/* In Mono a lone lamp is told only by how bright it is. */}
										{lamp && <span className="shrink-0 font-normal text-th-text-muted">{t(`board.${lamp}`)}</span>}
									</p>
									<p className="mt-1 line-clamp-4 text-th-text-muted">{block?.reply?.text ?? block?.currentPath}</p>
								</div>
							</div>
						);
					})}
				</div>
			)}
			{hole && (
				<div
					data-testid="move-hole"
					className="absolute flex items-center justify-center border border-dashed border-th-text-faint text-th-text-muted"
					style={{
						...place(hole),
						backgroundColor: "var(--color-th-bg)",
						backgroundImage:
							"repeating-linear-gradient(135deg, var(--color-th-surface) 0 8px, transparent 8px 16px)",
					}}
				>
					<span style={{ fontSize: 18 / scale }}>{t("move.lifted")}</span>
				</div>
			)}
			{previewBack && (
				<div className="absolute rounded-control border-2 border-dashed border-key" style={place(previewBack)} />
			)}
			{preview && (
				<div
					data-testid="move-preview"
					className="absolute flex items-center justify-center rounded-control border-2 border-key bg-key/10"
					style={place(preview)}
				>
					<span
						className="rounded-control bg-th-bg/85 font-semibold text-th-text"
						style={{ fontSize: 22 / scale, padding: `${8 / scale}px ${16 / scale}px` }}
					>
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
	const still = useServerReachable() === false;
	const from = state.subject.session;
	// Held still for the drag: a list that reorders itself would put another
	// session under the finger at the moment of the drop.
	const [order] = useState(() => {
		const { own, others } = moveSessions(sessions, from);
		return [...own, ...others].map((s) => sessionKeyOf(s));
	});
	const rows = order.flatMap((key) => sessions.find((s) => sessionKeyOf(s) === key) ?? []);
	return (
		<aside
			data-testid="move-rail"
			aria-label={t("move.rail.title")}
			className="absolute inset-y-0 right-0 flex flex-col border-l border-th-border bg-th-surface"
			style={{ width }}
		>
			<p className="shrink-0 px-3 pb-1 pt-2.5 text-caption text-th-text-muted">{t("move.rail.title")}</p>
			<div
				data-move-scroll="y"
				className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-2 pb-2 [scrollbar-width:none]"
			>
				{rows.map((s) => {
					const key = sessionKeyOf(s);
					const refused = refusal(from, s, t);
					const over = state.over === `session ${key}`;
					const viewed = state.view.sessionKey === key;
					const peer = s.peerId === from.peerId ? undefined : peerName(s.peerId);
					const windows = windowsOf(s);
					const lamp = boardGroupOf(s);
					return (
						<div
							key={key}
							data-move-over={`session ${key}`}
							className={`relative shrink-0 overflow-hidden rounded-card border px-2.5 py-2 ${
								over && !refused ? "border-key" : "border-th-border"
							} ${viewed || (over && !refused) ? "bg-th-surface-active" : "bg-th-bg"} ${refused ? "opacity-55" : ""}`}
						>
							<div className="flex items-center gap-2">
								{refused ? (
									<Lock className="h-3.5 w-3.5 shrink-0 text-th-text-muted" />
								) : (
									<Lamp variant="single" still={still} state={lamp} />
								)}
								<span className="line-clamp-2 min-w-0 flex-1 text-title font-semibold leading-tight text-th-text">
									{sessionTitle(s, t)}
								</span>
							</div>
							<p className="mt-0.5 truncate text-caption text-th-text-muted">
								{refused ??
									[
										// Beside the lamp in words: in Mono a lone lamp is told only by how bright it is.
										t(`board.${lamp}`),
										key === sessionKeyOf(from) ? t("move.here") : (peer ?? t("move.windows", { count: windows.length })),
									].join(" · ")}
							</p>
							{!refused && (
								<div className="mt-1.5 flex flex-wrap gap-1">
									{windows.map((w) => (
										<SplitMap key={w.id} areas={areasOf(s, w.id)} />
									))}
								</div>
							)}
							{over && state.dwelling && (
								<>
									<p className="mt-1 text-caption text-th-text-secondary">{t("move.rail.dwell")}</p>
									<DwellLine />
								</>
							)}
						</div>
					);
				})}
			</div>
			<div className="shrink-0 border-t border-th-border p-2">
				<div
					data-move-over="new-session"
					className={`flex min-h-tap items-center justify-center gap-2 rounded-card border border-dashed px-2.5 text-body ${
						state.over === "new-session"
							? "border-key bg-th-surface-active text-th-text"
							: "border-th-text-faint text-th-text-secondary"
					}`}
				>
					<Plus className="h-4 w-4 shrink-0" />
					{t("move.to.newSession")}
				</div>
				<p className="mt-2 px-1 text-caption leading-snug text-th-text-muted">
					{t(state.touch ? "move.rail.hintTouch" : "move.rail.hintKeys")}
				</p>
			</div>
		</aside>
	);
}
