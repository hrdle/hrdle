import { type ExtendedSessionResponse, LOCAL_PEER_ID } from "../../../shared/types";

type Counted = Pick<ExtendedSessionResponse, "peerId" | "state" | "blocks" | "windows">;

/**
 * The panes whose programs a Rex restart on this server ends: every window of
 * every live session here. A peer's run on its own Rex, and a lost session
 * has no program left to end.
 */
export function countLocalPanes(sessions: readonly Counted[]): number {
	let count = 0;
	for (const s of sessions) {
		if (s.peerId && s.peerId !== LOCAL_PEER_ID) continue;
		if (s.state === "lost") continue;
		count += s.windows?.length
			? s.windows.reduce((sum, w) => sum + w.blockCount, 0)
			: (s.blocks?.length ?? 0);
	}
	return count;
}
