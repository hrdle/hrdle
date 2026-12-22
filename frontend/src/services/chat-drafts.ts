import type { ToolResultImage } from "../../../shared/types";

/**
 * What is written in each block's composer and not sent yet, for as long as
 * the page lives, and the prompts sent from it until the transcript has them.
 * One record, so that a prompt is in the box or in the conversation at every
 * moment, and never in both.
 *
 * Keyed by the block and not by the session it is in: a draft belongs to the
 * conversation it was written for, which keeps its block when the block is
 * moved. Outside React because the composer is unmounted whenever the chat is
 * not on screen, and an upload that ends then still has to find its draft.
 */

/** An image picked for the next prompt: shown at once, sent once uploaded. */
export interface Attachment {
	key: string;
	previewUrl: string;
	mediaType: string;
	/** Where the upload landed, on the machine the pane is on. */
	path?: string;
	/** The upload's name under `/api/images` on that machine. */
	filename?: string;
	error?: string;
}

/**
 * Where a conversation ended at some moment, in every way that can be told
 * later: not all agents' records have ids, and some have no times either.
 * All absent for one not read yet, of which nothing can be said.
 */
export interface SentAfter {
	/** How many messages one reading of it held, without those put above since. */
	place?: { window: object; count: number };
	id?: string;
	/** The latest time in it, on the transcript's own clock. */
	time?: number;
	/** The agent had none to report, so the prompt is what begins it. */
	begins?: boolean;
}

export interface SentPrompt {
	key: number;
	text: string;
	images: ToolResultImage[];
	/** The server has not answered for it yet. */
	sending: boolean;
	/** It did not go, and goes back to the box once a conversion there ends. */
	returning?: boolean;
	/**
	 * The transcript has it, though the server has not answered yet: for certain,
	 * or as far as can be told.
	 */
	recorded?: "certain" | "likely";
	/** When send was pressed. */
	at: number;
	/** What it is looked for after. */
	after: SentAfter;
	conversationId: string | null;
}

export interface ChatDraft {
	text: string;
	attachments: Attachment[];
	/** In the order they went. */
	sent?: SentPrompt[];
}

const EMPTY: ChatDraft = { text: "", attachments: [] };
const drafts = new Map<string, ChatDraft>();
const listeners = new Set<() => void>();

export const draftKey = (blockId: string, peerId: string | undefined) => `${peerId ?? "local"} ${blockId}`;

export const getDraft = (key: string): ChatDraft => drafts.get(key) ?? EMPTY;

export function updateDraft(key: string, change: (draft: ChatDraft) => Partial<ChatDraft>): void {
	const was = getDraft(key);
	const next = { ...was, ...change(was) };
	if (next.text === was.text && next.attachments === was.attachments && next.sent === was.sent) return;
	if (next.text || next.attachments.length > 0 || next.sent?.length) drafts.set(key, next);
	else drafts.delete(key);
	for (const listener of listeners) listener();
}

export function subscribeDrafts(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
