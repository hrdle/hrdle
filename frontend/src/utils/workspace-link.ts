import { storageKey } from "./app-storage";

/**
 * A link to one of this server's workspaces, as the main writes it in a
 * report: `/?workspace=<id>`. A plain URL, so it also opens the app at that
 * workspace when it is followed from outside it.
 */
export const OPEN_WORKSPACE_EVENT = storageKey("open-workspace");

export const WORKSPACE_PARAM = "workspace";

const WORKSPACE_ID = /^[A-Za-z0-9_:-]{1,64}$/;

export interface OpenWorkspaceDetail {
	workspaceId: string;
	/** The peer the link was written on; unset is this server. */
	peerId?: string;
	/** The block to bring to the front in it. */
	blockId?: string;
}

export function requestOpenWorkspace(workspaceId: string, peerId?: string, blockId?: string): void {
	window.dispatchEvent(
		new CustomEvent<OpenWorkspaceDetail>(OPEN_WORKSPACE_EVENT, { detail: { workspaceId, peerId, blockId } }),
	);
}

/** The workspace a link opens, when it is a link into this app. */
export function workspaceIdFromUrl(url: string, origin: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url, origin);
	} catch {
		return null;
	}
	if (parsed.origin !== origin || parsed.pathname !== "/") return null;
	const id = parsed.searchParams.get(WORKSPACE_PARAM);
	return id && WORKSPACE_ID.test(id) ? id : null;
}
