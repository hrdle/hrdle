/** Kept empty under a conversation's last message. The screen's edge is the composer's, or in the history the footer's. */
export const CHAT_BOTTOM_SPACE = 24;

/** What the composer leaves of the conversation: three lines to read, and the space under them. */
export const CONVERSATION_MIN_PX = 72 + CHAT_BOTTOM_SPACE;

/** How much of the visible height the text may take before it scrolls inside. */
const MAX_TEXT_SHARE = 0.4;

/** What is being written keeps this many lines, whatever is left of the conversation. */
const MIN_LINES = 2;

export interface ComposerRoom {
	/** The text laid out whole. */
	full: number;
	line: number;
	/** Above and below the lines, inside the field. */
	padding: number;
	/** The visible height of the screen. */
	view: number;
	/** The chat's height less all of the composer but the text. */
	room: number;
}

/** How tall the composer's text is drawn; past that it scrolls. */
export function composerTextHeight({ full, line, padding, view, room }: ComposerRoom): number {
	const least = Math.ceil(line * MIN_LINES + padding);
	const most = Math.floor(Math.min(view * MAX_TEXT_SHARE, room - CONVERSATION_MIN_PX));
	return Math.min(full, Math.max(least, most));
}
