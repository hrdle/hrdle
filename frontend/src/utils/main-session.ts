import type { TFunction } from "i18next";
import { type ExtendedSessionResponse, type IndicatorState, LOCAL_PEER_ID } from "../../../shared/types";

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

type Indicated = Pick<ExtendedSessionResponse, "indicatorState" | "blocks">;

/**
 * Where a workspace stands, as its card shows it: a pane waiting on the person
 * outranks one working, and either outranks the workspace's own reading, which
 * comes from one pane only.
 */
export function workspaceIndicator(session: Indicated): IndicatorState | undefined {
	const panes = session.blocks ?? [];
	if (panes.some((p) => p.indicatorState === "waiting_input")) return "waiting_input";
	if (panes.some((p) => p.indicatorState === "processing")) return "processing";
	return session.indicatorState;
}

/**
 * How many of the other workspaces on this machine wait on the person, and
 * how many are working: what the main's card counts. A peer's workspaces are
 * not the main's to report.
 */
export function mainTally(
	sessions: ReadonlyArray<Indicated & Pick<ExtendedSessionResponse, "main" | "peerId">>,
): { waiting: number; working: number } {
	let waiting = 0;
	let working = 0;
	for (const s of sessions) {
		if (s.main || (s.peerId && s.peerId !== LOCAL_PEER_ID)) continue;
		const state = workspaceIndicator(s);
		if (state === "waiting_input") waiting++;
		else if (state === "processing") working++;
	}
	return { waiting, working };
}

/**
 * A peer's main. Each machine's main reports on that machine, so the list
 * shows this machine's only: a second "Main" from another server is one the
 * person did not open this page to talk to.
 */
export function isPeerMain(session: Pick<ExtendedSessionResponse, "main" | "peerId">): boolean {
	return !!session.main && !!session.peerId && session.peerId !== LOCAL_PEER_ID;
}
