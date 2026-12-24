import {
	type AgentProvider,
	type ConversationMessage,
	agentSupportsConversationMetadata,
	threadAgentOf,
} from "../../../shared/types";
import { conversationReadAt } from "../services/mux-connection";
import {
	type ConversationStatus,
	conversationStatus,
} from "../utils/conversation-status";
import { useConversationStream } from "./useConversationStream";
import { useThreadConversation } from "./useThreadConversation";

export interface UseAgentConversationOptions {
	/** Provider for the active session. Drives which underlying source is read. */
	agent: AgentProvider | undefined;
	/** Workspace id (used by the Claude WebSocket subscription). */
	sessionId: string;
	/**
	 * The pane's own agent session id: the thread for a thread agent, the
	 * Claude session for Claude. Both need it — a workspace can hold two agent
	 * panes, and then the workspace id alone names two conversations.
	 */
	agentSessionId: string | null | undefined;
	/** `beforeFirstPrompt` on the pane. */
	beforeFirstPrompt?: boolean;
	/** The peer the session runs on, when it is not this machine. */
	peerId?: string;
}

export interface UseAgentConversationResult {
	messages: ConversationMessage[];
	/** Which reading of it `messages` are, absent before the first, and how many were put above that. */
	window?: object;
	above?: number;
	/** The latest messages were said while the conversation was open. */
	live?: boolean;
	/**
	 * Identifier shown in the conversation header subtitle (e.g. last 8 chars).
	 * Claude → ccSessionId resolved over the WebSocket; Codex → the rollout
	 * thread id; null otherwise.
	 */
	conversationId: string | null;
	/** What the view can show; anything but loading/ready carries a reason. */
	status: ConversationStatus;
	/** The directory the conversation ran in, for an agent that links files relative to it. */
	workingDir?: string;
	/** Whether messages precede the first one held, for a source read in pages. */
	hasOlder?: boolean;
	loadingOlder?: boolean;
	loadOlder?: () => void;
	/** When the conversation was last read; for one that is streamed, now while connected. */
	lastReadAt?: () => number;
}

/**
 * Single entry point ChatView uses to read a session's conversation.
 *
 * Delivery is chosen from the shared registry: Claude-style agents
 * (`supportsConversationMetadata`) stream over the WebSocket; thread agents
 * (Codex, Grok, ...) poll their transcript over HTTP. Adding a provider to
 * `AGENT_PROVIDERS` wires it up here with no further edits.
 *
 * Neither reader is started without the pane's agent session id: the server
 * has nothing to name the conversation by, and the view says so instead.
 */
export function useAgentConversation({
	agent,
	sessionId,
	agentSessionId,
	beforeFirstPrompt,
	peerId,
}: UseAgentConversationOptions): UseAgentConversationResult {
	const isStream = agentSupportsConversationMetadata(agent);
	const threadAgent = threadAgentOf(agent);
	const hasId = !!agentSessionId;
	const claude = useConversationStream({
		sessionId,
		agentSessionId,
		enabled: isStream && hasId,
	});
	const thread = useThreadConversation({
		agent: threadAgent,
		threadId: agentSessionId,
		peerId,
		enabled: !!threadAgent && hasId,
	});

	if (isStream) {
		return {
			messages: claude.messages,
			window: claude.window,
			above: claude.above,
			live: claude.live,
			conversationId: claude.ccSessionId,
			status: conversationStatus({
				agent,
				agentSessionId,
				isReady: claude.isReady,
				messageCount: claude.messages.length,
				found: claude.isReady ? claude.ccSessionId !== null : undefined,
				beforeFirstPrompt,
			}),
			hasOlder: claude.hasOlder,
			loadingOlder: claude.loadingOlder,
			loadOlder: claude.loadOlder,
			lastReadAt: conversationReadAt,
		};
	}
	if (threadAgent) {
		return {
			messages: thread.messages,
			window: thread.window,
			above: thread.above,
			live: thread.live,
			conversationId: agentSessionId ?? null,
			workingDir: thread.cwd,
			status: conversationStatus({
				agent,
				agentSessionId,
				isReady: thread.isReady,
				messageCount: thread.messages.length,
				failed: thread.failed,
			}),
			hasOlder: thread.hasOlder,
			loadingOlder: thread.loadingOlder,
			loadOlder: thread.loadOlder,
			lastReadAt: thread.lastReadAt,
		};
	}
	return {
		messages: [],
		conversationId: null,
		status: conversationStatus({
			agent,
			agentSessionId,
			isReady: true,
			messageCount: 0,
		}),
	};
}
