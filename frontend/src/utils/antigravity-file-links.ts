import { defaultUrlTransform } from "react-markdown";
import { relativeFilePath } from "./codex-sandbox-links";

/**
 * Antigravity CLI has its model link every file it names by a `file:` URL, the
 * lines in question as a fragment: `[a.py](file:///w/a.py#L10-L20)`. A page may
 * not open one, and react-markdown drops the scheme, which left the link with
 * an empty href.
 */
const FILE_URL = /^file:\/\/(\/(?!\/).*)$/i;
/** Only this is taken off the end: an unescaped `#` can be part of a file's name. */
const LINES = /#L\d+(?:-L?\d+)?$/i;

function fileUrlPath(url: string | undefined | null): string | null {
	const m = url ? FILE_URL.exec(url.trim()) : null;
	if (!m) return null;
	const path = m[1].replace(LINES, "");
	try {
		return decodeURIComponent(path);
	} catch {
		// A lone `%` is a literal character in a file name, not an escape.
		return path;
	}
}

/** The local file a link in Antigravity CLI's answer names, or null for any other URL. */
export function antigravityFilePath(
	url: string | undefined | null,
	cwd: string | undefined | null,
): string | null {
	return fileUrlPath(url) ?? relativeFilePath(url, cwd);
}

/** react-markdown's transform, letting `file:` through for the link and image renderers to read. */
export function antigravityUrlTransform(url: string): string {
	return fileUrlPath(url) ? url : defaultUrlTransform(url);
}
