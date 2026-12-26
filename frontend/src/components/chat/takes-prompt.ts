import type { AgentProvider } from "../../../../shared/types";
import { authFetch } from "../../services/api";
import { paneUrl } from "./pane-url";

/** Whether the agent draws panels and pickers the server can read. */
export function hasPanels(agent: AgentProvider | undefined): agent is "claude" | "codex" | "sakana" | "antigravity" {
	return agent === "claude" || agent === "codex" || agent === "sakana" || agent === "antigravity";
}

/**
 * Whether words sent to the pane now would be read as a prompt. Asked of the
 * pane's screen at the last moment, because what this page knows is seconds
 * old: an approval may have come up since, and an Enter there approves it.
 * Anything unclear is a no.
 */
export async function takesPrompt(
	sessionId: string,
	blockId: string,
	peerId: string | undefined,
	/** The agent draws panels and pickers the server can read. */
	drawsPanels: boolean,
	get: (url: string) => Promise<Response> = authFetch,
): Promise<boolean> {
	const read = async (what: "question" | "panel") => {
		const res = await get(paneUrl(sessionId, blockId, peerId, what));
		return res.ok ? await res.json() : null;
	};
	try {
		const [question, panel] = await Promise.all([
			read("question"),
			drawsPanels ? read("panel") : { panel: null },
		]);
		// `none` and `ambiguous` are an agent that waits on something unreadable.
		// `unsupported` is one whose screen nobody reads here; the server refuses
		// the prompt itself while such an agent reports it is waiting.
		const asks = question?.status !== "not-blocked" && question?.status !== "unsupported";
		return !asks && panel?.panel === null;
	} catch {
		return false;
	}
}
