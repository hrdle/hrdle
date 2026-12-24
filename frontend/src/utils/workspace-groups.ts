import { type BoardGroup, boardGroupOf } from "../../../shared/board-groups";
import { type ExtendedSessionResponse, LOCAL_PEER_ID } from "../../../shared/types";

/**
 * A workspace's key across servers. Ids are Rex's and unique on one server,
 * but two servers can each hold one, so the peer is part of the key.
 */
export function workspaceGroupKey(workspaceId: string, peerId?: string | null): string {
	return `${peerId || LOCAL_PEER_ID}\u0000${workspaceId}`;
}

/**
 * The group each listed workspace is in, as the board groups it. A closed
 * (`lost`) session is left out as the board leaves it out: its agent is not
 * idle, it is gone.
 */
export function workspaceGroups(
	sessions: readonly Pick<
		ExtendedSessionResponse,
		"id" | "peerId" | "state" | "blocks" | "indicatorState" | "unseen"
	>[],
): Map<string, BoardGroup> {
	const out = new Map<string, BoardGroup>();
	for (const s of sessions) {
		if (s.state !== "lost") out.set(workspaceGroupKey(s.id, s.peerId), boardGroupOf(s));
	}
	return out;
}
