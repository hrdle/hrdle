import type { TFunction } from "i18next";
import {
	type BlockInfo,
	type BlockMoveTarget,
	type ExtendedSessionResponse,
	LOCAL_PEER_ID,
	samePeerId,
	type WindowInfo,
	type WindowMoveTarget,
} from "../../../shared/types";
import { paneName } from "../components/workspace-list/PaneRows";
import { sessionTitle } from "./main-session";
import { visiblePanes } from "./panes";
import { windowName } from "./session-card";

/**
 * Where a block or a window can be moved to, shared by the two ways of saying
 * so - dragging it there and choosing it in the move sheet - so that both name
 * a place in the same words and refuse the same ones.
 */

export type Side = "left" | "right" | "top" | "bottom";

export type MoveSession = Pick<
	ExtendedSessionResponse,
	"id" | "name" | "customTitle" | "main" | "peerId" | "state" | "blocks" | "windows" | "activeWindowId" | "theme"
>;

export type MoveSubject =
	| { kind: "block"; session: MoveSession; blockId: string }
	| { kind: "window"; session: MoveSession; windowId: string };

export type MoveGoal =
	| { kind: "beside"; session: MoveSession; blockId: string; side: Side }
	| { kind: "swap"; session: MoveSession; blockId: string }
	| { kind: "edge"; session: MoveSession; windowId: string; side: Side }
	/** A window of its own, or a window's place in the order; `null` is last. */
	| { kind: "window"; session: MoveSession; beforeWindowId: string | null }
	| { kind: "new-session" };

export interface Verdict {
	ok: boolean;
	/** What letting go here does, or why nothing can be done here. */
	text: string;
	/** What else it does. */
	note?: string;
}

/** A rectangle in whatever unit its maker used. */
export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

// ---------------------------------------------------------------------------
// What a session holds
// ---------------------------------------------------------------------------

/** The windows of a session; a list of one is not sent, so it is made up here. */
export function windowsOf(session: MoveSession): WindowInfo[] {
	if (session.windows?.length) return session.windows;
	const id = session.activeWindowId ?? session.blocks?.find((b) => b.windowId)?.windowId;
	return id ? [{ id, label: "1", blockCount: session.blocks?.length ?? 0, active: true }] : [];
}

export function blocksIn(session: MoveSession, windowId: string | undefined): BlockInfo[] {
	return (session.blocks ?? []).filter((b) => b.windowId === windowId);
}

export function blockOf(session: MoveSession, blockId: string): BlockInfo | undefined {
	return session.blocks?.find((b) => b.blockId === blockId);
}

/**
 * The names blocks are told apart by. Two Claude Codes in one session have the
 * same name, so those are numbered; a shell says what runs in it.
 */
export function blockNames(session: MoveSession, t: TFunction): Map<string, string> {
	const blocks = session.blocks ?? [];
	const plain = (b: BlockInfo) => {
		const command = b.currentCommand;
		const shell = !b.label && !b.agentName && !b.agent && !b.program;
		return shell && command && !/^-?(ba|z|fi|da|k)?sh$/.test(command) ? command : paneName(b, t);
	};
	const count = new Map<string, number>();
	for (const b of blocks) count.set(plain(b), (count.get(plain(b)) ?? 0) + 1);
	const seen = new Map<string, number>();
	return new Map(
		blocks.map((b) => {
			const name = plain(b);
			const nth = (seen.get(name) ?? 0) + 1;
			seen.set(name, nth);
			return [b.blockId, (count.get(name) ?? 0) > 1 ? `${name} ${nth}` : name];
		}),
	);
}

export function blockNameIn(session: MoveSession, blockId: string, t: TFunction): string {
	return blockNames(session, t).get(blockId) ?? t("session.shell");
}

/** The name a person gave a window, else its first agent and how many are beside it. */
export function windowTitle(session: MoveSession, windowId: string, t: TFunction): string {
	const given = windowName(session.windows, windowId);
	if (given) return given;
	const blocks = blocksIn(session, windowId);
	const lead = blocks.find((b) => b.agent) ?? blocks[0];
	if (!lead) return t("session.shell");
	const name = blockNameIn(session, lead.blockId, t);
	return blocks.length > 1 ? `${name} +${blocks.length - 1}` : name;
}

// ---------------------------------------------------------------------------
// Arrangement
// ---------------------------------------------------------------------------

/** Each block's place in its window, as fractions of the window. */
export function areasOf(session: MoveSession, windowId: string | undefined): Map<string, Rect> {
	const blocks = blocksIn(session, windowId);
	if (blocks.length === 1) {
		return new Map([[blocks[0].blockId, { x: 0, y: 0, width: 1, height: 1 }]]);
	}
	return new Map(
		blocks.flatMap((b) => {
			const a = b.area;
			return a ? [[b.blockId, { x: a.x, y: a.y, width: a.w, height: a.h }] as const] : [];
		}),
	);
}

/**
 * Whether a block already sits where a move would put it. Only the areas are
 * known here, and some pictures can be cut in more than one order (three
 * columns, four quarters): it sits there only when every order says so, and
 * the server, which knows the order, refuses the rest.
 */
export function sitsAt(
	areas: Map<string, Rect>,
	blockId: string,
	anchor: { blockId: string } | "window",
	side: Side,
): boolean {
	const rect = (id: string) => areas.get(id) as Rect;
	const sits = (ids: string[], whole: boolean): boolean => {
		const answers: boolean[] = [];
		for (const [axis, size, first, last] of [
			["x", "width", "left", "right"],
			["y", "height", "top", "bottom"],
		] as const) {
			const end = (id: string) => rect(id)[axis] + rect(id)[size];
			const cuts = [...new Set(ids.map((id) => end(id).toFixed(3)))];
			for (const at of cuts.map(Number)) {
				const before = ids.filter((id) => end(id) <= at + 0.01);
				const after = ids.filter((id) => rect(id)[axis] >= at - 0.01);
				if (!after.length || before.length + after.length !== ids.length) continue;
				const inFirst = before.includes(blockId);
				const [mine, other] = inFirst ? [before, after] : [after, before];
				if (mine.length > 1) answers.push(sits(mine, false));
				else if ((inFirst ? first : last) !== side) answers.push(false);
				else answers.push(anchor === "window" ? whole : other.length === 1 && other[0] === anchor.blockId);
			}
		}
		return answers.length > 0 && answers.every(Boolean);
	};
	return sits([...areas.keys()], true);
}

/** The half of a block a new neighbour takes. */
export function half(r: Rect, side: Side, share = 0.5): Rect {
	const w = r.width * share;
	const h = r.height * share;
	switch (side) {
		case "left":
			return { ...r, width: w };
		case "right":
			return { ...r, x: r.x + r.width - w, width: w };
		case "top":
			return { ...r, height: h };
		case "bottom":
			return { ...r, y: r.y + r.height - h, height: h };
	}
}

/** How near the rim of the window counts as its whole edge, in pixels. */
const RIM_PX = 20;
/** How much of a block from its border in is its side; the rest is its middle. */
const SIDE_SHARE = 0.29;
/** What a block put along a whole edge gets; the server uses the same. */
export const EDGE_SHARE = 0.4;

export type StageAim =
	| { kind: "edge"; side: Side }
	| { kind: "beside"; blockId: string; side: Side }
	| { kind: "swap"; blockId: string }
	| { kind: "self" }
	| null;

function closestSide(left: number, right: number, top: number, bottom: number): [Side, number] {
	const sides: [Side, number][] = [
		["left", left],
		["right", right],
		["top", top],
		["bottom", bottom],
	];
	return sides.reduce((a, b) => (b[1] < a[1] ? b : a));
}

/** What a point on the stage names. `scale` is how much the stage is shrunk. */
export function aimOnStage(
	point: { x: number; y: number },
	stage: { width: number; height: number },
	boxes: Map<string, Rect>,
	subject: string,
	scale = 1,
): StageAim {
	const { x, y } = point;
	if (x < 0 || y < 0 || x > stage.width || y > stage.height) return null;
	if (boxes.size > 1) {
		const [side, distance] = closestSide(x, stage.width - x, y, stage.height - y);
		if (distance < RIM_PX / scale) return { kind: "edge", side };
	}
	// The divider between two blocks belongs to whichever is nearer.
	const slack = 5;
	for (const [blockId, r] of boxes) {
		if (x < r.x - slack || x > r.x + r.width + slack || y < r.y - slack || y > r.y + r.height + slack) continue;
		if (blockId === subject) return { kind: "self" };
		const fx = (x - r.x) / r.width;
		const fy = (y - r.y) / r.height;
		const [side, distance] = closestSide(fx, 1 - fx, fy, 1 - fy);
		return distance > SIDE_SHARE ? { kind: "swap", blockId } : { kind: "beside", blockId, side };
	}
	return null;
}

/** The nearest block on one side of another, for moving with the keyboard. */
export function neighbour(boxes: Map<string, Rect>, blockId: string, side: Side): string | undefined {
	const a = boxes.get(blockId);
	if (!a) return undefined;
	const centre = (r: Rect) => [r.x + r.width / 2, r.y + r.height / 2];
	const [ax, ay] = centre(a);
	const lies = (r: Rect) =>
		side === "left"
			? r.x + r.width <= a.x + 1
			: side === "right"
				? r.x >= a.x + a.width - 1
				: side === "top"
					? r.y + r.height <= a.y + 1
					: r.y >= a.y + a.height - 1;
	let best: { id: string; d: number } | undefined;
	for (const [id, r] of boxes) {
		if (id === blockId || !lies(r)) continue;
		const [x, y] = centre(r);
		const d = Math.hypot(x - ax, y - ay);
		if (!best || d < best.d) best = { id, d };
	}
	return best?.id;
}

// ---------------------------------------------------------------------------
// Judging and asking
// ---------------------------------------------------------------------------

export function subjectName(subject: MoveSubject, t: TFunction): string {
	return subject.kind === "block"
		? blockNameIn(subject.session, subject.blockId, t)
		: windowTitle(subject.session, subject.windowId, t);
}

const sameSession = (a: MoveSession, b: MoveSession) => a.id === b.id && samePeerId(a.peerId, b.peerId);

/** Whether a session is one a block of `from` could go to, and if not, why. */
export function refusal(from: MoveSession, to: MoveSession, t: TFunction): string | undefined {
	if (!samePeerId(from.peerId, to.peerId)) return t("move.refuse.peer");
	if (to.main) return t("move.refuse.intoMain");
	return undefined;
}

/**
 * Whether a move makes sense, in the words a person is shown. The server
 * checks every move again: this list may be seconds old.
 */
export function judge(subject: MoveSubject, goal: MoveGoal, t: TFunction): Verdict {
	const from = subject.session;
	const no = (text: string): Verdict => ({ ok: false, text });
	if (from.main) return no(t("move.refuse.outOfMain"));
	const windowId = subject.kind === "window" ? subject.windowId : blockOf(from, subject.blockId)?.windowId;
	const windows = windowsOf(from);
	const alone = subject.kind === "window" || blocksIn(from, windowId).length === 1;
	const last = alone && windows.length === 1;
	const samePlace = no(t("move.refuse.samePlace"));

	if (goal.kind === "new-session") {
		if (last) return no(t("move.refuse.alreadyAlone"));
		return { ok: true, text: t("move.to.newSession") };
	}

	const refused = refusal(from, goal.session, t);
	if (refused) return no(refused);
	const here = sameSession(from, goal.session);
	const session = sessionTitle(goal.session, t);
	const yes = (inside: string): Verdict => ({
		ok: true,
		text: here ? inside : t("move.to.inSession", { session, place: inside }),
		note: !here && last && goal.kind !== "swap" ? t("move.note.closes", { session: sessionTitle(from, t) }) : undefined,
	});

	if (goal.kind === "window") {
		if (here && alone) {
			const at = windows.findIndex((w) => w.id === windowId);
			const next = windows[at + 1]?.id ?? null;
			if (goal.beforeWindowId === windowId || goal.beforeWindowId === next) return samePlace;
			return yes(t("move.to.order"));
		}
		return yes(t(subject.kind === "window" ? "move.to.session" : "move.to.newWindow"));
	}
	if (subject.kind === "window") return no(t("move.refuse.windowIntoWindow"));

	if (goal.kind === "edge") {
		const areas = areasOf(goal.session, goal.windowId);
		if (here && goal.windowId === windowId && (areas.size < 2 || sitsAt(areas, subject.blockId, "window", goal.side))) {
			return samePlace;
		}
		return yes(
			here && goal.windowId === windowId
				? t(`move.to.edge.${goal.side}`)
				: t("move.to.window", { window: windowTitle(goal.session, goal.windowId, t) }),
		);
	}
	if (goal.blockId === subject.blockId) return samePlace;
	const name = blockNameIn(goal.session, goal.blockId, t);
	if (goal.kind === "swap") return yes(t("move.to.swap", { name }));
	const target = blockOf(goal.session, goal.blockId);
	if (here && target?.windowId === windowId) {
		if (sitsAt(areasOf(from, windowId), subject.blockId, { blockId: goal.blockId }, goal.side)) return samePlace;
	}
	return yes(t(`move.to.beside.${goal.side}`, { name }));
}

/** A goal as the server is asked for it. */
export function targetOf(goal: MoveGoal, newSessionName: string): BlockMoveTarget & WindowMoveTarget {
	switch (goal.kind) {
		case "new-session":
			return { newSession: { name: newSessionName } };
		case "window":
			return { sessionId: goal.session.id, beforeWindowId: goal.beforeWindowId };
		case "edge":
			return { sessionId: goal.session.id, windowId: goal.windowId, side: goal.side };
		case "swap":
			return { sessionId: goal.session.id, blockId: goal.blockId, side: "swap" };
		case "beside":
			return { sessionId: goal.session.id, blockId: goal.blockId, side: goal.side };
	}
}

/** What a session made for a block is called until somebody renames it. */
export function newSessionName(subject: MoveSubject, t: TFunction): string {
	const block =
		subject.kind === "block"
			? blockOf(subject.session, subject.blockId)
			: blocksIn(subject.session, subject.windowId)[0];
	const dir = block?.currentPath?.replace(/\/+$/, "").split("/").pop();
	return (dir || subjectName(subject, t)).slice(0, 100);
}

/** The sessions a move can be pictured in: those still running, the subject's server first. */
export function moveSessions<S extends MoveSession>(sessions: S[], from: MoveSession): { own: S[]; others: S[] } {
	const running = sessions.filter((s) => s.state !== "lost");
	return {
		own: running.filter((s) => samePeerId(s.peerId, from.peerId)),
		others: running.filter((s) => !samePeerId(s.peerId, from.peerId)),
	};
}

/** The goal the move sheet opens on: beside a neighbour, else somewhere else entirely. */
export function firstGoal(from: MoveSession, blockId: string, sessions: MoveSession[]): MoveGoal {
	const windowId = blockOf(from, blockId)?.windowId;
	const beside = (session: MoveSession, inWindow: string | undefined): MoveGoal | undefined => {
		const other = blocksIn(session, inWindow).find((b) => b.blockId !== blockId);
		return other && { kind: "beside", session, blockId: other.blockId, side: "right" };
	};
	const here = beside(from, windowId);
	if (here) return here;
	const window = windowsOf(from).find((w) => w.id !== windowId);
	const there = window && beside(from, window.id);
	if (there) return there;
	const other = sessions.find((s) => s.id !== from.id && !s.main && samePeerId(s.peerId, from.peerId));
	if (!other) return { kind: "new-session" };
	return beside(other, visiblePanes(other)[0]?.windowId) ?? { kind: "window", session: other, beforeWindowId: null };
}

/** Draws a block along the edge, or beside another, at the size it would get. */
export function previewOf(aim: StageAim, boxes: Map<string, Rect>, stage: { width: number; height: number }): Rect | undefined {
	if (!aim || aim.kind === "self") return undefined;
	if (aim.kind === "edge") return half({ x: 0, y: 0, ...stage }, aim.side, EDGE_SHARE);
	const r = boxes.get(aim.blockId);
	return r && (aim.kind === "swap" ? r : half(r, aim.side));
}

export const peerOf = (s: { peerId?: string }) => s.peerId ?? LOCAL_PEER_ID;

