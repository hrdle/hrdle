import type { BoardGroup } from "../../../shared/board-groups";

/**
 * The colors a state is drawn in, on the board and on the cards. A card uses
 * color for nothing else but what the person chose (a session's, a server's),
 * so a color on it always means one of these.
 */
export const BOARD_TONE: Record<BoardGroup, { text: string; dot: string }> = {
	needsYou: {
		text: "text-red-400 light:text-red-700",
		dot: "bg-red-400 animate-pulse",
	},
	unseen: {
		text: "text-emerald-400 light:text-emerald-700",
		dot: "bg-emerald-400",
	},
	working: {
		text: "text-blue-400 light:text-blue-700",
		dot: "bg-blue-400",
	},
	idle: { text: "text-th-text-muted", dot: "bg-th-text-faint" },
};
