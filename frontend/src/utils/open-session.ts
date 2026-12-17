import type {
	AgentProvider,
	BlockInfo,
	ExtendedSessionResponse,
	IndicatorState,
	SessionState,
	SessionTheme,
	WindowInfo,
} from "../../../shared/types";

/** What the app keeps of a session it has open. */
export interface OpenSession {
	id: string;
	name: string;
	instanceId?: string;
	state: SessionState;
	currentPath?: string;
	ccSessionId?: string;
	/** Remote Control deep-link target (`session_…`). Present only while Remote
	 *  Control is active; drives the "Open in Claude app" button. */
	bridgeSessionId?: string;
	agent?: AgentProvider;
	agentSessionId?: string;
	currentCommand?: string;
	theme?: SessionTheme;
	blocks?: BlockInfo[];
	windows?: WindowInfo[];
	activeWindowId?: string;
	customTitle?: string;
	indicatorState?: IndicatorState;
	/** The tool call the agent is on, while it is on one. */
	activity?: { tool: string; target?: string };
	/** The peer this session lives on. Unset = local Hub. */
	peerId?: string;
	main?: boolean;
}

export function apiToOpenSession(s: ExtendedSessionResponse): OpenSession {
	return {
		id: s.id,
		name: s.name,
		instanceId: s.instanceId,
		state: s.state,
		currentPath: s.currentPath,
		ccSessionId: s.ccSessionId,
		bridgeSessionId: s.bridgeSessionId,
		agent: s.agent,
		agentSessionId: s.agentSessionId,
		currentCommand: s.currentCommand,
		theme: s.theme,
		blocks: s.blocks,
		windows: s.windows,
		activeWindowId: s.activeWindowId,
		customTitle: s.customTitle,
		indicatorState: s.indicatorState,
		activity: s.activity,
		peerId: s.peerId,
		main: s.main,
	};
}

/**
 * An open session brought up to date with the list. Everything comes from the
 * list, so a field cannot be left at what it was when the session was opened;
 * the two exceptions are ones the list can be without for a moment. Returns
 * the same object when nothing changed.
 */
export function refreshOpenSession(
	open: OpenSession,
	listed: ExtendedSessionResponse,
): OpenSession {
	const next: OpenSession = {
		...apiToOpenSession(listed),
		peerId: listed.peerId ?? open.peerId,
		currentPath: listed.currentPath || open.currentPath,
	};
	const keys = Object.keys(next) as (keyof OpenSession)[];
	return keys.every((k) => next[k] === open[k]) ? open : next;
}

/**
 * The directory to show a session's files from, or undefined when the server
 * could read none of its panes'.
 */
export function sessionDir(
	session: Pick<OpenSession, "currentPath" | "blocks"> | null | undefined,
): string | undefined {
	return (
		session?.currentPath ||
		session?.blocks?.find((b) => b.isActive && b.currentPath)?.currentPath ||
		session?.blocks?.find((b) => b.currentPath)?.currentPath ||
		undefined
	);
}
