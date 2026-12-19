import type { TFunction } from "i18next";
import { BOARD_RANK, type BoardGroup, boardGroupOf } from "../../../shared/board-groups";
import { type ExtendedSessionResponse, LOCAL_PEER_ID } from "../../../shared/types";

/**
 * The name a session is shown under. The main is always "Main": its workspace
 * label is ordinary herdr text, and an agent following a workspace naming
 * convention rewrites it with every task.
 */
export function sessionTitle(
	session: Pick<ExtendedSessionResponse, "name" | "main" | "customTitle">,
	t: TFunction,
): string {
	if (session.main) return t("main.name");
	return session.customTitle || session.name;
}

/**
 * The state of every other workspace on this machine, the soonest-needed
 * first: the main's card draws one lamp for each. A peer's workspaces are not
 * the main's to report, and a lost one has no agent to report on.
 */
export function mainTally(
	sessions: ReadonlyArray<
		Pick<ExtendedSessionResponse, "main" | "peerId" | "state" | "blocks" | "indicatorState" | "unseen">
	>,
): BoardGroup[] {
	return sessions
		.filter((s) => !s.main && !(s.peerId && s.peerId !== LOCAL_PEER_ID) && s.state !== "lost")
		.map((s) => boardGroupOf(s))
		.sort((a, b) => BOARD_RANK[a] - BOARD_RANK[b]);
}

/**
 * A peer's main. Each machine's main reports on that machine, so the list
 * shows this machine's only: a second "Main" from another server is one the
 * person did not open this page to talk to.
 */
export function isPeerMain(session: Pick<ExtendedSessionResponse, "main" | "peerId">): boolean {
	return !!session.main && !!session.peerId && session.peerId !== LOCAL_PEER_ID;
}
