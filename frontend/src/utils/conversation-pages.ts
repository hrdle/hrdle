import type { ConversationMessage } from "../../../shared/types";

/**
 * A streamed conversation as the page holds it: the end the server sent on
 * subscribe, the pages read in above it since, and the messages appended.
 */
export interface ConversationPages {
	messages: ConversationMessage[];
	/** Where the page above the first message is read from; null when there is none. */
	olderCursor: number | null;
	loadingOlder: boolean;
}

export const NO_PAGES: ConversationPages = {
	messages: [],
	olderCursor: null,
	loadingOlder: false,
};

/**
 * The end of the conversation, sent on subscribe and again on every
 * reconnect. When it overlaps what is held, the pages read in above it are
 * kept: dropping them would pull the rows out from under someone reading them.
 */
export function receiveInitial(
	held: ConversationPages,
	messages: ConversationMessage[],
	olderCursor: number | undefined,
): ConversationPages {
	const first = messages[0]?.id;
	const at = first ? held.messages.findIndex((m) => m.id === first) : -1;
	if (at > 0) {
		return {
			messages: [...held.messages.slice(0, at), ...messages],
			olderCursor: held.olderCursor,
			loadingOlder: false,
		};
	}
	return { messages, olderCursor: olderCursor ?? null, loadingOlder: false };
}

/** A page read in above the first message; one for a cursor no longer held is ignored. */
export function receiveOlder(
	held: ConversationPages,
	cursor: number,
	messages: ConversationMessage[],
	olderCursor: number | undefined,
): ConversationPages {
	if (cursor !== held.olderCursor) return held;
	return {
		messages: [...messages, ...held.messages],
		olderCursor: olderCursor ?? null,
		loadingOlder: false,
	};
}

export function receiveUpdate(
	held: ConversationPages,
	messages: ConversationMessage[],
): ConversationPages {
	if (messages.length === 0) return held;
	return { ...held, messages: [...held.messages, ...messages] };
}
