/**
 * Shorten `/home/<user>` / `/Users/<user>` prefixes to `~`.
 * Handles both Linux and macOS layouts so peer sessions display consistently.
 */
export function toHomeShortPath(absPath: string | undefined): string {
	if (!absPath) return "";
	return absPath.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~");
}

/**
 * Strip the `/home/<user>/<project>/` (or macOS equivalent) prefix entirely,
 * leaving only the project-relative path.
 */
export function stripHomeProjectPrefix(absPath: string): string {
	return absPath.replace(/^\/(?:home|Users)\/[^/]+\/[^/]+\//, "");
}

/**
 * The folder a session works in, as short as still tells two sessions apart:
 * the last two levels under `~`. Empty when `title` already says it. A name
 * alone does not say which `repo` it is, so only a folder directly under home
 * counts as said.
 */
export function workFolder(absPath: string | undefined, title = ""): string {
	const path = toHomeShortPath(absPath).replace(/(?<=.)\/+$/, "");
	if (path === title || path === `~/${title}`) return "";
	const parts = path.split("/").filter(Boolean);
	return parts.length > 2 ? parts.slice(-2).join("/") : path;
}
