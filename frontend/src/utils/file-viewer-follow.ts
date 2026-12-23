import { LOCAL_PEER_ID } from "../../../shared/types";

/**
 * Which file viewer shows `dir` of a machine. The machine is part of it: two
 * of them often have the same directory, and a viewer taken for the other's
 * would save and delete there.
 */
export function fileViewerKey(dir: string, peerId?: string | null): string {
	return `${peerId ?? LOCAL_PEER_ID}:${dir}`;
}

/**
 * Whether an open file browser should rebind to a directory.
 *
 * Extracted from DesktopLayout so the rule can be unit-tested away from the
 * component: the panel keeps one mounted viewer per `fileViewerKey`, and the only
 * thing that decides which of them is on screen is `activeFileViewerDir`.
 */
export function shouldFollowSessionDir(
	/** Each of these is a `fileViewerKey`: the newly active session's, */
	dir: string | undefined,
	/** the one the panel is currently bound to, if any, */
	activeDir: string | null,
	/** and those open rather than dismissed. */
	openDirs: ReadonlySet<string>,
): boolean {
	if (!dir) return false;
	// Nothing on screen to follow. Switching sessions is not a reason to open
	// a file browser nobody asked for.
	if (!activeDir || !openDirs.has(activeDir)) return false;
	return dir !== activeDir;
}
