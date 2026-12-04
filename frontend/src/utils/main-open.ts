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

export function requestOpenMain(workspaceId: string): void {
	window.dispatchEvent(
		new CustomEvent<OpenMainDetail>(OPEN_MAIN_EVENT, { detail: { workspaceId } }),
	);
}
