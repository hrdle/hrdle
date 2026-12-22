import { useCallback, useEffect, useRef, useState } from "react";
import type { ConversationMessage } from "../../../shared/types";
import {
	loadOlderConversation,
	subscribeConversation,
	unsubscribeConversation,
} from "../services/mux-connection";
import {
	NO_PAGES,
	receiveInitial,
	receiveOlder,
	receiveUpdate,
} from "../utils/conversation-pages";

interface ConversationEventDetail {
	type:
		| "conversation-subscribed"
		| "conversation-unsubscribed"
		| "initial-conversation"
		| "older-conversation"
		| "conversation-update";
	sessionId: string;
	agentSessionId?: string;
	ccSessionId?: string | null;
	messages?: ConversationMessage[];
	cursor?: number;
	olderCursor?: number;
}

interface UseConversationStreamOptions {
	sessionId: string;
	/** The pane's own agent session. Names which conversation of a workspace
	 *  this is — a workspace with two agent panes has two. */
	agentSessionId?: string | null;
	enabled?: boolean;
	token?: string | null;
}

interface UseConversationStreamResult {
	messages: ConversationMessage[];
	/** Which reading of it `messages` are, absent before the first, and how many were put above that. */
	window?: object;
	above: number;
	/** The latest messages were said while this was open, not read on opening or reconnecting. */
	live: boolean;
	isReady: boolean;
	ccSessionId: string | null;
	/** Whether messages precede the first one held. */
	hasOlder: boolean;
	loadingOlder: boolean;
	/** Reads in the page above the first message held. */
	loadOlder: () => void;
}

export function useConversationStream({
	sessionId,
	agentSessionId,
	enabled = true,
	token,
}: UseConversationStreamOptions): UseConversationStreamResult {
	const [pages, setPages] = useState(NO_PAGES);
	const pagesRef = useRef(pages);
	pagesRef.current = pages;
	const [live, setLive] = useState(false);
	const [isReady, setIsReady] = useState(false);
	const [ccSessionId, setCcSessionId] = useState<string | null>(null);

	useEffect(() => {
		if (!enabled || !sessionId) {
			return;
		}

		setPages(NO_PAGES);
		setIsReady(false);
		setCcSessionId(null);

		const handler = (ev: Event) => {
			const detail = (ev as CustomEvent<ConversationEventDetail>).detail;
			if (!detail || detail.sessionId !== sessionId) return;
			// Two panes of one workspace share a sessionId, so the pane's agent
			// session is what tells their messages apart. An older server echoes
			// nothing back; then the sessionId is all there is to go on.
			if (
				agentSessionId &&
				detail.agentSessionId &&
				detail.agentSessionId !== agentSessionId
			)
				return;

			switch (detail.type) {
				case "conversation-subscribed":
					setCcSessionId(detail.ccSessionId ?? null);
					break;
				case "conversation-unsubscribed":
					break;
				case "initial-conversation":
					setPages((held) =>
						receiveInitial(held, detail.messages ?? [], detail.olderCursor),
					);
					setLive(false);
					setIsReady(true);
					break;
				case "older-conversation":
					if (detail.cursor === undefined) break;
					setPages((held) =>
						receiveOlder(
							held,
							detail.cursor as number,
							detail.messages ?? [],
							detail.olderCursor,
						),
					);
					break;
				case "conversation-update":
					setPages((held) => receiveUpdate(held, detail.messages ?? []));
					setLive(true);
					break;
			}
		};

		window.addEventListener("hrdle-conversation", handler);
		subscribeConversation(sessionId, agentSessionId, token);

		return () => {
			window.removeEventListener("hrdle-conversation", handler);
			unsubscribeConversation(sessionId, agentSessionId);
		};
	}, [sessionId, agentSessionId, enabled, token]);

	const loadOlder = useCallback(() => {
		const { olderCursor, loadingOlder } = pagesRef.current;
		if (olderCursor === null || loadingOlder || !enabled) return;
		if (loadOlderConversation(sessionId, agentSessionId, olderCursor)) {
			setPages((held) =>
				held.olderCursor === olderCursor ? { ...held, loadingOlder: true } : held,
			);
		}
	}, [sessionId, agentSessionId, enabled]);

	return {
		messages: pages.messages,
		window: pages.window,
		above: pages.above,
		live,
		isReady,
		ccSessionId,
		hasOlder: pages.olderCursor !== null,
		loadingOlder: pages.loadingOlder,
		loadOlder,
	};
}
