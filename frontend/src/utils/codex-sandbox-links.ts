import { defaultUrlTransform } from "react-markdown";
import { storageKey } from "./app-storage";

/**
 * Codex links a file on this machine the way ChatGPT's sandbox does:
 * `[image](sandbox:/tmp/brush/01-post.png)`. The scheme means nothing here,
 * and the rest is an absolute path. react-markdown's default transform drops
 * a scheme it does not know, which left the link with an empty href.
 *
 * Only Codex's turns are read this way (the caller branches on the agent): a
 * root-relative link from another agent is an app link (`/spaces/x/`), not a
 * path, and stays one.
 */
const SANDBOX_URL = /^sandbox:(\/(?!\/).*)$/i;

/** The absolute path a `sandbox:` link names, or null for any other URL. */
export function sandboxPath(url: string | undefined | null): string | null {
	const m = url ? SANDBOX_URL.exec(url.trim()) : null;
	if (!m) return null;
	let path = m[1];
	try {
		path = decodeURI(path);
	} catch {
		// A lone `%` is a literal character in a file name, not an escape.
	}
	return path;
}

/** react-markdown's transform, letting `sandbox:` through for the link and image renderers to read. */
export function codexUrlTransform(url: string): string {
	return sandboxPath(url) ? url : defaultUrlTransform(url);
}

/** The bytes of a file, through the files API of the server the conversation is on. */
export function rawFileUrl(path: string, peerId?: string): string {
	const base =
		peerId && peerId !== "local"
			? `/api/peers/${encodeURIComponent(peerId)}/files`
			: "/api/files";
	return `${base}/raw?path=${encodeURIComponent(path)}`;
}

export const OPEN_FILE_EVENT = storageKey("open-file");

export interface OpenFileDetail {
	path: string;
	/** The peer the conversation is on; unset is this server. */
	peerId?: string;
}

/** Ask the layout to show a file in the file viewer. */
export function requestOpenFile(path: string, peerId?: string): void {
	window.dispatchEvent(
		new CustomEvent<OpenFileDetail>(OPEN_FILE_EVENT, { detail: { path, peerId } }),
	);
}

/** The directory holding `path`, `/` for a file at the root. */
export function parentDir(path: string): string {
	const trimmed = path.replace(/\/+$/, "");
	const i = trimmed.lastIndexOf("/");
	return i <= 0 ? "/" : trimmed.slice(0, i);
}
