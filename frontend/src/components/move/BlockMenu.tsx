import { BarChart3, ExternalLink, FolderOpen, MessageSquare, Move, RefreshCw, Settings, SquareTerminal, Undo2, X } from "lucide-react";
import { actionTestId } from "../../actions/sessionActions";
import { useTranslation } from "react-i18next";
import { useServerReachable } from "../../hooks/usePeers";
import { boardGroupOf, boardGroupOfPane } from "../../../../shared/board-groups";
import { lastMove, openMoveSheet, undoMove } from "../../services/block-moves";
import { blockNameIn, blockOf, type MoveSession } from "../../utils/block-move";
import { sessionTitle } from "../../utils/main-session";
import { toHomeShortPath } from "../../utils/path";
import { requestOpenSettings } from "../../utils/settings-open";
import { sessionKeyOf } from "../../utils/sessionKey";
import { Lamp } from "../Lamp";
import { MenuItem } from "../ui/MenuItem";
import { Sheet } from "../ui/Sheet";
import type { ExtendedSessionResponse } from "../../../../shared/types";

export interface BlockMenuActions {
	/** Whether the block shows its chat, and the way to change it; absent where it has none. */
	chat?: { open: boolean; onChange: (open: boolean) => void };
	/** Absent where the block cannot be moved: the main's. */
	movable?: boolean;
	onFiles?: () => void;
	onOpenClaudeApp?: () => void;
	onReload?: () => void;
	onDashboard?: () => void;
	/** Absent for a window's last block. */
	onCloseBlock?: () => void;
	/** Its size in cells, as `cols×rows`. */
	size?: string;
}

/**
 * What can be done with one block on a phone, opened by holding its tab or from
 * the header's menu. A session whose blocks are not known yet still gets the
 * rows that are not about a block: the menu is the phone's only way to files,
 * reload and the dashboard.
 */
export function BlockMenu({
	session,
	blockId,
	actions,
	onClose,
}: {
	session: MoveSession & Pick<ExtendedSessionResponse, "indicatorState" | "unseen">;
	blockId: string;
	actions: BlockMenuActions;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const still = useServerReachable() === false;
	const block = blockOf(session, blockId);
	const name = block ? blockNameIn(session, blockId, t) : sessionTitle(session, t);
	const state = block ? boardGroupOfPane(block) : boardGroupOf(session);
	const dir = block?.currentPath ? toHomeShortPath(block.currentPath) : undefined;
	const undoable = lastMove();
	const run = (action: () => void) => () => {
		onClose();
		action();
	};
	const { chat, movable, onFiles, onOpenClaudeApp, onReload, onDashboard, onCloseBlock, size } = actions;

	return (
		<Sheet label={name} phone onClose={onClose}>
			<div className="mb-2 flex items-center gap-2.5 px-1">
				<Lamp variant="single" still={still} state={state} />
				<div className="min-w-0 flex-1">
					<h2 className="truncate text-heading font-bold">{name}</h2>
					<p className="truncate text-caption text-th-text-muted">
						{/* The state in words: in Mono a lone lamp is told only by how bright it is. */}
						{[t(`board.${state}`), dir].filter(Boolean).join(" · ")}
						{size && <span className="instrument"> · {size}</span>}
					</p>
				</div>
			</div>
			<div className="flex flex-col">
				{!block ? null : chat ? (
					<MenuItem
						icon={chat.open ? <SquareTerminal /> : <MessageSquare />}
						onClick={run(() => chat.onChange(!chat.open))}
					>
						{t(chat.open ? "move.menu.terminal" : "move.menu.chat")}
					</MenuItem>
				) : (
					<MenuItem icon={<MessageSquare />} hint={t("conversation.reasonMissingAgentTitle")} disabled onClick={() => {}}>
						{t("move.menu.chat")}
					</MenuItem>
				)}
				{movable && (
					<span data-testid="menu-move" className="contents">
						<MenuItem
							icon={<Move />}
							hint={t("move.menu.moveHint")}
							onClick={() => openMoveSheet({ sessionKey: sessionKeyOf(session), blockId })}
						>
							{t("move.menu.move")}
						</MenuItem>
					</span>
				)}
				{movable && undoable && (
					<span data-testid="menu-undo" className="contents">
						<MenuItem icon={<Undo2 />} onClick={run(() => void undoMove(undoable))}>
							{t("move.undoLast")}
						</MenuItem>
					</span>
				)}
				{onFiles && (
					<span data-testid={actionTestId("files")} className="contents">
						<MenuItem icon={<FolderOpen />} hint={dir ?? sessionTitle(session, t)} onClick={run(onFiles)}>
							{t("move.menu.files")}
						</MenuItem>
					</span>
				)}
				{onOpenClaudeApp && (
					<span data-testid={actionTestId("claude-app")} className="contents">
						<MenuItem icon={<ExternalLink />} onClick={run(onOpenClaudeApp)}>
							{t("session.openInClaudeApp")}
						</MenuItem>
					</span>
				)}
				{onReload && (
					<span data-testid={actionTestId("reload")} className="contents">
						<MenuItem icon={<RefreshCw />} onClick={run(onReload)}>
							{t("action.reload")}
						</MenuItem>
					</span>
				)}
				{onDashboard && (
					<span data-testid={actionTestId("dashboard")} className="contents">
						<MenuItem icon={<BarChart3 />} onClick={run(onDashboard)}>
							{t("action.dashboard")}
						</MenuItem>
					</span>
				)}
				{/* A phone's header has no room for it, so Settings is here as on the
				    tablet's pane menu. */}
				<MenuItem icon={<Settings />} onClick={run(() => requestOpenSettings())}>
					{t("settings.title")}
				</MenuItem>
				{onCloseBlock && (
					<span data-testid="menu-close" className="contents">
						<MenuItem icon={<X />} danger hint={t("move.menu.closeHint")} onClick={run(onCloseBlock)}>
							{t("pane.closeAction")}
						</MenuItem>
					</span>
				)}
			</div>
		</Sheet>
	);
}
