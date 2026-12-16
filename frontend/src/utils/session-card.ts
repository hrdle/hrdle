import {
	BOARD_RANK,
	boardGroupOfPane,
	reportingPanes,
} from "../../../shared/board-groups";
import { markdownPreview } from "../../../shared/markdown-text";
import type {
	BlockInfo,
	ExtendedSessionResponse,
	WindowInfo,
} from "../../../shared/types";

/**
 * The session's panes, each with everything the server knows about it.
 *
 * A session with one pane has its recap and metrics on the session, where one
 * summary is unambiguous; a card reads every pane the same way, so they are put
 * on the pane here. A session listed without panes (an older peer) is read as
 * one pane with no id.
 */
export function cardPanes(session: ExtendedSessionResponse): BlockInfo[] {
	const blocks = session.blocks ?? [];
	if (blocks.length > 1) return blocks;
	const only: BlockInfo = blocks[0] ?? {
		blockId: "",
		agent: session.agent,
		currentCommand: session.currentCommand,
		indicatorState: session.indicatorState,
		unseen: session.unseen,
		isActive: true,
	};
	return [
		{
			...only,
			agentSessionId:
				only.agentSessionId ?? session.ccSessionId ?? session.agentSessionId,
			metrics: only.metrics ?? session.metrics,
			recap: only.recap ?? session.ccRecap,
			recapAt: only.recapAt ?? session.ccRecapAt,
			bridgeSessionId: only.bridgeSessionId ?? session.bridgeSessionId,
		},
	];
}

/** Whether the session's own fields (its prompt, its waiting tool) are this pane's. */
export function isPrimaryPane(
	session: ExtendedSessionResponse,
	pane: BlockInfo,
	panes: BlockInfo[],
): boolean {
	if (panes.length === 1) return true;
	const id = session.ccSessionId ?? session.agentSessionId;
	return !!id && pane.agentSessionId === id;
}

/** What a waiting pane asks. It outranks whatever the pane said before. */
function question(pane: BlockInfo): { text: string; at?: string } | undefined {
	if (pane.indicatorState !== "waiting_input" || !pane.asking) return undefined;
	return { text: pane.asking, at: pane.statusSince };
}

function newestStatement(pane: BlockInfo): { text: string; at?: string } | undefined {
	const recap = pane.recap ? { text: pane.recap, at: pane.recapAt } : undefined;
	const { reply } = pane;
	if (!recap || !reply) return recap ?? reply;
	return timeOf(reply.at) > timeOf(recap.at) ? reply : recap;
}

function timeOf(at: string | undefined): number {
	return at ? Date.parse(at) || 0 : 0;
}

/**
 * The pane a card speaks for: the one that most needs a person, then whichever
 * spoke most recently. A shell never speaks for a session with an agent in it.
 */
export function pickLeadPane(panes: BlockInfo[]): BlockInfo | undefined {
	const reporting = reportingPanes({ blocks: panes });
	const rank = (p: BlockInfo) => BOARD_RANK[boardGroupOfPane(p)];
	const spokeAt = (p: BlockInfo) => timeOf((question(p) ?? newestStatement(p))?.at);
	// sort() is stable, so panes that tie on every key keep Rex's order.
	return [...(reporting.length > 0 ? reporting : panes)].sort(
		(a, b) =>
			rank(a) - rank(b) ||
			spokeAt(b) - spokeAt(a) ||
			Number(b.isActive) - Number(a.isActive),
	)[0];
}

export interface PaneStatement {
	text: string;
	at?: string;
	/** The person's own prompt, standing in for an agent that has said nothing. */
	fromPrompt?: boolean;
}

/** What a pane has to say, as words: its question, else its latest message. */
export function paneStatement(
	session: ExtendedSessionResponse,
	pane: BlockInfo,
	panes: BlockInfo[],
): PaneStatement | undefined {
	const asked = question(pane);
	if (asked) return asked;
	const said = newestStatement(pane);
	// The server has already made a reply plain; a second pass would take what
	// is left for markup (`__init__` would come out as `init`).
	const text = said === pane.reply ? said?.text : said && markdownPreview(said.text);
	if (text) return { text, at: said?.at };
	if (!isPrimaryPane(session, pane, panes)) return undefined;
	const prompt = markdownPreview(session.ccSummary || session.ccFirstPrompt || "");
	return prompt ? { text: prompt, fromPrompt: true } : undefined;
}

/**
 * The label a person gave a window. One nobody named carries its number, which
 * says nothing a reader can use.
 */
export function windowName(
	windows: WindowInfo[] | undefined,
	windowId: string | undefined,
): string | undefined {
	const label = windows?.find((w) => w.id === windowId)?.label;
	return label && !/^\d+$/.test(label) ? label : undefined;
}

export interface PaneGroup {
	window?: WindowInfo;
	panes: BlockInfo[];
	/** Whether more than one of them has a place of its own on screen. */
	split: boolean;
}

/**
 * The panes by the window that shows them, in Rex's order. One whose window is
 * not listed comes last rather than going missing.
 */
export function paneGroups(
	session: Pick<ExtendedSessionResponse, "windows" | "activeWindowId">,
	panes: BlockInfo[],
): PaneGroup[] {
	const windows = session.windows ?? [];
	const isSplit = (own: BlockInfo[]) => own.filter((p) => p.area).length > 1;
	if (windows.length === 0) {
		return panes.length > 0 ? [{ panes, split: isSplit(panes) }] : [];
	}
	const active = session.activeWindowId ?? windows.find((w) => w.active)?.id;
	const groups: PaneGroup[] = windows.map((window) => {
		const own = panes.filter((p) => (p.windowId ?? active) === window.id);
		return { window, panes: own, split: isSplit(own) };
	});
	const placed = new Set(groups.flatMap((g) => g.panes));
	const rest = panes.filter((p) => !placed.has(p));
	return [...groups, { panes: rest, split: false }].filter((g) => g.panes.length > 0);
}

/**
 * The panes a card has room to name, in their own order, and how many are left
 * out. Those left out are the ones that need a person least, shells first,
 * and never the one the card speaks for.
 */
export function namedPanes(
	panes: BlockInfo[],
	limit: number,
	lead?: BlockInfo,
): { shown: BlockInfo[]; hidden: number } {
	if (panes.length <= limit) return { shown: panes, hidden: 0 };
	const rank = (p: BlockInfo) =>
		p === lead ? -1 : p.agent || p.program ? BOARD_RANK[boardGroupOfPane(p)] : Number.POSITIVE_INFINITY;
	const kept = new Set(
		[...panes]
			.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)))
			.slice(0, limit),
	);
	return { shown: panes.filter((p) => kept.has(p)), hidden: panes.length - limit };
}

/** A session's fullest context when it is nearly out of room, else nothing. */
export function nearlyFullContext(panes: BlockInfo[]): number | undefined {
	const fullest = Math.max(0, ...panes.map((p) => p.metrics?.contextPercent ?? 0));
	return isNearlyFull(fullest) ? fullest : undefined;
}

export function isNearlyFull(contextPercent: number): boolean {
	return contextPercent >= 80;
}

/** Whether a card's words hold a search, as written or as the card shows them. */
export function saysInCard(session: ExtendedSessionResponse, query: string): boolean {
	const q = query.toLowerCase();
	const said = [
		session.ccFirstPrompt,
		session.ccSummary,
		session.ccRecap,
		...(session.blocks ?? []).flatMap((p) => [p.recap, p.reply?.text, p.asking]),
	];
	return said.some(
		(text) =>
			!!text &&
			(text.toLowerCase().includes(q) || markdownPreview(text).toLowerCase().includes(q)),
	);
}

/** The i18n key for a pane's state; what it waits for, where that is known. */
export function paneStateKey(
	session: Pick<ExtendedSessionResponse, "waitingToolName">,
	pane: BlockInfo,
	primary: boolean,
): string {
	const group = boardGroupOfPane(pane);
	if (group !== "needsYou") return `session.state.${group}`;
	// The tool is read from the conversation of the session's own agent, so
	// another pane's wait is only known to be one.
	switch (primary ? session.waitingToolName : undefined) {
		case undefined:
		case "UserInput":
			return "session.waitingInput";
		case "AskUserQuestion":
			return "session.waitingQuestion";
		case "EnterPlanMode":
		case "ExitPlanMode":
			return "session.waitingPlan";
		default:
			return "session.waitingPermission";
	}
}
