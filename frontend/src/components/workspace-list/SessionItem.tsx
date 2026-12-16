/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowRight, ChevronRight, ExternalLink, GripVertical, MessageSquare, Play, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENT_PROVIDERS, agentSupportsConversationMetadata, type ExtendedSessionResponse, type IndicatorState, isAgentProvider, type BlockInfo, type WindowInfo } from "../../../../shared/types";
import { openClaudeAppSession } from "../../utils/claude-app";
import { sessionAccent } from "../../utils/session-colors";
import { formatModelName, formatRelativeTime } from "../../utils/format";
import { toHomeShortPath } from "../../utils/path";
import { sessionTitle, workspaceIndicator } from "../../utils/main-session";
import { storageKey } from "../../utils/app-storage";
import {
	CollapsedWorkspaceSummary,
	ContextMeter,
	MemoryLabel,
	PaneRow,
	pickLeadPane,
	TabRow,
} from "./PaneRows";

export const AGENT_FAILURE_KEYS = new Set(["exited", "timeout", "kind_mismatch", "name_lost"]);

// Sortable wrapper for SessionItem (drag-to-reorder)
export function sessionCompositeKey(session: ExtendedSessionResponse): string {
	return `${session.peerId ?? "local"}:${session.id}`;
}

export function SortableSessionItem({
	session,
	index,
	isDraggable,
	...sessionItemProps
}: {
	session: ExtendedSessionResponse;
	index: number;
	isDraggable: boolean;
} & Omit<Parameters<typeof SessionItem>[0], "session">) {
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({
		id: sessionCompositeKey(session),
		disabled: !isDraggable || !!session.main,
	});

	const style = {
		transform: CSS.Transform.toString(transform),
		transition,
		opacity: isDragging ? 0.5 : 1,
		zIndex: isDragging ? 10 : undefined,
	};

	return (
		<div
			ref={setNodeRef}
			style={style}
			data-onboarding={session.main ? "main-card" : index <= 1 ? "session-item" : undefined}
		>
			<div className="flex items-stretch">
				{isDraggable && !session.main && (
					<button
						type="button"
						className="flex items-center px-1 text-th-text-faint hover:text-th-text-secondary touch-none cursor-grab active:cursor-grabbing"
						{...attributes}
						{...listeners}
					>
						<GripVertical className="w-4 h-4" />
					</button>
				)}
				<div className="flex-1 min-w-0">
					<SessionItem session={session} {...sessionItemProps} />
				</div>
			</div>
		</div>
	);
}


// Session item with long press to show menu
function SessionItem({
	session,
	onSelect,
	onSelectPane,
	onShowMenu,
	onResume,
	onDelete,
	onPaneMenu,
	onSelectTab,
	onCreateTab,
	onTabMenu,
	mainTally,
}: {
	session: ExtendedSessionResponse;
	/** The other workspaces' standing, counted on the main's card. */
	mainTally?: { waiting: number; working: number };
	onSelect: (session: ExtendedSessionResponse) => void;
	onSelectPane?: (session: ExtendedSessionResponse, blockId: string) => void;
	onShowMenu: (session: ExtendedSessionResponse) => void;
	onResume?: (sessionId: string, ccSessionId?: string) => void;
	onDelete?: (sessionId: string, peerId?: string) => void;
	onShowConversation?: (
		ccSessionId: string,
		title: string,
		subtitle: string,
		isActive: boolean,
	) => void;
	onPaneAction?: (
		sessionId: string,
		action: "focus" | "close" | "split",
		blockId: string,
		direction?: "h" | "v",
	) => void;
	onPaneMenu?: (session: ExtendedSessionResponse, pane: BlockInfo, name: string) => void;
	/** Switch the workspace to a tab. Awaited before opening a pane it owns. */
	onSelectTab?: (
		session: ExtendedSessionResponse,
		windowId: string,
	) => void | Promise<void>;
	onCreateTab?: (session: ExtendedSessionResponse) => void;
	onTabMenu?: (session: ExtendedSessionResponse, tab: WindowInfo, canClose: boolean) => void;
}) {
	const { t, i18n } = useTranslation();
	const longPressTimerRef = useRef<number | null>(null);
	const longPressFiredRef = useRef(false);

	const startLongPress = () => {
		longPressFiredRef.current = false;
		longPressTimerRef.current = window.setTimeout(() => {
			longPressFiredRef.current = true;
			onShowMenu(session);
		}, 600);
	};

	const cancelLongPress = () => {
		if (longPressTimerRef.current) {
			clearTimeout(longPressTimerRef.current);
			longPressTimerRef.current = null;
		}
	};

	const handleTouchStart = () => {
		startLongPress();
	};

	const handleMouseDown = (e: React.MouseEvent) => {
		// Only handle left click
		if (e.button !== 0) return;
		startLongPress();
	};

	const handleContextMenu = (e: React.MouseEvent) => {
		// Prevent browser context menu on long press
		e.preventDefault();
	};

	const handleTouchEnd = () => {
		cancelLongPress();
	};

	const handleMouseUp = () => {
		cancelLongPress();
	};

	const handleMouseLeave = () => {
		// Cancel long press when mouse leaves the element
		cancelLongPress();
	};

	const handleTouchMove = () => {
		// Cancel long press when touch moves (scrolling)
		cancelLongPress();
	};

	const handleTouchCancel = () => {
		cancelLongPress();
		longPressFiredRef.current = false;
	};

	const [panesExpanded, setPanesExpanded] = useState(false);
	const [showJumpMenu, setShowJumpMenu] = useState(false);

	const handleClick = () => {
		if (longPressFiredRef.current) {
			longPressFiredRef.current = false;
			return;
		}
		longPressFiredRef.current = false;

		// Remote Control session: let the user choose between jumping to the Hrdle
		// terminal and opening the matching session in the Claude app.
		// Multi-pane sessions skip the session-level jump menu — "go to terminal"
		// is ambiguous there, so the actions live on the pane rows instead (row
		// tap navigates; the Claude-app link nests under the bridge pane).
		// Expandable when there is more than one pane OR more than one tab — the
		// expanded area lists both so the user can switch tabs / panes from here.
		const canExpand =
			(session.blocks && session.blocks.length > 1) ||
			(session.windows && session.windows.length > 1);

		// The main opens straight onto its chat: a choice between its terminal
		// and the Claude app is a choice about a terminal it does not show.
		if (session.bridgeSessionId && !session.main) {
			if (canExpand) {
				setPanesExpanded((prev) => !prev);
			} else {
				setShowJumpMenu((prev) => !prev);
			}
			return;
		}

		// Multi-pane / multi-tab session: toggle the list to show tabs + panes
		if (canExpand) {
			setPanesExpanded((prev) => !prev);
			return;
		}

		onSelect(session);
	};

	const extSession = session;
	const agent = extSession.agent ?? extSession.currentCommand;
	const supportsConversationMetadata = agentSupportsConversationMetadata(agent);
	const agentLabel =
		agent && isAgentProvider(agent)
			? t(AGENT_PROVIDERS[agent].labelKey)
			: extSession.blocks?.[0]?.program;
	// Multi-pane / multi-tab workspace: a single card-header summary of
	// model/ctx/mem would be ambiguous, so those move to the per-pane rows.
	const isMultiWorkspace =
		(extSession.blocks?.length ?? 0) > 1 || (extSession.windows?.length ?? 0) > 1;
	// A single-tab workspace has no hierarchy worth drawing — its panes are
	// listed flat, with the "new tab" action still available underneath.
	const hasTabTree = (extSession.windows?.length ?? 0) > 1;
	// ...but a collapsed card would then carry nothing but its badges, so one
	// pane stands in for the workspace until the rows themselves are on screen.
	const collapsedLead =
		isMultiWorkspace && !panesExpanded
			? pickLeadPane(extSession.blocks ?? [])
			: undefined;
	// Derive card-level indicatorState from panes (priority: waiting_input > processing > idle)
	const cardIndicator: IndicatorState | undefined = workspaceIndicator(extSession);

	// Use indicatorState (not waitingForInput) to determine badge display
	const isWaiting = cardIndicator === "waiting_input";
	const hasWaitingTool =
		!!extSession.waitingToolName && extSession.waitingToolName !== "UserInput";
	// A program that is not an agent says that it waits and not on what, so
	// there is no tool to name.
	const programWaits = !!extSession.blocks?.some(
		(p) => p.program && p.indicatorState === "waiting_input",
	);
	const waitingLabel = programWaits && !hasWaitingTool
		? t("session.waitingInput")
		: extSession.waitingToolName === "AskUserQuestion"
			? t("session.waitingQuestion")
			: extSession.waitingToolName === "EnterPlanMode"
				? t("session.waitingPlan")
				: extSession.waitingToolName === "ExitPlanMode"
					? t("session.waitingPlan")
					: extSession.waitingToolName === "UserInput"
						? t("session.waitingInput")
						: t("session.waitingPermission");
	const shortPath = toHomeShortPath(extSession.currentPath);

	const displayTitle = sessionTitle(session, t);

	// Show resume button only when no agent is currently running and we have a
	// conversation id we can resume from (Claude → ccSessionId, Codex → agentSessionId).
	const isAgentRunning = !!extSession.agent;
	const showResumeButton =
		!isAgentRunning && (extSession.ccSessionId || extSession.agentSessionId);

	const handleResume = (e: React.MouseEvent) => {
		e.stopPropagation();
		onResume?.(session.id, extSession.ccSessionId);
	};

	// Show long-press hint only for first few visits
	const hintKey = storageKey("longpress-hint-seen");
	const hintSeen =
		typeof localStorage !== "undefined" && localStorage.getItem(hintKey);
	if (!hintSeen && typeof localStorage !== "undefined") {
		localStorage.setItem(hintKey, "1");
	}

	const isLost = session.state === "lost";
	const isLive =
		!isLost &&
		(cardIndicator === "processing" || cardIndicator === "waiting_input");
	// The peer color ranks below the theme: a peer color only says which server a
	// session lives on, so an explicit theme from the user wins.
	const peerAccentColor =
		extSession.peerId && extSession.peerId !== "local"
			? extSession.peerColor
			: undefined;
	const accentColor = sessionAccent(session.theme) ?? peerAccentColor;
	const peerBadge =
		extSession.peerNickname && extSession.peerId && extSession.peerId !== "local"
			? { nickname: extSession.peerNickname, color: extSession.peerColor ?? "#64748b" }
			: null;

	// Lost session: show recreate UI
	if (isLost) {
		return (
			<div className="group relative rounded-lg transition-all duration-200 select-none opacity-50 hover:opacity-70">
				{accentColor && (
					<div
						className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full"
						style={{ backgroundColor: accentColor }}
					/>
				)}
				<div className={`px-4 py-3 ${accentColor ? "pl-5" : ""}`}>
					<div className="flex items-center gap-2 mb-1">
						<h3 className="text-[15px] font-medium truncate flex-1 tracking-[-0.01em] text-th-text-muted">
							{displayTitle}
						</h3>
						<span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-medium bg-th-text-muted/15 text-th-text-muted">
							{t("session.lost", "Lost")}
						</span>
					</div>
					{shortPath && (
						<p className="text-[12px] text-th-text-faint truncate mb-1.5">
							{shortPath}
						</p>
					)}
					{agentLabel && (
						<div className="mb-2 flex items-center gap-2 text-[11px] text-th-text-muted">
							<span className="inline-flex items-center shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full font-medium bg-th-text-muted/15 text-th-text-muted">
								{agentLabel}
							</span>
						</div>
					)}
					<div className="flex items-center gap-2">
						<button
							type="button"
							onClick={() => onResume?.(session.id, extSession.ccSessionId)}
							className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[12px] font-medium bg-blue-600/20 text-blue-400 light:text-blue-700 hover:bg-blue-600/30 transition-colors"
						>
							<Play className="w-3 h-3" />
							{t("session.resume", "Resume")}
						</button>
						<button
							type="button"
							onClick={() => onDelete?.(session.id, extSession.peerId)}
							className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[12px] font-medium bg-th-text-faint/20 text-th-text-secondary hover:bg-red-600/20 hover:text-red-400 light:hover:text-red-700 transition-colors"
						>
							<X className="w-3 h-3" />
							{t("common.delete", "Delete")}
						</button>
					</div>
				</div>
			</div>
		);
	}

	const press = {
		onClick: handleClick,
		onTouchStart: handleTouchStart,
		onTouchMove: handleTouchMove,
		onTouchEnd: handleTouchEnd,
		onTouchCancel: handleTouchCancel,
		onMouseDown: handleMouseDown,
		onMouseUp: handleMouseUp,
		onMouseLeave: handleMouseLeave,
		onContextMenu: handleContextMenu,
	};
	const pressStyle = {
		touchAction: "pan-y",
		WebkitTouchCallout: "none",
		WebkitUserSelect: "none",
	} as const;

	const metaRow = !isMultiWorkspace && (agentLabel || extSession.metrics) && (
		<div className="flex items-center gap-3 flex-wrap text-[11px] text-th-text-muted">
			{agentLabel && (
				<span className="inline-flex items-center shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full font-medium bg-th-text-muted/15 text-th-text-secondary">
					{agentLabel}
					{extSession.metrics?.model && (
						<span className="ml-1.5 text-th-text-muted" title={extSession.metrics.model}>
							{formatModelName(extSession.metrics.model)}
						</span>
					)}
				</span>
			)}
			{extSession.metrics && <ContextMeter metrics={extSession.metrics} />}
			<MemoryLabel bytes={extSession.metrics?.memoryRssBytes} />
		</div>
	);

	// The main is someone to talk to: its card leads with what it last said
	// and what the other workspaces need, and wears the color the long-press
	// menu sets on every workspace, as a surface rather than a stripe.
	if (session.main) {
		const stateLabel = isWaiting
			? waitingLabel
			: cardIndicator === "processing"
				? t("session.processing")
				: t("main.idle");
		const reply = extSession.mainReply;
		return (
			<div
				{...press}
				style={pressStyle}
				className="px-2 py-1.5 cursor-pointer select-none"
			>
				<span className="sr-only">{displayTitle}</span>
				<div
					className="rounded-xl border px-3 py-2.5 flex flex-col gap-1.5 transition-[filter] active:brightness-95"
					style={{
						backgroundColor: accentColor
							? `color-mix(in srgb, ${accentColor} 12%, var(--color-surface))`
							: "var(--color-surface)",
						borderColor: accentColor
							? `color-mix(in srgb, ${accentColor} 30%, var(--color-border))`
							: "var(--color-border)",
					}}
				>
					<div className="flex items-center gap-2 min-w-0">
						<span
							className="w-6 h-6 rounded-full flex items-center justify-center shrink-0"
							style={{
								backgroundColor: accentColor ?? "var(--color-text-secondary)",
								color: accentColor ? "#fff" : "var(--color-bg)",
							}}
						>
							<MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
						</span>
						<span className="text-[12px] text-th-text-muted truncate min-w-0">
							{stateLabel}
							{reply?.at && ` · ${formatRelativeTime(reply.at, t, i18n.language)}`}
						</span>
						{mainTally && mainTally.waiting > 0 && (
							<span className="inline-flex items-center gap-1 shrink-0 px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-400 light:text-amber-700">
								<span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
								{t("main.tallyWaiting", { count: mainTally.waiting })}
							</span>
						)}
						{mainTally && mainTally.working > 0 && (
							<span className="inline-flex items-center gap-1 shrink-0 px-2 py-0.5 rounded-full text-[11px] bg-blue-500/15 text-blue-400 light:text-blue-700">
								<span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
								{t("main.tallyWorking", { count: mainTally.working })}
							</span>
						)}
						<ChevronRight className="w-4 h-4 text-th-text-muted shrink-0 ml-auto" aria-hidden="true" />
					</div>
					{reply && (
						<p className="text-[13px] leading-snug text-th-text line-clamp-2">{reply.text}</p>
					)}
					{metaRow}
				</div>
			</div>
		);
	}

	return (
		<div
			{...press}
			style={pressStyle}
			className="group relative rounded-lg transition-all duration-200 cursor-pointer select-none hover:bg-th-tint/[0.04] active:bg-th-tint/[0.06]"
		>
			{/* Accent bar */}
			{accentColor && (
				<div
					className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full"
					style={{ backgroundColor: accentColor }}
				/>
			)}

			<div className={`px-4 py-3 ${accentColor ? "pl-5" : ""}`}>
				{/* Top row: title + path + status badges */}
				<div className="flex items-baseline gap-2 mb-1 min-w-0">
					<h3
						className={`text-[15px] font-medium truncate min-w-0 max-w-[55%] tracking-[-0.01em] ${
							isLive
								? "text-th-text"
								: supportsConversationMetadata
									? "text-th-text-soft"
									: "text-th-text-secondary"
						}`}
					>
						{displayTitle}
					</h3>
					{shortPath && (
						<span className="text-[12px] text-th-text-muted truncate font-mono flex-1 min-w-0">
							{shortPath}
						</span>
					)}

					{/* Status badge - pill style */}
					{isWaiting && (hasWaitingTool || programWaits) ? (
						<span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-400 light:text-amber-700">
							<span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
							{waitingLabel}
						</span>
					) : cardIndicator === "processing" ? (
						<span className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/15 text-blue-400 light:text-blue-700">
							<span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
							{t("session.processing")}
						</span>
					) : showResumeButton ? (
						<button
							type="button"
							onClick={handleResume}
							onMouseDown={(e) => e.stopPropagation()}
							onTouchStart={(e) => e.stopPropagation()}
							className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] text-th-text-muted hover:text-th-text-soft transition-colors"
						>
							<Play className="w-3 h-3" />
							{t("session.resume")}
						</button>
					) : null}

					{/* Secondary badge: pane count (only if > 1) */}
					{extSession.blocks && extSession.blocks.length > 1 && (
						<span className="text-[11px] px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap text-cyan-400 light:text-cyan-700 bg-cyan-500/15">
							{t("session.blocks", { count: extSession.blocks.length })}
						</span>
					)}

					{/* Secondary badge: tab count (only if the workspace has > 1 tab) */}
					{extSession.windows && extSession.windows.length > 1 && (
						<span className="text-[11px] px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap text-violet-300 light:text-violet-700 bg-violet-500/15">
							{t("session.tabsCount", { count: extSession.windows.length })}
						</span>
					)}
				</div>

				{/* Auto recap (away_summary) — timestamp shown inline at the tail.
				    For a multi-pane/multi-tab workspace it moves to the per-pane
				    rows (like model/ctx/mem), so hide the header copy there. */}
				{!isMultiWorkspace && extSession.ccRecap && (
					<p className="mt-1 text-[12px] text-amber-200 light:text-amber-800 leading-relaxed line-clamp-3">
						{extSession.ccRecap}
						{extSession.ccRecapAt && (
							<span className="ml-2 text-[10px] text-th-text-muted">
								{formatRelativeTime(extSession.ccRecapAt, t, i18n.language)}
							</span>
						)}
					</p>
				)}

				{/* Last prompt / summary — hide when a recap is present (the recap
				    already covers it), including the lead pane's own recap below. */}
				{!extSession.ccRecap &&
					!collapsedLead?.recap &&
					(extSession.ccSummary || extSession.ccFirstPrompt) && (
						<p className="mt-1.5 text-[12px] text-th-text-faint leading-relaxed line-clamp-2">
							{extSession.ccSummary || extSession.ccFirstPrompt}
						</p>
					)}

				{/* Metadata row: agent / context / memory / tokens.
				    For a multi-pane/multi-tab workspace, model/ctx/mem move to the
				    per-pane rows (below), so only the peer badge stays here. */}
				{(peerBadge || (!isMultiWorkspace && (agentLabel || extSession.metrics))) && (
					<div className="mt-1.5 flex items-center gap-3 flex-wrap text-[11px] text-th-text-muted">
						{peerBadge && (
							<span
								className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full font-medium"
								style={{
									backgroundColor: `${peerBadge.color}26`,
									color: peerBadge.color,
								}}
							>
								<span
									className="w-1.5 h-1.5 rounded-full"
									style={{ backgroundColor: peerBadge.color }}
								/>
								{peerBadge.nickname}
							</span>
						)}
						{!isMultiWorkspace && agentLabel && (
							<span className="inline-flex items-center shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full font-medium bg-th-text-muted/15 text-th-text-secondary">
								{agentLabel}
								{extSession.metrics?.model && (
									<span
										className="ml-1.5 text-th-text-muted"
										title={extSession.metrics.model}
									>
										{formatModelName(extSession.metrics.model)}
									</span>
								)}
							</span>
						)}
						{!isMultiWorkspace && extSession.metrics && (
							<ContextMeter metrics={extSession.metrics} />
						)}
						{!isMultiWorkspace && (
							<MemoryLabel bytes={extSession.metrics?.memoryRssBytes} />
						)}
					</div>
				)}

				{collapsedLead && (
					<CollapsedWorkspaceSummary
						lead={collapsedLead}
						blocks={extSession.blocks ?? []}
						windows={extSession.windows}
					/>
				)}

				{!hintSeen && (
					<div className="text-[11px] text-th-text-faint mt-1">
						{t("session.longPressHint")}
					</div>
				)}
			</div>

			{/* Jump menu (Remote Control): choose Hrdle terminal vs the Claude app.
			    Single-pane only — multi-pane sessions carry these actions per pane. */}
			{showJumpMenu &&
				extSession.bridgeSessionId &&
				(!extSession.blocks || extSession.blocks.length <= 1) && (
				<div
					className="mx-4 mb-3 pt-2 border-t border-th-tint/[0.06] flex flex-col gap-1"
					onClick={(e) => e.stopPropagation()}
					onMouseDown={(e) => e.stopPropagation()}
					onTouchStart={(e) => e.stopPropagation()}
				>
					<button
						type="button"
						onClick={() => {
							setShowJumpMenu(false);
							onSelect(session);
						}}
						className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-[13px] text-th-text bg-th-tint/[0.04] hover:bg-th-tint/[0.08] transition-colors"
					>
						<ArrowRight className="w-3.5 h-3.5 text-th-text-secondary" />
						{t("session.goToTerminal")}
					</button>
					<button
						type="button"
						onClick={() => {
							const bridgeId = extSession.bridgeSessionId;
							if (!bridgeId) return;
							setShowJumpMenu(false);
							openClaudeAppSession(bridgeId);
						}}
						className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-[13px] text-violet-200 light:text-violet-800 bg-violet-500/15 hover:bg-violet-500/25 transition-colors"
					>
						<ExternalLink className="w-3.5 h-3.5" />
						{t("session.openInClaudeApp")}
					</button>
				</div>
			)}

			{/* Tab / pane tree (expandable). herdr's model is workspace > tab >
			    pane, so the panes nest under the tab that owns them, every tab
			    showing its own. The terminal still renders one tab at a time, so
			    opening a pane parked in another one switches the workspace over
			    first — the tab row itself has nothing left to select. Long-press a
			    row to close it (tabs also get a hover ✕, since desktop has no long
			    press). */}
			{panesExpanded && (hasTabTree || extSession.blocks) && (
				<div
					className="mx-4 mb-3 pt-2 border-t border-th-tint/[0.06]"
					onClick={(e) => e.stopPropagation()}
					onMouseDown={(e) => e.stopPropagation()}
					onTouchStart={(e) => e.stopPropagation()}
				>
					{hasTabTree
						? extSession.windows?.map((tab) => {
								const isActive =
									tab.active || extSession.activeWindowId === tab.id;
								return (
									<div key={tab.id}>
										<TabRow
											session={session}
											tab={tab}
											isActive={isActive}
											canClose={(extSession.windows?.length ?? 0) > 1}
											onTabMenu={onTabMenu}
										/>
										{/* `panes` spans every tab now, so each tab takes its
                        own. Rendering them all under the active one would
                        claim a pane belongs where it does not. A pane with no
                        windowId predates the field and stays with the active tab,
                        which is where it always appeared. */}
										{extSession.blocks && (
											<div className="ml-4 pl-1 border-l border-th-tint/[0.08]">
												{extSession.blocks
													.filter((p) =>
														p.windowId ? p.windowId === tab.id : isActive,
													)
													.map((pane) => (
														<PaneRow
															key={pane.blockId}
															session={extSession}
															pane={pane}
															onSelect={onSelect}
															onSelectPane={onSelectPane}
															onPaneMenu={onPaneMenu}
															activateTab={
																isActive
																	? undefined
																	: () => onSelectTab?.(session, tab.id)
															}
														/>
													))}
											</div>
										)}
									</div>
								);
							})
						: extSession.blocks?.map((pane) => (
								<PaneRow
									key={pane.blockId}
									session={extSession}
									pane={pane}
									onSelect={onSelect}
									onSelectPane={onSelectPane}
									onPaneMenu={onPaneMenu}
								/>
							))}
					{onCreateTab && (
						<button
							type="button"
							onClick={() => onCreateTab(session)}
							className="w-full min-h-11 flex items-center gap-2 px-2 rounded-md text-[12px] text-th-text-muted hover:text-th-text hover:bg-th-tint/[0.04] transition-colors"
						>
							<Plus className="w-3.5 h-3.5 shrink-0" />
							{t("session.newTab")}
						</button>
					)}
				</div>
			)}

		</div>
	);
}
