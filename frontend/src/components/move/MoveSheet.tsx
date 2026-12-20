import { Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useServerReachable } from "../../hooks/usePeers";
import { boardGroupOf } from "../../../../shared/board-groups";
import type { ExtendedSessionResponse } from "../../../../shared/types";
import { commitMove, UNDO_SECONDS } from "../../services/block-moves";
import {
	areasOf,
	blockNames,
	blockOf,
	blocksIn,
	firstGoal,
	half,
	judge,
	type MoveGoal,
	moveSessions,
	type Side,
	windowsOf,
	windowTitle,
} from "../../utils/block-move";
import { sessionTitle } from "../../utils/main-session";
import { Lamp } from "../Lamp";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { SplitMap } from "./SplitMap";

const SIDES: readonly Side[] = ["left", "right", "top", "bottom"];

/** What is picked so far. Ids, because the sessions themselves are replaced by every list push. */
interface Picked {
	/** `null` is a new session, and a new window. */
	sessionId: string | null;
	windowId: string | null;
	blockId: string | null;
	side: Side | "swap";
}

function pickedFrom(goal: MoveGoal, sessions: ExtendedSessionResponse[]): Picked {
	if (goal.kind === "new-session") return { sessionId: null, windowId: null, blockId: null, side: "right" };
	const session = sessions.find((s) => s.id === goal.session.id);
	if (goal.kind !== "beside" || !session) return { sessionId: goal.session.id, windowId: null, blockId: null, side: "right" };
	return {
		sessionId: session.id,
		windowId: blockOf(session, goal.blockId)?.windowId ?? null,
		blockId: goal.blockId,
		side: goal.side,
	};
}

/**
 * Choosing where a block goes: the session, its window, and on a tablet the
 * block to go beside. The button says what will happen in words, and is the
 * only thing here that moves anything.
 *
 * A phone shows one block at a time, so it is not asked for a position: a
 * block put in another window goes along that window's right edge, which is
 * where a tablet will show it.
 */
export function MoveSheet({
	session: from,
	blockId,
	sessions,
	phone,
	onClose,
}: {
	session: ExtendedSessionResponse;
	blockId: string;
	sessions: ExtendedSessionResponse[];
	phone: boolean;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const still = useServerReachable() === false;
	const choices = moveSessions(sessions, from).own.filter((s) => !s.main);
	const [picked, setPicked] = useState(() => {
		// A phone shows a block of its own window anyway, so it starts elsewhere.
		const other = choices.find((s) => s.id !== from.id);
		const start: MoveGoal = !phone
			? firstGoal(from, blockId, choices)
			: other
				? { kind: "window", session: other, beforeWindowId: null }
				: { kind: "new-session" };
		return pickedFrom(start, choices);
	});

	const own = blockOf(from, blockId)?.windowId;
	const session = choices.find((s) => s.id === picked.sessionId);
	const others = (s: ExtendedSessionResponse, windowId: string) =>
		blocksIn(s, windowId).filter((b) => b.blockId !== blockId);
	// Its own window is only a place while something else is in it.
	const windows = session ? windowsOf(session).filter((w) => others(session, w.id).length > 0) : [];
	const window = windows.find((w) => w.id === picked.windowId);
	const neighbours = session && window ? others(session, window.id) : [];
	const anchor = neighbours.find((b) => b.blockId === picked.blockId) ?? neighbours[0];

	const goal: MoveGoal = !session
		? { kind: "new-session" }
		: !window || !anchor
			? { kind: "window", session, beforeWindowId: null }
			: phone
				? { kind: "edge", session, windowId: window.id, side: "right" }
				: picked.side === "swap"
					? { kind: "swap", session, blockId: anchor.blockId }
					: { kind: "beside", session, blockId: anchor.blockId, side: picked.side };
	const verdict = judge({ kind: "block", session: from, blockId }, goal, t);

	const pickSession = (id: string | null) => {
		const next = choices.find((s) => s.id === id);
		const shown = next && others(next, next.activeWindowId ?? "").length > 0 ? next.activeWindowId : undefined;
		// A phone starts every session it picks on a window of the block's own,
		// as it does the first: picked again, a session must not mean somewhere else.
		setPicked({ ...picked, sessionId: id, windowId: phone ? null : (shown ?? null), blockId: null });
	};

	const names = session ? blockNames(session, t) : undefined;
	const areas = session && window ? areasOf(session, window.id) : undefined;
	const at = anchor && areas?.get(anchor.blockId);
	const preview = verdict.ok && at && (picked.side === "swap" ? at : half(at, picked.side));
	const percent = (r: { x: number; y: number; width: number; height: number }) => ({
		left: `${r.x * 100}%`,
		top: `${r.y * 100}%`,
		width: `${r.width * 100}%`,
		height: `${r.height * 100}%`,
	});

	const name = blockNames(from, t).get(blockId) ?? "";
	const title = t("move.title", { name });

	return (
		<Sheet label={title} title phone={phone} onClose={onClose}>
			<form
				data-testid="move-sheet"
				onSubmit={(e) => {
					e.preventDefault();
					if (!verdict.ok) return;
					onClose();
					void commitMove({ kind: "block", session: from, blockId }, goal);
				}}
			>
				<p className="mb-3 text-caption text-th-text-muted">
					{t("move.from", { session: sessionTitle(from, t), window: own ? windowTitle(from, own, t) : "" })}
				</p>

				<Group legend={t("move.toSession")}>
					{choices.map((s) => {
						const state = boardGroupOf(s);
						return (
							<Choice
								key={s.id}
								group="session"
								value={s.id}
								checked={picked.sessionId === s.id}
								onPick={() => pickSession(s.id)}
								// The state is written under it: in Mono a lone lamp is told
								// from another only by how bright it is.
								lead={<Lamp variant="single" still={still} state={state} />}
								label={sessionTitle(s, t)}
								detail={[
									t(`board.${state}`),
									t("move.blocks", { count: s.blocks?.length ?? 0 }),
									s.id === from.id ? t("move.here") : undefined,
								]
									.filter(Boolean)
									.join(" · ")}
							/>
						);
					})}
					<Choice
						group="session"
						value="new"
						checked={picked.sessionId === null}
						onPick={() => pickSession(null)}
						lead={<Plus className="h-4 w-4" />}
						label={t("move.newSessionChoice")}
					/>
				</Group>

				{session && (
					<Group legend={t("move.place")}>
						{windows.map((w) => (
							<Choice
								key={w.id}
								group="window"
								value={w.id}
								checked={window?.id === w.id}
								onPick={() => setPicked({ ...picked, windowId: w.id, blockId: null })}
								lead={<SplitMap areas={areasOf(session, w.id)} marked={blockId} />}
								label={
									phone ? t("move.sameWindow", { window: windowTitle(session, w.id, t) }) : windowTitle(session, w.id, t)
								}
								detail={
									session.id === from.id && w.id === own
										? t("move.here")
										: phone
											? t("move.sameWindowNote")
											: undefined
								}
							/>
						))}
						<Choice
							group="window"
							value="new"
							checked={!window}
							onPick={() => setPicked({ ...picked, windowId: null, blockId: null })}
							lead={<Plus className="h-4 w-4" />}
							label={t("move.newWindow")}
						/>
					</Group>
				)}

				{!phone && session && window && anchor && (
					<fieldset className="mb-3 min-w-0">
						<legend className="mb-1.5 text-caption font-semibold text-th-text-muted">{t("move.position")}</legend>
						<div className="relative mb-2 h-44 overflow-hidden rounded-control border border-th-border bg-th-bg">
							{[...(areas ?? [])].map(([id, r]) => (
								<div key={id} className="absolute p-0.5" style={percent(r)}>
									<label
										className={`relative flex h-full items-center justify-center overflow-hidden rounded-chip border p-1 text-center text-body ${
											id === blockId
												? "border-dashed border-th-border text-th-text-muted"
												: anchor.blockId === id
													? "cursor-pointer border-th-text-secondary bg-th-surface-active"
													: "cursor-pointer border-th-border bg-th-surface-hover"
										} has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-th-text`}
									>
										{id !== blockId && (
											<input
												type="radio"
												name="move-block"
												value={id}
												checked={anchor.blockId === id}
												onChange={() => setPicked({ ...picked, blockId: id })}
												className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
											/>
										)}
										<span className="line-clamp-2">{names?.get(id)}</span>
									</label>
								</div>
							))}
							{preview && (
								<div
									className="pointer-events-none absolute flex items-center justify-center rounded-chip border-2 border-key bg-key/15"
									style={percent(preview)}
								>
									<span className="rounded-chip bg-key px-2 py-0.5 text-body font-semibold text-key-text">
										{picked.side === "swap" ? t("move.side.swap") : t("move.preview.here")}
									</span>
								</div>
							)}
						</div>
						<div className="grid grid-cols-5 gap-1.5">
							{([...SIDES, "swap"] as const).map((side) => (
								<Choice
									key={side}
									group="side"
									value={side}
									checked={picked.side === side}
									onPick={() => setPicked({ ...picked, side })}
									label={t(`move.side.${side}`)}
									centred
								/>
							))}
						</div>
					</fieldset>
				)}

				<p role="status" className="min-h-5 text-body text-th-text-muted">
					{verdict.ok ? verdict.note : verdict.text}
				</p>
				<Button
					type="submit"
					variant="primary"
					block
					disabled={!verdict.ok}
					data-testid="move-submit"
					className="mt-2 py-2 [text-wrap:balance]"
				>
					{verdict.ok ? verdict.text : t("move.refuse.button")}
				</Button>
				<p className="mt-2 text-center text-caption text-th-text-muted">{t("move.keeps", { seconds: UNDO_SECONDS })}</p>
			</form>
		</Sheet>
	);
}

function Group({ legend, children }: { legend: string; children: ReactNode }) {
	return (
		<fieldset className="mb-3 min-w-0">
			<legend className="mb-1.5 mt-2 text-caption font-semibold text-th-text-muted">{legend}</legend>
			<div className="flex flex-col gap-1.5">{children}</div>
		</fieldset>
	);
}

/** One choice of a group, drawn as a row with its radio's own circle. */
function Choice({
	group,
	value,
	checked,
	onPick,
	lead,
	label,
	detail,
	centred = false,
}: {
	group: string;
	value: string;
	checked: boolean;
	onPick: () => void;
	lead?: ReactNode;
	label: string;
	/** A second line: the state, the count, whether it is where the block is now. */
	detail?: string;
	centred?: boolean;
}) {
	return (
		<label
			className={`relative flex min-h-tap cursor-pointer items-center gap-2.5 rounded-control border text-title leading-tight transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-th-text ${
				checked ? "border-key bg-th-surface-active" : "border-th-border hover:bg-th-surface-hover"
			} ${centred ? "justify-center px-1 text-center" : "px-3 py-1.5"}`}
		>
			<input
				type="radio"
				name={`move-${group}`}
				value={value}
				checked={checked}
				onChange={onPick}
				className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
			/>
			{!centred && (
				<span
					aria-hidden="true"
					className={`h-[18px] w-[18px] shrink-0 rounded-full ${checked ? "border-[5px] border-key" : "border-2 border-th-text-faint"}`}
				/>
			)}
			{lead && <span className="flex shrink-0 items-center text-th-text-secondary">{lead}</span>}
			<span className="min-w-0 flex-1">
				<span className={`line-clamp-2 pb-px ${checked ? "font-semibold" : ""}`}>{label}</span>
				{detail && <span className="block truncate text-caption text-th-text-muted">{detail}</span>}
			</span>
		</label>
	);
}
