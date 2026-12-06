import { LOCAL_PEER_ID } from "../../../../shared/types";

const API_BASE = import.meta.env.VITE_API_URL || "";

/**
 * One block's endpoint. A peer's session is reached through the hub, which
 * forwards the request to the machine the pane is on.
 */
export function paneUrl(
	sessionId: string,
	blockId: string,
	peerId: string | undefined,
	action:
		| "prompt"
		| "keys"
		| "question"
		| "answer"
		| "mode"
		| "commands"
		| "suggestion"
		| "panel"
		| "progress",
): string {
	const target =
		peerId && peerId !== LOCAL_PEER_ID ? `peer:${peerId}:${sessionId}` : sessionId;
	return `${API_BASE}/api/sessions/${encodeURIComponent(target)}/blocks/${encodeURIComponent(blockId)}/${action}`;
}
