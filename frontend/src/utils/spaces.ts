import { LOCAL_PEER_ID } from "../../../shared/types";
import { storageKey } from "./app-storage";

/** Opens the spaces list, or one space when `name` is given. */
export const OPEN_SPACES_EVENT = storageKey("open-spaces");

export interface OpenSpacesDetail {
	name?: string;
	/** The peer whose main the spaces belong to; unset is this server. */
	peerId?: string;
}

/** A peer id that names another machine, or undefined for this one. */
export function remotePeerId(peerId: string | null | undefined): string | undefined {
	return peerId && peerId !== LOCAL_PEER_ID ? peerId : undefined;
}

export function requestOpenSpaces(name?: string, peerId?: string): void {
	window.dispatchEvent(
		new CustomEvent<OpenSpacesDetail>(OPEN_SPACES_EVENT, { detail: { name, peerId: remotePeerId(peerId) } }),
	);
}

/**
 * Where a main's spaces API is: this server's own, or a peer's through this
 * server, which holds the token for it.
 */
export function spacesApiPath(peerId?: string): string {
	const peer = remotePeerId(peerId);
	return peer ? `/api/peers/${encodeURIComponent(peer)}/main/spaces` : "/api/main/spaces";
}

/** The main settings of the server the spaces are on. */
export function mainApiPath(peerId?: string): string {
	const peer = remotePeerId(peerId);
	return peer ? `/api/peers/${encodeURIComponent(peer)}/main` : "/api/main";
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
export function spaceScreenshotPath(name: string, savedAt: string, peerId?: string): string {
	return `${spacesApiPath(peerId)}/${encodeURIComponent(name)}/screenshot?v=${encodeURIComponent(savedAt)}`;
}
