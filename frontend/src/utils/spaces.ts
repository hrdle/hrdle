import { storageKey } from "./app-storage";

/** Opens the spaces list, or one space when `name` is given. */
export const OPEN_SPACES_EVENT = storageKey("open-spaces");

export interface OpenSpacesDetail {
	name?: string;
}

export function requestOpenSpaces(name?: string): void {
	window.dispatchEvent(new CustomEvent<OpenSpacesDetail>(OPEN_SPACES_EVENT, { detail: { name } }));
}

export function spaceUrl(name: string): string {
	return `/spaces/${encodeURIComponent(name)}/`;
}

/** The space a link points at, when it is one of this server's. */
export function spaceNameFromUrl(url: string, origin: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url, origin);
	} catch {
		return null;
	}
	if (parsed.origin !== origin) return null;
	const match = /^\/spaces\/([a-z0-9][a-z0-9_-]{0,63})(?:\/|$)/.exec(parsed.pathname);
	return match ? match[1] : null;
}
