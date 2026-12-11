/**
 * The backend's whole name for a pane, the one to hand an agent or a command.
 * A tmux-style `%6` carries only the pane's part, so the workspace goes back in
 * front of it; any other id is already whole.
 */
export function fullPaneId(workspaceId: string, blockId: string): string {
	return blockId.startsWith("%") ? `${workspaceId}:p${blockId.slice(1)}` : blockId;
}
