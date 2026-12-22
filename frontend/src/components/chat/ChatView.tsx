import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type {
	AgentSessionMissing,
	AgentProvider,
	ConversationMessage,
} from "../../../../shared/types";
import { useAgentConversation } from "../../hooks/useAgentConversation";
import { draftKey, getDraft, type SentPrompt, subscribeDrafts, updateDraft } from "../../services/chat-drafts";
import type { ConversationStatus } from "../../utils/conversation-status";
import { ConversationViewer, type PendingPrompt } from "../ConversationViewer";
import { ChatComposer } from "./ChatComposer";

interface ChatViewProps {
	sessionId: string;
	/** The pane's directory, where `@` on Hrdle's keyboard looks for files. */
	cwd?: string;
	title?: string;
	subtitle?: string;
	/** Provider for the active session. Codex sessions skip the WebSocket stream
	 *  (server-side rollout-tail isn't implemented) and poll the HTTP endpoint. */
	agent?: AgentProvider;
	/** Thread id for thread-based agents, used as the conversation key. */
	agentSessionId?: string | null;
	/** Why the pane has no session id, when the server knows. */
	agentSessionMissing?: AgentSessionMissing;
	/** The peer the session runs on, when it is not this machine. */
	peerId?: string;
	/** The pane the conversation belongs to; the composer writes to its agent. */
	blockId?: string;
	/** False while another pane beside this one is the one in use. */
	active?: boolean;
	/** The pane's agent is mid-turn: the composer offers to stop it. */
	working?: boolean;
	/** The pane's agent is waiting on the person: a question may be up. */
	waiting?: boolean;
	/** When the pane entered the state it is in (`statusSince`). */
	statusSince?: string;
	/** The agent may be asking something its status does not report as
	 *  `waiting_input` (Hermes keeps the turn open while its clarify waits). */
	mayAsk?: boolean;
	/** Background work Claude Code counts for the pane (`"2 shells"`). */
	background?: string[];
	/** Text to add to the composer, from the file viewer. */
	insert?: { text: string; id: number } | null;
	onInsertApplied?: (id: number) => void;
}

/**
 * A prompt still missing from a transcript read this long after it was sent,
 * with the agent at rest and nothing else written either, was a command of the
 * agent's own (Codex's `/model`), which it answers on its screen and never
 * records.
 */
const UNRECORDED_MS = 10_000;

/**
 * Whether the transcript has caught up with a prompt sent from here: a turn of
 * the person's own after the message that was last when it went. Not matched by
 * text, since a slash command comes back reworded and images come back as
 * references.
 */
function hasArrived(sent: SentPrompt, messages: ConversationMessage[]): boolean {
	const from = sent.afterId
		? messages.findIndex((m) => m.id === sent.afterId)
		: -1;
	if (sent.afterId && from < 0) return true;
	return messages
		.slice(from + 1)
		.some(
			(m) =>
				m.role === "user" &&
				!m.system &&
				(!!m.content || !!m.images?.length) &&
				!m.toolResult?.length,
		);
}

/** Statuses that are a reason rather than a conversation. */
/** A more specific explanation for `no-session-id`, when the server has one. */
const MISSING_BODY_KEYS: Record<AgentSessionMissing, string> = {
	"hermes-not-configured": "conversation.reasonHermesNotConfiguredBody",
	"hermes-predates-setup": "conversation.reasonHermesPredatesSetupBody",
	"hermes-unsupported": "conversation.reasonHermesUnsupportedBody",
};

const REASON_KEYS: Partial<
	Record<ConversationStatus, { title: string; body: string }>
> = {
	"missing-agent": {
		title: "conversation.reasonMissingAgentTitle",
		body: "conversation.reasonMissingAgentBody",
	},
	"unsupported-agent": {
		title: "conversation.errorTitle",
		body: "conversation.errorUnsupportedAgent",
	},
	"no-session-id": {
		title: "conversation.reasonNoSessionIdTitle",
		body: "conversation.reasonNoSessionIdBody",
	},
	"not-found": {
		title: "conversation.reasonNotFoundTitle",
		body: "conversation.reasonNotFoundBody",
	},
	unreachable: {
		title: "conversation.reasonUnreachableTitle",
		body: "conversation.reasonUnreachableBody",
	},
	empty: {
		title: "conversation.reasonEmptyTitle",
		body: "conversation.reasonEmptyBody",
	},
};

/**
 * `no-session-id` while the agent waits on the person. An agent stopped on a
 * question it asks before starting (Claude's folder trust prompt) has not begun
 * the session it would report, so sending the person to install herdr's
 * integration points at the wrong thing.
 */
const WAITING_TO_START = {
	title: "conversation.reasonWaitingToStartTitle",
	body: "conversation.reasonWaitingToStartBody",
};

/**
 * `no-session-id` on a Codex pane. Codex makes its thread when the first prompt
 * is submitted, and only then reports it, so a pane nobody has written to yet
 * is not missing an integration. From 0.176 Codex reports the thread itself and
 * keeps the token from its hooks, and it withholds the report for a launch
 * `codex resume` could not reproduce, which no integration can work around.
 */
const CODEX_BEFORE_FIRST_PROMPT = {
	title: "conversation.reasonEmptyTitle",
	body: "conversation.reasonCodexBeforeFirstPromptBody",
};

/** `no-session-id` on a Sakana Code pane, which also reports its conversation from the first prompt on. */
const SAKANA_BEFORE_FIRST_PROMPT = {
	title: "conversation.reasonEmptyTitle",
	body: "conversation.reasonSakanaBeforeFirstPromptBody",
};

/** The same on an Antigravity CLI pane, whose report comes from a hook hrdle installs. */
const ANTIGRAVITY_BEFORE_FIRST_PROMPT = {
	title: "conversation.reasonEmptyTitle",
	body: "conversation.reasonAntigravityBeforeFirstPromptBody",
};

/**
 * A pane's conversation, read from the agent's own transcript, with a
 * composer under it.
 *
 * The chat view replaces the terminal rather than sitting beside it, so the
 * composer is the one place on screen to type into that pane. It submits with
 * herdr's `agent.prompt`, which takes no pane control stream: the same pane
 * open in herdr's TUI or another Hrdle keeps rendering while this writes to it.
 */
export function ChatView({
	sessionId,
	cwd,
	title,
	subtitle,
	agent,
	agentSessionId,
	agentSessionMissing,
	peerId,
	blockId,
	active,
	working = false,
	waiting = false,
	statusSince,
	mayAsk = false,
	background,
	insert,
	onInsertApplied,
}: ChatViewProps) {
	const { t } = useTranslation();
	const [followSignal, setFollowSignal] = useState(0);
	const draftOf = blockId ? draftKey(blockId, peerId) : "";
	const sent = useSyncExternalStore(subscribeDrafts, () => getDraft(draftOf).sent ?? null);
	const { messages, live, conversationId, status, workingDir, hasOlder, loadingOlder, loadOlder, lastReadAt } = useAgentConversation({
		agent,
		sessionId,
		agentSessionId,
		peerId,
	});
	const pendingPrompt = useMemo<PendingPrompt | null>(
		() =>
			sent &&
			// None before the agent's first prompt, which is what begins one.
			(sent.conversationId === null || sent.conversationId === conversationId) &&
			!hasArrived(sent, messages)
				? { text: sent.text, images: sent.images, sendingSince: sent.sending ? sent.at : undefined }
				: null,
		[sent, conversationId, messages],
	);
	const mayBeUnrecorded = !!pendingPrompt && !sent?.sending && !working && !waiting;
	// With no conversation there is nothing to read; the time alone decides.
	const readAt = conversationId ? lastReadAt : Date.now;
	// biome-ignore lint/correctness/useExhaustiveDependencies: another prompt, or anything written, starts the time again
	useEffect(() => {
		if (!mayBeUnrecorded || !readAt) return;
		const since = Date.now();
		const timer = setInterval(() => {
			if (readAt() - since >= UNRECORDED_MS) updateDraft(draftOf, (d) => (d.sent === sent ? { sent: null } : {}));
		}, 1000);
		return () => clearInterval(timer);
	}, [mayBeUnrecorded, sent, messages, readAt]);

	const resolvedTitle = title ?? t("conversation.claude");
	const resolvedSubtitle =
		subtitle ??
		(conversationId
			? `${agent ?? "agent"}:${conversationId.slice(0, 8)}`
			: undefined);

	const reason =
		status === "no-session-id" && waiting && !agentSessionMissing
			? WAITING_TO_START
			: status === "no-session-id" && agent === "codex"
				? CODEX_BEFORE_FIRST_PROMPT
				: status === "no-session-id" && agent === "sakana"
					? SAKANA_BEFORE_FIRST_PROMPT
					: status === "no-session-id" && agent === "antigravity"
						? ANTIGRAVITY_BEFORE_FIRST_PROMPT
						: REASON_KEYS[status];
	// A prompt is to be seen from the moment it leaves the box, whatever there is
	// to read; once the server has it, what explains an unreadable pane is back.
	const showPending =
		!!pendingPrompt &&
		(!!sent?.sending ||
			status === "empty" ||
			status === "loading" ||
			(status === "no-session-id" && !agentSessionMissing));
	let content: React.ReactNode;
	if (reason && !showPending) {
		content = (
			<div
				className="flex h-full flex-col items-center justify-center px-6 text-center"
				data-conversation-status={status}
			>
				<div className="mb-2 text-sm font-medium text-cv-text">
					{t(reason.title, { agent: agent ?? "" })}
				</div>
				<div className="max-w-sm whitespace-pre-line text-xs leading-relaxed text-cv-text-muted">
					{t(
						status === "no-session-id" && agentSessionMissing
							? MISSING_BODY_KEYS[agentSessionMissing]
							: reason.body,
						{ agent: agent ?? "" },
					)}
				</div>
			</div>
		);
	} else if (status === "loading" && !showPending) {
		// Avoid showing a "Loading..." flash every time the view opens. Until the
		// initial conversation arrives, render an empty container.
		content = <div className="h-full" data-conversation-status={status} />;
	} else {
		content = (
			<ConversationViewer
				title={resolvedTitle}
				subtitle={resolvedSubtitle}
				messages={messages}
				isLoading={false}
				onClose={() => {
					/* close handled by parent */
				}}
				scrollToBottom
				live={live}
				followSignal={followSignal}
				pendingPrompt={pendingPrompt}
				inline
				agent={agent}
				peerId={peerId}
				workingDir={workingDir}
				hasOlder={hasOlder}
				loadingOlder={loadingOlder}
				onLoadOlder={loadOlder}
			/>
		);
	}

	// A pane with an agent in it can be written to whatever there is to read:
	// a prompt is how a conversation with nothing in it yet gets its first turn.
	const canPrompt =
		!!blockId && status !== "missing-agent" && status !== "unsupported-agent";

	return (
		<div className="relative flex h-full min-h-0 flex-col bg-cv-bg">
			<div className="min-h-0 flex-1">{content}</div>
			{canPrompt && blockId && (
				<ChatComposer
					sessionId={sessionId}
					cwd={cwd ?? workingDir}
					active={active}
					blockId={blockId}
					peerId={peerId}
					working={working}
					waiting={waiting}
					statusSince={statusSince}
					mayAsk={mayAsk}
					background={agent === "claude" ? background : undefined}
					modeAgent={agent === "claude" || agent === "sakana" || agent === "antigravity" ? agent : undefined}
					panelAgent={agent === "claude" || agent === "codex" || agent === "sakana" || agent === "antigravity" ? agent : undefined}
					showProgress={agent === "claude" || agent === "codex" || agent === "sakana" || agent === "antigravity"}
					stopCommand={agent === "hermes" ? "/stop" : undefined}
					insert={insert}
					onInsertApplied={onInsertApplied}
					conversation={{ afterId: messages[messages.length - 1]?.id, conversationId }}
					onSend={() => setFollowSignal((n) => n + 1)}
				/>
			)}
		</div>
	);
}
