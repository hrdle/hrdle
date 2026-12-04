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

/**
 * The spaces a reply links to, in order, each once. Read from the Markdown
 * rather than the rendered links, so a reply is scanned once and not per render.
 */
export function spaceLinksIn(markdown: string, origin: string): string[] {
	const names: string[] = [];
	for (const match of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
		const name = spaceNameFromUrl(match[1], origin);
		if (name && !names.includes(name)) names.push(name);
	}
	return names;
}

/** Its picture, keyed by when it was saved so a new one is a new URL. */
export function spaceScreenshotPath(name: string, savedAt: string): string {
	return `/api/main/spaces/${encodeURIComponent(name)}/screenshot?v=${encodeURIComponent(savedAt)}`;
}
