import { storageKey } from "./app-storage";

/** The pages of Settings, in the order they are listed. */
export const SETTINGS_PAGES = ["appearance", "voice", "main", "glasses", "machines", "maintenance"] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

export const OPEN_SETTINGS_EVENT = storageKey("open-settings");

export interface OpenSettingsDetail {
	/** The page to open on. Unset opens the list on a phone, Appearance on a tablet. */
	page?: SettingsPage;
}

/**
 * Open Settings over whatever is on screen. An event rather than a prop, so
 * the list's gear, the tablet header's menu and a pane's menu reach the one
 * Settings the app draws without each threading a callback down to it.
 */
export function requestOpenSettings(page?: SettingsPage): void {
	window.dispatchEvent(new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, { detail: { page } }));
}
