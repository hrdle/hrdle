import type {
	ExtendedSessionResponse,
	IndicatorState,
	BlockInfo,
} from "./types";

/**
 * The four questions a person has about a list of agents, in the order they
 * matter: which are waiting on me, which finished without my seeing it, which
 * are still going, and which have nothing to say.
 */
export const BOARD_GROUPS = ["needsYou", "unseen", "working", "idle"] as const;
export type BoardGroup = (typeof BOARD_GROUPS)[number];

function groupOf(
	state: IndicatorState | undefined,
	unseen: boolean | undefined,
): BoardGroup {
	if (state === "waiting_input") return "needsYou";
	if (state === "processing") return "working";
	return unseen ? "unseen" : "idle";
}

/** The group a pane of its own would put a workspace in. */
export function boardGroupOfPane(
	pane: Pick<BlockInfo, "indicatorState" | "unseen">,
): BoardGroup {
	return groupOf(pane.indicatorState, pane.unseen);
}

/** How soon each group needs a person, the soonest first. */
export const BOARD_RANK: Record<BoardGroup, number> = {
	needsYou: 0,
	working: 1,
	unseen: 2,
	idle: 3,
};

/** The panes with a state of their own: an agent's, or a program that reports one. */
export function reportingPanes(session: Pick<ExtendedSessionResponse, "blocks">): BlockInfo[] {
	return (session.blocks ?? []).filter((p) => p.agent || p.program);
}

/**
 * One workspace goes in one group, decided by the pane that most needs a
 * person. A workspace with one pane waiting and one finished is waiting; one
 * with a pane still working and another finished unseen is working, because
 * opening it now would interrupt nothing and settle nothing.
 *
 * Panes of every tab count. The card's own indicator reads the tab on screen,
 * but a board is for finding the pane that is not on screen.
 */
export function boardGroupOf(
	session: Pick<ExtendedSessionResponse, "blocks" | "indicatorState" | "unseen">,
): BoardGroup {
	const panes = reportingPanes(session);
	if (panes.length === 0) {
		return groupOf(session.indicatorState, session.unseen);
	}
	let best: BoardGroup = "idle";
	for (const p of panes) {
		const g = boardGroupOfPane(p);
		if (BOARD_RANK[g] < BOARD_RANK[best]) best = g;
	}
	return best;
}

/**
 * The pane a row opens: the one that put the workspace in its group. Opening
 * it focuses it, and focus is what herdr reads as "seen".
 */
export function boardPaneOf(
	session: ExtendedSessionResponse,
): BlockInfo | undefined {
	const panes = reportingPanes(session);
	const group = boardGroupOf(session);
	return (
		panes.find((p) => boardGroupOfPane(p) === group) ??
		panes[0] ??
		session.blocks?.[0]
	);
}

export type BoardSections = Record<BoardGroup, ExtendedSessionResponse[]>;

/** Sessions keep the order they arrived in within each group. */
export function groupSessionsForBoard(
	sessions: ExtendedSessionResponse[],
): BoardSections {
	const out: BoardSections = { needsYou: [], unseen: [], working: [], idle: [] };
	for (const s of sessions) out[boardGroupOf(s)].push(s);
	return out;
}
