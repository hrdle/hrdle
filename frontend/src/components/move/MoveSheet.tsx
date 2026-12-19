import { Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { boardGroupOf } from "../../../../shared/board-groups";
import type { ExtendedSessionResponse } from "../../../../shared/types";
import { commitMove } from "../../services/block-moves";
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
import { BOARD_TONE } from "../../utils/board-tone";
import { sessionTitle } from "../../utils/main-session";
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
 * Choosing where a block goes: the session, its window, and the block to go
 * beside. The button says what will happen in words, and is the only thing
 * here that moves anything.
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
	const choices = moveSessions(sessions, from).own.filter((s) => !s.main);
	const [picked, setPicked] = useState(() => pickedFrom(firstGoal(from, blockId, choices), choices));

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
		: !anchor
			? { kind: "window", session, beforeWindowId: null }
			: picked.side === "swap"
				? { kind: "swap", session, blockId: anchor.blockId }
				: { kind: "beside", session, blockId: anchor.blockId, side: picked.side };
	const verdict = judge({ kind: "block", session: from, blockId }, goal, t);

	const pickSession = (id: string | null) => {
		const next = choices.find((s) => s.id === id);
		const shown = next && others(next, next.activeWindowId ?? "").length > 0 ? next.activeWindowId : undefined;
		setPicked({ ...picked, sessionId: id, windowId: shown ?? null, blockId: null });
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
		<Sheet label={title} phone={phone} onClose={onClose}>
			<form
				data-testid="move-sheet"
				onSubmit={(e) => {
					e.preventDefault();
					if (!verdict.ok) return;
					onClose();
					void commitMove({ kind: "block", session: from, blockId }, goal);
				}}
			>
				<h2 className="text-lg font-bold leading-snug [overflow-wrap:anywhere]">{title}</h2>
				<p className="mb-3 text-[13px] text-th-text-muted">
					{t("move.from", { session: sessionTitle(from, t), window: own ? windowTitle(from, own, t) : "" })}
				</p>

				<Row legend={t("move.session")}>
					{choices.map((s) => (
						<Choice
							key={s.id}
							group="session"
							value={s.id}
							checked={picked.sessionId === s.id}
							onPick={() => pickSession(s.id)}
							icon={<span className={`h-2 w-2 shrink-0 rounded-full ${BOARD_TONE[boardGroupOf(s)].dot}`} />}
							label={sessionTitle(s, t)}
							note={s.id === from.id ? t("move.here") : undefined}
						/>
					))}
					<Choice
						group="session"
						value="new"
						checked={picked.sessionId === null}
						onPick={() => pickSession(null)}
						icon={<Plus className="h-4 w-4 shrink-0" />}
						label={t("move.makeNew")}
					/>
				</Row>

				{session && (
					<Row legend={t("move.window")}>
						{windows.map((w) => (
							<Choice
								key={w.id}
								group="window"
								value={w.id}
								checked={window?.id === w.id}
								onPick={() => setPicked({ ...picked, windowId: w.id, blockId: null })}
								icon={<SplitMap areas={areasOf(session, w.id)} marked={blockId} />}
								label={windowTitle(session, w.id, t)}
								note={session.id === from.id && w.id === own ? t("move.here") : undefined}
							/>
						))}
						<Choice
							group="window"
							value="new"
							checked={!window}
							onPick={() => setPicked({ ...picked, windowId: null, blockId: null })}
							icon={<Plus className="h-4 w-4 shrink-0" />}
							label={t("move.newWindow")}
						/>
					</Row>
				)}

				{session && window && anchor && (
					<fieldset className="mb-3 min-w-0">
						<legend className="mb-1 text-[13px] text-th-text-muted">{t("move.position")}</legend>
						<div className="relative mb-2 h-44 overflow-hidden rounded-lg border border-th-border bg-th-bg">
							{[...(areas ?? [])].map(([id, r]) => (
								<div key={id} className="absolute p-0.5" style={percent(r)}>
									<label
										className={`relative flex h-full items-center justify-center overflow-hidden rounded-md border border-th-border p-1 text-center text-[13px] ${
											id === blockId ? "opacity-45" : "cursor-pointer bg-th-surface-hover"
										} has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-blue-500`}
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
									className="pointer-events-none absolute flex items-center justify-center rounded-md border-2 border-blue-500 bg-blue-500/25"
									style={percent(preview)}
								>
									<span className="rounded-md bg-blue-600 px-2 py-0.5 text-[13px] font-semibold text-white">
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

				<p role="status" className="min-h-5 text-[13px] text-th-text-muted">
					{verdict.ok ? verdict.note : verdict.text}
				</p>
				<div className="mt-2 flex gap-2">
					<button
						type="button"
						onClick={onClose}
						className="min-h-12 shrink-0 rounded-lg bg-th-surface-active px-4 font-semibold hover:bg-th-surface-hover"
					>
						{t("common.cancel")}
					</button>
					<button
						type="submit"
						disabled={!verdict.ok}
						data-testid="move-submit"
						className="min-h-12 min-w-0 flex-1 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white [text-wrap:balance] hover:bg-blue-700 disabled:bg-th-surface-active disabled:text-th-text-muted"
					>
						{verdict.ok ? verdict.text : t("move.refuse.button")}
					</button>
				</div>
			</form>
		</Sheet>
	);
}

function Row({ legend, children }: { legend: string; children: ReactNode }) {
	return (
		<fieldset className="mb-3 min-w-0">
			<legend className="mb-1 text-[13px] text-th-text-muted">{legend}</legend>
			<div className="-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:none]">{children}</div>
		</fieldset>
	);
}

function Choice({
	group,
	value,
	checked,
	onPick,
	icon,
	label,
	note,
	centred = false,
}: {
	group: string;
	value: string;
	checked: boolean;
	onPick: () => void;
	icon?: ReactNode;
	label: string;
	note?: string;
	centred?: boolean;
}) {
	return (
		<label
			className={`relative flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border-[1.5px] text-[14px] leading-tight has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue-500 ${
				checked ? "border-blue-500 bg-blue-500/15" : "border-th-border bg-th-bg"
			} ${centred ? "justify-center px-1 text-center" : "max-w-60 shrink-0 px-3 py-1.5"}`}
		>
			<input
				type="radio"
				name={`move-${group}`}
				value={value}
				checked={checked}
				onChange={onPick}
				className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
			/>
			{icon}
			<span className="min-w-0">
				<span className="line-clamp-2 pb-px">{label}</span>
				{note && <span className="block text-[13px] text-th-text-muted">{note}</span>}
			</span>
		</label>
	);
}
