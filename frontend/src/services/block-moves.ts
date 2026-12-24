import type { TFunction } from "i18next";
import { type BlockMoveResult, MOVE_UNDO_MS, type MoveErrorCode, type PeerClientView } from "../../../shared/types";
import {
	blockNameIn,
	type MoveGoal,
	type MoveSubject,
	newSessionName,
	peerOf,
	subjectName,
	targetOf,
} from "../utils/block-move";
import { sessionTitle } from "../utils/main-session";
import { sessionKeyOf } from "../utils/sessionKey";
import { requestOpenWorkspace } from "../utils/workspace-link";
import { sessionFetch } from "./peer-fetch";

/**
 * The moves made on this page: asking the server for one, what the toast says
 * of it, and taking it back. Kept outside React because a move can be asked
 * for from the layout, the session list and the phone's bar, and its toast
 * outlives whichever of those asked.
 */

/** What the sheet promises; a move's own record carries what the server granted. */
export const UNDO_SECONDS = MOVE_UNDO_MS / 1000;

export interface MoveRecord {
	moveId: string;
	peerId: string;
	fromSessionId: string;
	toSessionId: string;
	blockId: string;
	/** The page went along to where the block is, so an undo brings it back. */
	went: boolean;
	expiresAt: number;
}

export interface MoveToast {
	id: number;
	text: string;
	error?: boolean;
	/** The move this is about, while it can be taken back. */
	record?: MoveRecord;
	/** The block is somewhere this page is not showing. */
	elsewhere?: boolean;
	/** The undo a notice covers, back once the notice goes. */
	covers?: MoveToast;
}

/** The block a menu or the move sheet is open for. */
export interface MoveTarget {
	sessionKey: string;
	blockId: string;
}

interface MoveUiState {
	toast: MoveToast | null;
	menu: MoveTarget | null;
	sheet: MoveTarget | null;
	records: MoveRecord[];
}

let state: MoveUiState = { toast: null, menu: null, sheet: null, records: [] };
const listeners = new Set<() => void>();
const movedListeners = new Set<(sessionKey: string) => void>();
let env: { peers: PeerClientView[]; t: TFunction } | null = null;
let displayed: string | null = null;
let toastId = 0;
let busy = false;

function set(next: Partial<MoveUiState>): void {
	state = { ...state, ...next };
	for (const listener of listeners) listener();
}

export const getMoveUi = () => state;
export function subscribeMoveUi(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Called with the session whose blocks a move or an undo rearranged. */
export function onMoved(listener: (sessionKey: string) => void): () => void {
	movedListeners.add(listener);
	return () => movedListeners.delete(listener);
}

export function configureMoves(next: { peers: PeerClientView[]; t: TFunction }): void {
	env = next;
}

/** The session on this page, which decides whether a toast offers to go there. */
export function setDisplayedSession(sessionKey: string | null): void {
	displayed = sessionKey;
}

export const openBlockMenu = (menu: MoveTarget) => set({ menu, sheet: null });
export const openMoveSheet = (sheet: MoveTarget) => set({ sheet, menu: null });
export const closeMoveUi = () => set({ menu: null, sheet: null });

export function dismissMoveToast(id: number): void {
	const { toast } = state;
	if (toast?.id !== id) return;
	const under = toast.covers;
	const undoable = under?.record && state.records.includes(under.record) && under.record.expiresAt > Date.now();
	set({ toast: undoable ? under : null });
}

/** A notice in front of the undo toast, which stays undoable behind it. */
export function showMoveNotice(text: string, error = false): void {
	const covers = state.toast?.record ? state.toast : state.toast?.covers;
	set({ toast: { id: ++toastId, text, error, covers } });
}

/** The move an undo would take back, as long as the server still can. */
export function lastMove(): MoveRecord | undefined {
	const now = Date.now();
	return state.records.filter((r) => r.expiresAt > now).at(-1);
}

const KNOWN_ERRORS: ReadonlySet<string> = new Set<MoveErrorCode>([
	"main",
	"same_place",
	"block_gone",
	"destination_gone",
	"expired",
	"superseded",
	"failed",
]);

async function post<T>(peerId: string, path: string, body?: unknown): Promise<T> {
	const res = await sessionFetch({ peerId }, env?.peers ?? [], `/api/sessions/${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	}).catch(() => null);
	if (!res) throw new Error("network");
	const data = (await res.json().catch(() => null)) as (T & { code?: string }) | null;
	if (res.ok && data) return data;
	// A server from before this feature has no such route, and says only 404.
	throw new Error(data?.code ?? (res.status === 404 ? "unsupported" : "failed"));
}

function errorText(err: unknown, fallback: "failed" | "undoFailed", t: TFunction): string {
	const code = err instanceof Error ? err.message : "";
	const said = KNOWN_ERRORS.has(code) || code === "unsupported" || code === "network";
	return t(`move.error.${said && !(code === "failed" && fallback === "undoFailed") ? code : fallback}`);
}

function doneText(subject: MoveSubject, goal: MoveGoal, emptied: boolean, t: TFunction): string {
	const name = subjectName(subject, t);
	const from = subject.session;
	const said =
		goal.kind === "new-session"
			? t("move.done.toNewSession", { name })
			: goal.kind === "swap"
				? t("move.done.swapped", { name, other: blockNameIn(goal.session, goal.blockId, t) })
				: goal.session.id !== from.id
					? t("move.done.toSession", { name, session: sessionTitle(goal.session, t) })
					: goal.kind === "beside"
						? t(`move.done.beside.${goal.side}`, { name, other: blockNameIn(goal.session, goal.blockId, t) })
						: goal.kind === "edge"
							? t(`move.done.edge.${goal.side}`, { name })
							: t("move.done.moved", { name });
	return emptied ? `${said} ${t("move.done.closed", { session: sessionTitle(from, t) })}` : said;
}

/** Ask the server for a move that `judge` let through; answers whether it was made. */
export async function commitMove(subject: MoveSubject, goal: MoveGoal): Promise<boolean> {
	if (!env || busy) return false;
	const { t } = env;
	const from = subject.session;
	const peerId = peerOf(from);
	const what =
		subject.kind === "block"
			? `blocks/${encodeURIComponent(subject.blockId)}`
			: `windows/${encodeURIComponent(subject.windowId)}`;
	const fromKey = sessionKeyOf(from);
	// Read now: the page may follow the block before the answer arrives.
	const watching = displayed === fromKey;
	busy = true;
	try {
		const moved = await post<BlockMoveResult>(peerId, `${encodeURIComponent(from.id)}/${what}/move`, {
			to: targetOf(goal, newSessionName(subject, t)),
		});
		const toKey = sessionKeyOf({ id: moved.sessionId, peerId });
		const followed = moved.emptied && watching;
		const record: MoveRecord = {
			moveId: moved.moveId,
			peerId,
			fromSessionId: from.id,
			toSessionId: moved.sessionId,
			blockId: subject.kind === "block" ? subject.blockId : (moved.blockIds[0] ?? ""),
			went: followed,
			expiresAt: Date.now() + moved.undoMs,
		};
		set({
			records: [...state.records, record].slice(-20),
			toast: {
				id: ++toastId,
				text: doneText(subject, goal, moved.emptied, t),
				record,
				elsewhere: !followed && !(displayed === toKey && moved.shown),
			},
		});
		for (const listener of movedListeners) {
			listener(fromKey);
			if (toKey !== fromKey) listener(toKey);
		}
		return true;
	} catch (err) {
		showMoveNotice(errorText(err, "failed", t), true);
		return false;
	} finally {
		busy = false;
	}
}

export async function undoMove(record: MoveRecord | undefined = lastMove()): Promise<void> {
	if (!env || busy) return;
	const { t } = env;
	if (!record) {
		showMoveNotice(t("move.error.nothing"), true);
		return;
	}
	busy = true;
	try {
		await post(record.peerId, `${encodeURIComponent(record.fromSessionId)}/moves/${encodeURIComponent(record.moveId)}/undo`);
		set({ records: state.records.filter((r) => r !== record) });
		showMoveNotice(t("move.done.undone"));
		if (record.went) requestOpenWorkspace(record.fromSessionId, record.peerId, record.blockId);
		for (const listener of movedListeners) {
			listener(sessionKeyOf({ id: record.fromSessionId, peerId: record.peerId }));
		}
	} catch (err) {
		const code = err instanceof Error ? err.message : "";
		if (code === "expired" || code === "superseded" || code === "block_gone") {
			set({ records: state.records.filter((r) => r !== record) });
		}
		showMoveNotice(errorText(err, "undoFailed", t), true);
	} finally {
		busy = false;
	}
}

/** Show the block where it went. */
export async function goToMoved(record: MoveRecord): Promise<void> {
	const { peerId, toSessionId, blockId } = record;
	record.went = record.went || toSessionId !== record.fromSessionId;
	const { toast } = state;
	if (toast?.record === record) set({ toast: { ...toast, elsewhere: false } });
	// The block may be in a window its session is not showing, and focusing it
	// is what brings that window up.
	await sessionFetch(
		{ peerId },
		env?.peers ?? [],
		`/api/sessions/${encodeURIComponent(toSessionId)}/blocks/${encodeURIComponent(blockId)}`,
		{
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ focused: true }),
		},
	).catch(() => null);
	requestOpenWorkspace(toSessionId, peerId, blockId);
}
