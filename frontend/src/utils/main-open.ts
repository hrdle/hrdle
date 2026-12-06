import { storageKey } from "./app-storage";

/**
 * When the main opens by itself: on a device's first load after it was
 * switched on, and on the device that switched it on, right away. Every other
 * load comes back to whatever was open last, as it did before.
 */
const OPENED_KEY = storageKey("main-opened-at");

export const OPEN_MAIN_EVENT = storageKey("open-main");

export interface OpenMainDetail {
	workspaceId: string;
	/** The peer the main runs on; unset is this server. */
	peerId?: string;
}

export function mainOpenPending(enabledAt: string | undefined): boolean {
	if (!enabledAt) return false;
	try {
		return localStorage.getItem(OPENED_KEY) !== enabledAt;
	} catch {
		return false;
	}
}

export function markMainOpened(enabledAt: string | undefined): void {
	if (!enabledAt) return;
	try {
		localStorage.setItem(OPENED_KEY, enabledAt);
	} catch {
		/* ignore */
	}
}

export function requestOpenMain(workspaceId: string, peerId?: string): void {
	window.dispatchEvent(
		new CustomEvent<OpenMainDetail>(OPEN_MAIN_EVENT, { detail: { workspaceId, peerId } }),
	);
}

/** Asks the layout to put `text` in the main's chat composer once it is in front. */
export const MAIN_CHAT_INSERT_EVENT = storageKey("main-chat-insert");

export interface MainChatInsertDetail {
	workspaceId: string;
	text: string;
	peerId?: string;
}

export function requestMainChatInsert(workspaceId: string, text: string, peerId?: string): void {
	window.dispatchEvent(
		new CustomEvent<MainChatInsertDetail>(MAIN_CHAT_INSERT_EVENT, { detail: { workspaceId, text, peerId } }),
	);
}
