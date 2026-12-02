/**
 * herdr's own name for a pane (`w2H:p6`), the one `herdr pane send-text` and
 * the other `herdr pane` commands take. The session list carries the
 * tmux-style `%6` the terminal protocol uses; the backend's `toTmuxPaneId`
 * only drops the workspace and the `p`, so this puts them back. A pane id the
 * backend could not shorten arrives as herdr's own already.
 */
export function herdrPaneId(workspaceId: string, paneId: string): string {
	return paneId.startsWith("%") ? `${workspaceId}:p${paneId.slice(1)}` : paneId;
}
