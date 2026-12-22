import type { ConversationMessage, ConversationPart } from "../../../shared/types";

/**
 * A polled conversation as the page holds it: the pages read in from above,
 * and the end the server sent, which its changes are placed in by index.
 */
export interface ThreadParts {
	above: ConversationMessage[];
	end: ConversationMessage[];
	/** Names what `end` is to the server; absent when it answers only with the whole conversation. */
	cursor?: string;
	/** Where the page above the first message is read from. */
	older?: number;
}

export const NO_PARTS: ThreadParts = { above: [], end: [] };

/** An answer to a poll. One without a cursor is an older server's: the whole conversation. */
export function receivePart(
	held: ThreadParts,
	part: ConversationPart | { messages?: ConversationMessage[] },
): ThreadParts {
	if (!("cursor" in part)) return { above: [], end: part.messages ?? [] };
	if ("from" in part) {
		return { ...held, end: [...held.end.slice(0, part.from), ...part.messages], cursor: part.cursor };
	}
	if ("reset" in part) return { above: [], end: part.messages, cursor: part.cursor, older: part.older };
	return held;
}

/** The page above what is held, asked for at `before`. */
export function receiveAbove(held: ThreadParts, before: number, part: ConversationPart): ThreadParts {
	if (held.older !== before || !("messages" in part)) return held;
	return {
		...held,
		above: [...part.messages, ...held.above],
		older: "older" in part ? part.older : undefined,
	};
}
