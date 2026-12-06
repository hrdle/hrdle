/**
 * The backend's whole name for a pane, the one to hand an agent or a command.
 * A tmux-style `%6` carries only the pane's part, so the workspace goes back in
 * front of it; any other id is already whole.
 */
export function fullPaneId(workspaceId: string, paneId: string): string {
	return paneId.startsWith("%") ? `${workspaceId}:p${paneId.slice(1)}` : paneId;
}
