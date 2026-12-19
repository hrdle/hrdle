import {
	Columns2,
	ExternalLink,
	Maximize2,
	Minimize2,
	MoreVertical,
	Move,
	RefreshCw,
	Rows2,
	X,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { actionTestId } from "../../actions/sessionActions";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { MenuItem } from "../ui/MenuItem";
import { Segmented } from "../ui/Segmented";
import { Sheet } from "../ui/Sheet";

export type SplitDirection = "horizontal" | "vertical";

export interface PaneControlsProps {
	/** The selected pane's name, as its strip shows it. */
	name: string;
	/** Chat or terminal; undefined when the pane has no agent to chat with. */
	view?: { chat: boolean; onChange: (chat: boolean) => void };
	/** Which way ⊞ splits: along the pane's longer side. Absent where a pane
	 *  cannot be split (the main). */
	split?: { direction: SplitDirection; onSplit: (direction: SplitDirection) => void };
	/** Absent with one pane on screen: nothing to zoom out of. */
	zoom?: { zoomed: boolean; onToggle: () => void };
	onMove?: () => void;
	onOpenClaudeApp?: () => void;
	onReload: () => void;
	/** Absent for a window's last pane, which the server will not close. */
	onClose?: () => void;
}

/**
 * The controls for the selected pane, once, in the tablet's header. They used
 * to sit in the corner of every pane, over the terminal's last columns; here
 * they cost no text and act on whichever pane is lit.
 */
export function PaneControls({
	name,
	view,
	split,
	zoom,
	onMove,
	onOpenClaudeApp,
	onReload,
	onClose,
}: PaneControlsProps) {
	const { t } = useTranslation();
	const [menuOpen, setMenuOpen] = useState(false);
	// The close asked about is the pane selected when it was asked: another
	// pane may be selected by the time the answer comes.
	const [closing, setClosing] = useState<(() => void) | null>(null);
	const fromMenu = (action: () => void) => () => {
		setMenuOpen(false);
		action();
	};
	const splitLabel = (direction: SplitDirection) =>
		t(direction === "horizontal" ? "action.splitRight" : "action.splitDown");

	return (
		<div className="flex shrink-0 items-center gap-0.5 rounded-control bg-th-surface pl-2.5" data-pane-controls>
			<span className="max-w-[140px] truncate pr-1 font-mono text-caption font-semibold text-th-text-secondary">
				{name}
			</span>
			{view && (
				<span data-testid={actionTestId("chat")} data-onboarding="conversation">
					<Segmented
						label={t("pane.view")}
						value={view.chat ? "chat" : "terminal"}
						options={[
							{ value: "chat", label: t("pane.chat") },
							{ value: "terminal", label: t("pane.terminal") },
						]}
						onChange={(v) => view.onChange(v === "chat")}
					/>
				</span>
			)}
			{split && (
				<IconButton
					data-testid={actionTestId("split")}
					label={splitLabel(split.direction)}
					icon={split.direction === "horizontal" ? <Columns2 /> : <Rows2 />}
					onClick={() => split.onSplit(split.direction)}
				/>
			)}
			{zoom && (
				<IconButton
					data-testid={actionTestId("zoom")}
					label={t(zoom.zoomed ? "action.unzoom" : "action.zoom")}
					icon={zoom.zoomed ? <Minimize2 /> : <Maximize2 />}
					active={zoom.zoomed}
					onClick={zoom.onToggle}
				/>
			)}
			<IconButton
				data-testid={actionTestId("block-menu")}
				label={t("action.blockMenu")}
				icon={<MoreVertical />}
				onClick={() => setMenuOpen(true)}
			/>

			{menuOpen && (
				<Sheet label={name} title onClose={() => setMenuOpen(false)} width="sm">
					<div className="flex flex-col">
						{split && (
							<>
								<MenuItem icon={<Columns2 />} onClick={fromMenu(() => split.onSplit("horizontal"))}>
									{splitLabel("horizontal")}
								</MenuItem>
								<MenuItem icon={<Rows2 />} onClick={fromMenu(() => split.onSplit("vertical"))}>
									{splitLabel("vertical")}
								</MenuItem>
							</>
						)}
						{onMove && (
							<span data-testid={actionTestId("move")} className="contents">
								<MenuItem icon={<Move />} onClick={fromMenu(onMove)}>
									{t("pane.moveAction")}
								</MenuItem>
							</span>
						)}
						{onOpenClaudeApp && (
							<span data-testid={actionTestId("claude-app")} className="contents">
								<MenuItem icon={<ExternalLink />} onClick={fromMenu(onOpenClaudeApp)}>
									{t("session.openInClaudeApp")}
								</MenuItem>
							</span>
						)}
						<MenuItem icon={<RefreshCw />} onClick={fromMenu(onReload)}>
							{t("action.reload")}
						</MenuItem>
						{onClose && (
							<span data-testid={actionTestId("close-block")} className="contents">
								<MenuItem icon={<X />} danger onClick={fromMenu(() => setClosing(() => onClose))}>
									{t("pane.closeAction")}
								</MenuItem>
							</span>
						)}
					</div>
				</Sheet>
			)}

			{closing && (
				<Dialog
					title={t("pane.closePaneConfirm")}
					message={t("pane.closeMessage")}
					confirmLabel={t("common.close")}
					danger
					onConfirm={() => {
						setClosing(null);
						closing();
					}}
					onClose={() => setClosing(null)}
				/>
			)}
		</div>
	);
}
