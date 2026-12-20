/** biome-ignore-all lint/correctness/useExhaustiveDependencies: depends on refs and setters that React guarantees stable; adding them would cause unintended re-runs */
/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import {
	ChevronDown,
	ExternalLink,
	GripVertical,
	Menu,
	MessageSquare,
	Terminal as TerminalIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	actionSurfaceOf,
	actionTestId,
	type LayoutVariant,
} from "../actions/sessionActions";
import { storageKey } from "../utils/app-storage";
import {
	type AgentProvider,
	type IndicatorState,
	type BlockInfo,
	samePeerId,
	type SessionState,
	type SessionTheme,
} from "../../../shared/types";
import { openClaudeAppSession } from "../utils/claude-app";
import { makeSessionKey, parseSessionKey } from "../utils/sessionKey";
import { toHomeShortPath } from "../utils/path";
import { ChatView } from "./chat/ChatView";
import { SessionActionBar } from "./SessionActionBar";
import { useSpacesAvailable } from "../hooks/useMainSettings";
import { remotePeerId, requestOpenSpaces } from "../utils/spaces";
import { SpacesMenu } from "./spaces/SpacesOverlay";
import { useMarkMainChat } from "../utils/main-chat-presence";
import type { ControlModeConfig } from "./Terminal";
import { TerminalComponent, type TerminalRef } from "./Terminal";
import { soleVisiblePane, visiblePanes } from "../utils/panes";
import { useChatTint } from "../hooks/useChatTint";
import { sessionTitle } from "../utils/main-session";
import { boardGroupOf, boardGroupOfPane } from "../../../shared/board-groups";
import { Lamp } from "./Lamp";

/** Chat or terminal for a pane, as last chosen there; the main defaults to chat. */
const SPACES_PANEL_KEY = storageKey("main-spaces-panel");

function readConversationMode(key: string | null, isMain: boolean, legacyKey?: string): boolean {
	if (!key) return false;
	try {
		// Migration: the key used to name the session too. Delete `legacyKey` on
		// 2026-12-27.
		const stored = localStorage.getItem(key) ?? (legacyKey ? localStorage.getItem(legacyKey) : null);
		return stored === null ? isMain : stored === "1";
	} catch {
		return false;
	}
}

/**
 * A pane-header control on a touch viewport.
 *
 * Padding alone left these at 28px square: the icon is 14px and `p-2` is 7px a
 * side, because the app scales its spacing off a 14px root font rather than
 * 16px. A minimum in the same units is what actually reaches the 32px the touch
 * spec asks for, and the flex centering is what keeps the icon in the middle of
 * the larger box.
 */
const TABLET_TAP_TARGET =
	"p-2 min-w-10 min-h-10 flex items-center justify-center";

// Pane node types.
// sessionKey is the composite `peerId:id` key (utils/sessionKey.ts): session ids
// (herdr workspace names) collide across peers, so the tree always holds the
// composite key.
export type PaneNode =
	| { type: "terminal"; sessionKey: string | null; id: string }
	| {
			type: "split";
			direction: "horizontal" | "vertical";
			children: PaneNode[];
			ratio: number[];
			id: string;
	  };

// Extended session type with ccSessionId
interface ExtendedSession {
	id: string;
	name: string;
	instanceId?: string;
	state: SessionState;
	currentPath?: string;
	ccSessionId?: string;
	// Remote Control deep-link target (`session_…`). Present only while Remote
	// Control is active; drives the "Open in Claude app" header button.
	bridgeSessionId?: string;
	agent?: AgentProvider;
	agentSessionId?: string;
	currentCommand?: string;
	theme?: SessionTheme;
	blocks?: BlockInfo[];
	// Multi-server: peer this session lives on. Unset = local Hub.
	peerId?: string;
	// Agent-level indicator (hook events / jsonl). `state` only says whether the
	// herdr workspace is focused, so it cannot stand in for this.
	indicatorState?: IndicatorState;
	activity?: { tool: string; target?: string };
	main?: boolean;
}

// Control mode context passed through the pane tree
export interface ChatInsert {
	blockId: string;
	text: string;
	id: number;
}

export interface ControlModeContext {
	getControlConfig: (blockId: string) => ControlModeConfig | undefined;
	splitPane: (blockId: string, direction: "h" | "v") => void;
	closePane: (blockId: string) => void;
	zoomPane?: (blockId: string) => void;
	isZoomed?: boolean;
	onCopyPrompt?: (text: string) => void;
	setKeyboardVisible?: (visible: boolean) => void;
	onShowSessions?: () => void;
	onShowDashboard?: () => void;
	onOpenFileViewer?: (session: ExtendedSession | null) => void;
	/** A pane owns whether it is showing its transcript, because that survives
	 *  the pane being remounted and the layout is not the thing being switched.
	 *  These two let the layout read that state and ask for it: the phone's file
	 *  browser has a chat button, and its back gesture closes the transcript. */
	chatRequest?: { blockId: string; open: boolean; requestId: number } | null;
	/** Text for the composer of the pane showing its chat, from outside it -
	 *  the file viewer attaching a path or a prompt built from selected lines. */
	chatInsert?: ChatInsert | null;
	/** The composer took the text; it is not to be added a second time. */
	onChatInsertApplied?: (id: number) => void;
	onChatOpenChange?: (blockId: string, open: boolean) => void;
	/** A press on a block's grip, which may become a drag. */
	onGripPress?: (e: React.PointerEvent, blockId: string) => void;
	/** The same grip tapped, or the phone's menu button. */
	onBlockMenu?: (blockId: string) => void;
}

interface PaneContainerProps {
	node: PaneNode;
	activePane: string;
	onFocusPane: (blockId: string) => void;
	onSelectSession: (blockId: string, sessionKey?: string) => void;
	onSessionStateChange: (sessionKey: string, state: SessionState) => void;
	// dividerIndex = which divider moved (between children[i] and children[i+1]);
	// parents use it for boundary-style renormalization of nested splits.
	onSplitRatioChange: (
		nodeId: string,
		ratio: number[],
		dividerIndex: number,
	) => void;
	// Fires when a divider drag physically starts (pointer/touch down) and
	// ends (release). Lets the parent defer server layout application mid-drag.
	onSplitDragStateChange?: (active: boolean) => void;
	onClosePane: (blockId: string) => void;
	onSplit?: (direction: "horizontal" | "vertical") => void;
	sessions: ExtendedSession[];
	terminalRefs: React.RefObject<Map<string, TerminalRef | null>>;
	variant?: LayoutVariant;
	/** The phone's pane tabs, stacked with the session bar by the pane that
	 *  draws the bottom of the screen. See `mobilePaneTabs` in DesktopLayout. */
	paneTabs?: React.ReactNode;
	globalReloadKey?: number;
	controlModeContext: ControlModeContext;
}

export function PaneContainer({
	node,
	activePane,
	onFocusPane,
	onSelectSession,
	onSessionStateChange,
	onSplitRatioChange,
	onSplitDragStateChange,
	onClosePane,
	onSplit,
	sessions,
	terminalRefs,
	variant = "tablet",
	paneTabs,
	globalReloadKey = 0,
	controlModeContext,
}: PaneContainerProps) {
	if (node.type === "terminal") {
		return (
			<TerminalPane
				blockId={node.id}
				sessionKey={node.sessionKey}
				isActive={activePane === node.id}
				onFocus={() => onFocusPane(node.id)}
				onSelectSession={(sessionKey) => onSelectSession(node.id, sessionKey)}
				onSessionStateChange={onSessionStateChange}
				onClose={() => onClosePane(node.id)}
				onSplit={onSplit}
				sessions={sessions}
				terminalRefs={terminalRefs}
				globalReloadKey={globalReloadKey}
				variant={variant}
				paneTabs={paneTabs}
				controlModeContext={controlModeContext}
			/>
		);
	}

	if (node.type === "split") {
		return (
			<SplitContainer
				node={node}
				activePane={activePane}
				onFocusPane={onFocusPane}
				onSelectSession={onSelectSession}
				onSessionStateChange={onSessionStateChange}
				onSplitRatioChange={onSplitRatioChange}
				onSplitDragStateChange={onSplitDragStateChange}
				onClosePane={onClosePane}
				onSplit={onSplit}
				sessions={sessions}
				terminalRefs={terminalRefs}
				variant={variant}
				paneTabs={paneTabs}
				globalReloadKey={globalReloadKey}
				controlModeContext={controlModeContext}
			/>
		);
	}

	// Unknown pane type - should not happen
	return null;
}

interface TerminalPaneProps {
	blockId: string;
	sessionKey: string | null;
	isActive: boolean;
	onFocus: () => void;
	onSelectSession: (sessionKey?: string) => void;
	onSessionStateChange: (sessionKey: string, state: SessionState) => void;
	onClose: () => void;
	onSplit?: (direction: "horizontal" | "vertical") => void;
	sessions: ExtendedSession[];
	terminalRefs: React.RefObject<Map<string, TerminalRef | null>>;
	globalReloadKey?: number;
	variant?: LayoutVariant;
	paneTabs?: React.ReactNode;
	controlModeContext: ControlModeContext;
}

function TerminalPane({
	blockId,
	sessionKey,
	isActive,
	onFocus,
	onSelectSession,
	onSessionStateChange,
	onClose,
	onSplit: _onSplit,
	sessions,
	terminalRefs,
	globalReloadKey = 0,
	variant = "tablet",
	paneTabs,
	controlModeContext,
}: TerminalPaneProps) {
	const { t } = useTranslation();
	const isTablet = variant === "tablet";
	const isMobile = variant === "mobile";
	// Which of this pane's controls this layout draws here rather than in the
	// session bar. The answer is `SESSION_ACTIONS`, not a condition written at
	// each button - that is what #8 fixed for the bar and this finishes.
	const onPane = (id: string) => actionSurfaceOf(id, variant) === "pane";

	const terminalRef = useRef<TerminalRef>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	// The tree stores composite keys; the wire (WS subscribe, REST paths) only
	// ever sees the bare id.
	const sessionTarget = sessionKey ? parseSessionKey(sessionKey) : null;
	const session = sessionTarget
		? (sessions.find(
				(s) =>
					s.id === sessionTarget.id && samePeerId(s.peerId, sessionTarget.peerId),
			) ?? null)
		: null;
	const chatTint = useChatTint(session?.theme);
	const controlledPaneId = controlModeContext.getControlConfig(blockId)?.blockId;
	const activeTmuxPane =
		session?.blocks?.find((p) => p.blockId === controlledPaneId) ??
		session?.blocks?.find((p) => p.isActive) ??
		soleVisiblePane(session);
	// The pane the chat shows is being read, so its own "unseen" is not news.
	const chatGroup = activeTmuxPane
		? boardGroupOfPane(activeTmuxPane)
		: session
			? boardGroupOf(session)
			: "idle";
	const chatLamp = chatGroup === "unseen" ? "idle" : chatGroup;
	// Persist chat-mode state per block so it survives remounts, session switches
	// and the block being moved to another session. Keyed by the block the server
	// names, not by this tree node's id: until the server's layout arrives the
	// node carries an id made up on the spot, which a phone makes again on every
	// switch, so a mode saved under it was never found again.
	const conversationModeKey =
		sessionTarget && activeTmuxPane
			? storageKey(`pane-conv-mode:${sessionTarget.peerId}:${activeTmuxPane.blockId}`)
			: null;
	const legacyModeKey = activeTmuxPane
		? storageKey(`pane-conv-mode:${sessionKey}:${activeTmuxPane.blockId}`)
		: undefined;
	// The main opens on its chat until someone chooses the terminal there, so
	// a choice is stored either way rather than only when it is "chat".
	const isMain = !!session?.main;
	const [showConversation, setShowConversationState] = useState<boolean>(() =>
		readConversationMode(conversationModeKey, isMain, legacyModeKey),
	);
	const setShowConversation = useCallback<
		React.Dispatch<React.SetStateAction<boolean>>
	>(
		(next) => {
			setShowConversationState((prev) => {
				const value =
					typeof next === "function"
						? (next as (p: boolean) => boolean)(prev)
						: next;
				if (conversationModeKey) {
					try {
						localStorage.setItem(conversationModeKey, value ? "1" : "0");
					} catch {
						/* ignore */
					}
				}
				return value;
			});
		},
		[conversationModeKey],
	);
	const [reloadKey, setReloadKey] = useState(0);
	const [confirmClose, setConfirmClose] = useState(false);
	const confirmCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);

	// Refresh terminal display (force a viewport refresh without remounting)
	const reloadTerminal = useCallback(() => {
		if (terminalRef.current?.refreshTerminal) {
			terminalRef.current.refreshTerminal();
		} else {
			// Fallback: remount terminal
			setReloadKey((prev) => prev + 1);
		}
	}, []);
	const handleReload = useCallback(
		(e: React.MouseEvent) => {
			e.stopPropagation();
			reloadTerminal();
		},
		[reloadTerminal],
	);

	// Open file viewer (hide keyboard while open)
	const openFileViewer = useCallback(() => {
		controlModeContext.onOpenFileViewer?.(session);
		controlModeContext.setKeyboardVisible?.(false);
	}, [controlModeContext, session]);
	const handleOpenFileViewer = useCallback(
		(e: React.MouseEvent) => {
			e.stopPropagation();
			openFileViewer();
		},
		[openFileViewer],
	);

	// Cleanup confirm close timer on unmount
	useEffect(() => {
		return () => {
			if (confirmCloseTimerRef.current) {
				clearTimeout(confirmCloseTimerRef.current);
			}
		};
	}, []);

	// Register terminal ref
	useEffect(() => {
		if (sessionKey && terminalRef.current) {
			terminalRefs.current.set(blockId, terminalRef.current);
		}
		return () => {
			terminalRefs.current.delete(blockId);
		};
	}, [blockId, sessionKey, terminalRefs]);

	const handleConnect = useCallback(() => {
		if (sessionKey) {
			onSessionStateChange(sessionKey, "idle");
		}
	}, [sessionKey, onSessionStateChange]);

	const handleDisconnect = useCallback(() => {
		if (sessionKey) {
			onSessionStateChange(sessionKey, "disconnected");
		}
	}, [sessionKey, onSessionStateChange]);

	// Re-read persisted state when the pane on screen changes — e.g. the user
	// picks a different session in this pane. Initial mount already hydrated
	// from localStorage via useState, so this is a no-op then.
	useEffect(() => {
		setShowConversationState(readConversationMode(conversationModeKey, isMain, legacyModeKey));
	}, [conversationModeKey, isMain, legacyModeKey]);

	// Fall back to terminal view only if pane data has loaded AND no agent is
	// running on the active pane. Without the loaded check, the very first
	// render after remount (e.g. after a split) sees panes=undefined and would
	// wrongly clear chat mode.
	//
	// Only what is on screen falls back; the saved choice stays. A list built
	// while herdr's `agent.list` failed carries no agent on any pane, and
	// clearing the choice then lost it for good.
	//
	// An agent whose session id herdr has not reported still gets the chat
	// view: it says why it cannot show the conversation, where a disabled
	// button only said "No agent is running", which was not true.
	const conversationAvailable = !!activeTmuxPane?.agent;
	const panesLoaded = !!session?.blocks;
	useEffect(() => {
		if (!panesLoaded || !conversationModeKey) return;
		setShowConversationState(
			conversationAvailable && readConversationMode(conversationModeKey, isMain, legacyModeKey),
		);
	}, [conversationAvailable, panesLoaded, conversationModeKey, isMain, legacyModeKey]);

	const handleToggleConversation = useCallback(() => {
		setShowConversation((prev) => !prev);
	}, [setShowConversation]);

	// Nothing to switch to: no agent has been running in this pane.
	const chatDisabled = !showConversation && !conversationAvailable;

	const { chatRequest, onChatOpenChange } = controlModeContext;
	// A request is for the pane on screen when it was made. Pane ids repeat
	// across workspaces (`%1` is in most of them), so one replayed on mount
	// would set the mode of whichever session is switched to next.
	const appliedChatRequestRef = useRef(chatRequest?.requestId ?? 0);
	useEffect(() => {
		if (!chatRequest || chatRequest.requestId === appliedChatRequestRef.current)
			return;
		appliedChatRequestRef.current = chatRequest.requestId;
		if (chatRequest.blockId === blockId) setShowConversation(chatRequest.open);
	}, [chatRequest, blockId, setShowConversation]);

	useEffect(() => {
		onChatOpenChange?.(blockId, showConversation);
	}, [onChatOpenChange, blockId, showConversation]);
	useEffect(() => {
		return () => onChatOpenChange?.(blockId, false);
	}, [onChatOpenChange, blockId]);

	// A peer's main is marked by the peer, which only does so with it switched on.
	const spacesPeerId = remotePeerId(sessionTarget?.peerId);
	const spacesAvailable = useSpacesAvailable() || !!spacesPeerId;
	// Beside the main's chat on a wider screen the spaces stay open until put
	// away, and stay put away until opened: a choice, remembered per browser.
	const [spacesPanelOpen, setSpacesPanelOpen] = useState(() => {
		try {
			return localStorage.getItem(SPACES_PANEL_KEY) !== "0";
		} catch {
			return true;
		}
	});
	const setSpacesPanel = useCallback((open: boolean) => {
		setSpacesPanelOpen(open);
		try {
			localStorage.setItem(SPACES_PANEL_KEY, open ? "1" : "0");
		} catch {
			/* ignore */
		}
	}, []);
	const spacesPanel = !isMobile && isMain && spacesAvailable && spacesPanelOpen;
	useMarkMainChat(isMain && showConversation && !!sessionTarget && conversationAvailable);

	// The phone's controls, at the bottom of the screen rather than in a header:
	// they sit under the thumb, and a strip at the top would cost rows on the
	// smallest screen there is. `TerminalComponent` places it, so it stays put
	// while the soft keyboard comes and goes.
	const bottomBar = isMobile ? (
		<div className="flex items-center gap-2 px-3 py-1.5 bg-th-bg border-b border-th-tint/[0.06]">
			{/* Session selector. Takes the bar's free space so the name gets every
			    pixel the action buttons don't need - a fixed cap truncated names
			    while the bar sat half empty. The action group is shrink-0, so this
			    only ever grows into real slack. */}
			<button
				type="button"
				onClick={() => controlModeContext.onShowSessions?.()}
				className="flex flex-1 min-w-0 min-h-10 items-center gap-1.5 px-2 py-1 rounded-md hover:bg-th-tint/[0.06] transition-colors"
				data-onboarding="session-list"
			>
				{/* One lamp: the bar is a row of buttons with the name between them, and
				    eleven took the name's room in the chat view's six-button bar. */}
				<Lamp
					variant="single"
					state={session ? boardGroupOf(session) : "idle"}
					label={t(`board.${session ? boardGroupOf(session) : "idle"}`)}
				/>
				<span className="text-[13px] font-medium text-th-text truncate min-w-0">
					{session ? sessionTitle(session, t) : "-"}
				</span>
				<ChevronDown className="w-3 h-3 text-th-text-muted shrink-0" />
			</button>

			<SessionActionBar
				variant="mobile"
				handlers={{
					chat: {
						hidden: !conversationAvailable,
						active: showConversation,
						onSelect: handleToggleConversation,
					},
					"claude-app": {
						hidden: !activeTmuxPane?.bridgeSessionId,
						onSelect: () => {
							const id = activeTmuxPane?.bridgeSessionId;
							if (id) openClaudeAppSession(id);
						},
					},
					files: { onSelect: openFileViewer },
					dashboard: {
						onSelect: () => controlModeContext.onShowDashboard?.(),
					},
					reload: { onSelect: reloadTerminal },
					"block-menu": {
						hidden: isMain || !activeTmuxPane || !controlModeContext.onBlockMenu,
						onSelect: () => activeTmuxPane && controlModeContext.onBlockMenu?.(activeTmuxPane.blockId),
					},
				}}
			/>
		</div>
	) : null;

	// The transcript, with the header `ConversationViewer` does not draw when it
	// is inline: on a phone this replaces the whole screen, so what session is
	// being read and whether its agent is busy have nowhere else to appear.
	const mobileChat =
		isMobile && sessionTarget && conversationAvailable ? (
			<div className="h-full flex flex-col bg-cv-bg" style={chatTint} data-onboarding={isMain ? "main-chat" : undefined}>
				<div className="flex items-center gap-2 px-3 py-2 border-b border-cv-border shrink-0">
					{/* The main's corner opens its spaces, as a chat app's opens its
					    list. Elsewhere it stays empty: the bar below has the terminal. */}
					{isMain && spacesAvailable && (
						<button
							type="button"
							data-onboarding="spaces"
							onClick={() => requestOpenSpaces(undefined, spacesPeerId)}
							className="p-1.5 text-cv-text-muted hover:text-cv-text shrink-0"
							aria-label={t("spaces.openMenu")}
							title={t("spaces.openMenu")}
						>
							<Menu className="w-5 h-5" />
						</button>
					)}
					<div className="flex-1 min-w-0">
						<div className="flex items-center gap-2">
							<h2 className="text-[13px] font-medium text-cv-text truncate">
								{session ? sessionTitle(session, t) : "Conversation"}
							</h2>
							{chatLamp !== "idle" && (
								<span className="inline-flex items-center gap-1.5 text-[11px] text-cv-text-secondary shrink-0">
									<Lamp state={chatLamp} size="sm" />
									{t(`board.${chatLamp}`)}
								</span>
							)}
						</div>
						<p className="text-[11px] text-cv-text-muted truncate">
							{session?.currentPath ? toHomeShortPath(session.currentPath) : ""}
						</p>
					</div>
				</div>

				<div className="flex-1 min-h-0">
					<ChatView
						sessionId={sessionTarget.id}
						cwd={activeTmuxPane?.currentPath ?? session?.currentPath}
						active={isActive}
						title={session ? sessionTitle(session, t) : undefined}
						subtitle={
							session?.currentPath
								? toHomeShortPath(session.currentPath)
								: undefined
						}
						agent={activeTmuxPane?.agent}
						agentSessionId={activeTmuxPane?.agentSessionId}
						agentSessionMissing={activeTmuxPane?.agentSessionMissing}
						peerId={sessionTarget.peerId}
						blockId={activeTmuxPane?.blockId}
						working={activeTmuxPane?.indicatorState === "processing"}
						waiting={activeTmuxPane?.indicatorState === "waiting_input"}
						statusSince={activeTmuxPane?.statusSince}
						// Hermes keeps the turn open while its clarify panel waits, so the
						// pane reads `processing` and the question has to be read anyway.
						mayAsk={activeTmuxPane?.agent === "hermes" && activeTmuxPane?.indicatorState === "processing"}
						background={activeTmuxPane?.background}
						insert={controlModeContext.chatInsert?.blockId === blockId ? controlModeContext.chatInsert : null}
						onInsertApplied={controlModeContext.onChatInsertApplied}
					/>
				</div>
			</div>
		) : null;

	return (
		<div
			ref={containerRef}
			data-block-id={blockId}
			className={`h-full flex flex-col bg-th-bg relative select-none ${isActive && !isMobile ? "ring-2 ring-blue-500" : ""}`}
			onMouseDown={onFocus}
		>
			{/* Pane header: an overlay in the corner. A phone has none - its
			    controls are in the bottom bar. */}
			{!isMobile && (
			<div
				className="flex items-center px-2 py-1 text-base select-none absolute top-0 right-0 z-50 justify-end pointer-events-auto bg-th-surface/90 backdrop-blur-sm rounded-bl-lg"
			>
				<div className={`flex items-center gap-0`}>
					{onPane("move") && session && !isMain && activeTmuxPane && controlModeContext.onGripPress && (
						<button
							type="button"
							data-testid={actionTestId("move")}
							data-onboarding="move-block"
							onPointerDown={(e) => controlModeContext.onGripPress?.(e, activeTmuxPane.blockId)}
							// The pane takes the focus on a mouse press, which a drag is not.
							onMouseDown={(e) => e.stopPropagation()}
							onClick={(e) => {
								e.stopPropagation();
								controlModeContext.onBlockMenu?.(activeTmuxPane.blockId);
							}}
							style={{ touchAction: "none", WebkitTouchCallout: "none" }}
							className={`${TABLET_TAP_TARGET} cursor-grab rounded text-th-text/60 transition-colors hover:bg-th-tint/[0.06] hover:text-th-text`}
							title={t("action.move")}
							aria-label={t("action.move")}
						>
							<GripVertical className="h-4 w-4" />
						</button>
					)}
					{/* Terminal / Chat single-icon toggle — shows the destination mode */}
					{onPane("chat") && (
							<button
								type="button"
								data-testid={actionTestId("chat")}
								onClick={(e) => {
									e.stopPropagation();
									if (!chatDisabled) handleToggleConversation();
								}}
								disabled={chatDisabled}
								className={`${TABLET_TAP_TARGET} rounded transition-colors ${
									chatDisabled
										? "text-th-text/20 cursor-not-allowed"
										: "text-th-text/60 hover:text-th-text hover:bg-th-tint/[0.06]"
								}`}
								title={
									showConversation
										? "Switch to terminal"
										: conversationAvailable
											? "Switch to conversation history"
											: "No agent is running"
								}
								aria-label={
									showConversation ? "Switch to Terminal" : "Switch to Chat"
								}
							>
								{showConversation ? (
									<TerminalIcon
										className="w-4 h-4"
									/>
								) : (
									<MessageSquare
										className="w-4 h-4"
									/>
								)}
							</button>
					)}
					{/* Open the matching Remote Control session in the Claude app */}
					{onPane("claude-app") && activeTmuxPane?.bridgeSessionId && (
						<button
							type="button"
							data-testid={actionTestId("claude-app")}
							onClick={(e) => {
								e.stopPropagation();
								const bridgeId = activeTmuxPane.bridgeSessionId;
								if (!bridgeId) return;
								openClaudeAppSession(bridgeId);
							}}
							className={`${TABLET_TAP_TARGET} rounded transition-colors text-violet-300/80 light:text-violet-700 hover:text-violet-200 light:hover:text-violet-800 hover:bg-violet-500/10`}
							title={t("session.openInClaudeApp")}
							aria-label={t("session.openInClaudeApp")}
						>
							<ExternalLink
								className="w-4 h-4"
							/>
						</button>
					)}

					{onPane("zoom") &&
						sessionKey &&
						!showConversation &&
						controlModeContext.zoomPane &&
						visiblePanes(session).length > 1 && (
							<button
								type="button"
								data-testid={actionTestId("zoom")}
								onClick={(e) => {
									e.stopPropagation();
									controlModeContext.zoomPane?.(blockId);
								}}
								className={`p-2.5 transition-colors ${
									controlModeContext.isZoomed
										? "text-blue-400 light:text-blue-700 hover:text-blue-300 light:hover:text-blue-700"
										: "text-th-text/50 hover:text-th-text"
								}`}
								title={controlModeContext.isZoomed ? "Unzoom" : "Zoom"}
							>
								{controlModeContext.isZoomed ? (
									<svg
										aria-hidden="true"
										className="w-5 h-5"
										fill="none"
										stroke="currentColor"
										viewBox="0 0 24 24"
									>
										<path
											strokeLinecap="round"
											strokeLinejoin="round"
											strokeWidth={2}
											d="M9 4H4m0 0v5m0-5l5 5m6-5h5m0 0v5m0-5l-5 5M9 20H4m0 0v-5m0 5l5-5m6 5h5m0 0v-5m0 5l-5-5"
										/>
									</svg>
								) : (
									<svg
										aria-hidden="true"
										className="w-5 h-5"
										fill="none"
										stroke="currentColor"
										viewBox="0 0 24 24"
									>
										<path
											strokeLinecap="round"
											strokeLinejoin="round"
											strokeWidth={2}
											d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"
										/>
									</svg>
								)}
							</button>
						)}
					{/* Close button with confirmation — only shown when there are
              multiple panes on screen (the backend rejects closing the last
              one). Counting every tab's panes would offer to close the only
              pane the reader can see. */}
					{onPane("close-block") && visiblePanes(session).length > 1 && (
						<button
							type="button"
							data-testid={actionTestId("close-block")}
							onClick={(e) => {
								e.stopPropagation();
								if (confirmClose) {
									if (confirmCloseTimerRef.current) {
										clearTimeout(confirmCloseTimerRef.current);
										confirmCloseTimerRef.current = null;
									}
									setConfirmClose(false);
									onClose();
								} else {
									setConfirmClose(true);
									confirmCloseTimerRef.current = setTimeout(() => {
										setConfirmClose(false);
										confirmCloseTimerRef.current = null;
									}, 3000);
								}
							}}
							className={`p-2.5 transition-colors ${
								confirmClose
									? "text-red-400 light:text-red-700 bg-red-900/50 light:bg-red-500/10 rounded"
									: "text-th-text/50 hover:text-red-400 light:hover:text-red-700"
							}`}
							title={confirmClose ? t("pane.confirmClose") : t("common.close")}
						>
							{confirmClose ? (
								<span
									className={`text-xs font-bold whitespace-nowrap`}
								>
									{t("pane.confirmClose")}
								</span>
							) : (
								<svg
									aria-hidden="true"
									className="w-5 h-5"
									fill="none"
									stroke="currentColor"
									viewBox="0 0 24 24"
								>
									<path
										strokeLinecap="round"
										strokeLinejoin="round"
										strokeWidth={2}
										d="M6 18L18 6M6 6l12 12"
									/>
								</svg>
							)}
						</button>
					)}
				</div>
			</div>
			)}

			{/* Terminal, conversation, or session selector */}
			<div className="flex-1 min-h-0">
				{showConversation && !isMobile && sessionTarget && (
					<div className="h-full flex" style={chatTint}>
					{spacesPanel && (
						<nav
							data-onboarding="spaces"
							aria-label={t("spaces.title")}
							className="w-80 lg:w-96 shrink-0 flex flex-col border-r border-th-border bg-th-bg"
						>
							<SpacesMenu peerId={spacesPeerId} onClose={() => setSpacesPanel(false)} closeIcon="collapse" />
						</nav>
					)}
					<div className="relative min-w-0 flex-1" data-onboarding={isMain ? "main-chat" : undefined}>
					{isMain && spacesAvailable && !spacesPanel && (
						<button
							type="button"
							data-onboarding="spaces"
							onClick={() => setSpacesPanel(true)}
							className={`absolute top-1 left-1 z-40 ${isTablet ? TABLET_TAP_TARGET : "p-1.5"} rounded text-cv-text-muted hover:text-cv-text hover:bg-th-tint/[0.06]`}
							aria-label={t("spaces.openMenu")}
							title={t("spaces.openMenu")}
						>
							<Menu className="w-5 h-5" />
						</button>
					)}
					<ChatView
						sessionId={sessionTarget.id}
						cwd={activeTmuxPane?.currentPath ?? session?.currentPath}
						active={isActive}
						title={t("conversation.history")}
						subtitle={session ? sessionTitle(session, t) : undefined}
						agent={activeTmuxPane?.agent}
						agentSessionId={activeTmuxPane?.agentSessionId}
						agentSessionMissing={activeTmuxPane?.agentSessionMissing}
						peerId={sessionTarget.peerId}
						blockId={activeTmuxPane?.blockId}
						working={activeTmuxPane?.indicatorState === "processing"}
						waiting={activeTmuxPane?.indicatorState === "waiting_input"}
						statusSince={activeTmuxPane?.statusSince}
						// Hermes keeps the turn open while its clarify panel waits, so the
						// pane reads `processing` and the question has to be read anyway.
						mayAsk={activeTmuxPane?.agent === "hermes" && activeTmuxPane?.indicatorState === "processing"}
						background={activeTmuxPane?.background}
						insert={controlModeContext.chatInsert?.blockId === blockId ? controlModeContext.chatInsert : null}
						onInsertApplied={controlModeContext.onChatInsertApplied}
					/>
					</div>
					</div>
				)}
				{sessionTarget ? (
					<div className={showConversation && !isMobile ? "hidden" : "h-full"}>
						<TerminalComponent
							key={`${sessionKey}-${session?.instanceId ?? "legacy"}-${reloadKey}-${globalReloadKey}`}
							ref={terminalRef}
							sessionId={sessionTarget.id}
							peerId={sessionTarget.peerId}
							keyboardPane={
								activeTmuxPane
									? {
											blockId: activeTmuxPane.blockId,
											agent: activeTmuxPane.agent,
											cwd: activeTmuxPane.currentPath ?? session?.currentPath,
										}
									: undefined
							}
							// The phone keeps its InputBar and soft keyboard; the other two
							// type into the pane directly or through FloatingKeyboard.
							hideKeyboard={!isMobile}
							// The chat has its own composer, written with the OS keyboard.
							lockInputHidden={isMobile && showConversation}
							overlayContent={
								bottomBar ? (
									<>
										{paneTabs}
										{bottomBar}
									</>
								) : undefined
							}
							onConnect={handleConnect}
							onDisconnect={handleDisconnect}
							theme={session?.theme}
							controlMode={controlModeContext.getControlConfig(blockId)}
							hideTerminalArea={isMobile && showConversation}
							terminalAreaOverlay={
								isMobile && showConversation ? (
									mobileChat
								) : undefined
							}
						/>
					</div>
				) : (
					!showConversation && (
						<SessionSelector
							sessions={sessions}
							onSelect={(sess) => {
								onSelectSession(makeSessionKey(sess.id, sess.peerId));
							}}
						/>
					)
				)}
			</div>
		</div>
	);
}

interface SessionSelectorProps {
	sessions: ExtendedSession[];
	onSelect: (session: ExtendedSession) => void;
}

function SessionSelector({ sessions, onSelect }: SessionSelectorProps) {
	const { t } = useTranslation();
	return (
		<div className="h-full flex flex-col items-center justify-center bg-th-bg p-4">
			<p className="text-th-text-secondary mb-4">{t("pane.selectSession")}</p>
			<div className="max-h-64 overflow-y-auto w-full max-w-xs space-y-2">
				{sessions.map((session) => (
					<button
						type="button"
						key={session.id}
						onClick={() => onSelect(session)}
						className="w-full text-left px-3 py-2 bg-th-surface hover:bg-th-surface-hover rounded text-th-text text-sm transition-colors"
					>
						<div className="font-medium truncate">{sessionTitle(session, t)}</div>
						{session.currentPath && (
							<div className="text-xs text-th-text-secondary truncate">
								{toHomeShortPath(session.currentPath)}
							</div>
						)}
					</button>
				))}
				{sessions.length === 0 && (
					<p className="text-th-text-muted text-sm text-center">
						{t("session.noSessions")}
					</p>
				)}
			</div>
		</div>
	);
}

interface SplitContainerProps {
	node: Extract<PaneNode, { type: "split" }>;
	activePane: string;
	onFocusPane: (blockId: string) => void;
	onSelectSession: (blockId: string, sessionKey?: string) => void;
	onSessionStateChange: (sessionKey: string, state: SessionState) => void;
	onSplitRatioChange: (
		nodeId: string,
		ratio: number[],
		dividerIndex: number,
	) => void;
	onSplitDragStateChange?: (active: boolean) => void;
	onClosePane: (blockId: string) => void;
	onSplit?: (direction: "horizontal" | "vertical") => void;
	sessions: ExtendedSession[];
	terminalRefs: React.RefObject<Map<string, TerminalRef | null>>;
	variant?: LayoutVariant;
	paneTabs?: React.ReactNode;
	globalReloadKey?: number;
	controlModeContext: ControlModeContext;
}

function SplitContainer({
	node,
	activePane,
	onFocusPane,
	onSelectSession,
	onSessionStateChange,
	onSplitRatioChange,
	onSplitDragStateChange,
	onClosePane,
	onSplit,
	sessions,
	terminalRefs,
	variant = "tablet",
	paneTabs,
	globalReloadKey = 0,
	controlModeContext,
}: SplitContainerProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const [isDragging, setIsDragging] = useState<number | null>(null);
	const draggingRef = useRef<number | null>(null);

	// Always-current node so the drag handlers read the latest ratios without
	// re-subscribing document listeners on every move.
	const nodeRef = useRef(node);
	nodeRef.current = node;

	// Coalesce ratio updates to one per animation frame. A tablet drag fires
	// pointer AND touch events for the same finger, so without this each physical
	// move rebuilt the whole pane tree twice and the divider lagged behind.
	const rafRef = useRef<number | null>(null);
	const pendingRatioRef = useRef<{ ratio: number[]; index: number } | null>(
		null,
	);
	const flushRatio = useCallback(() => {
		const pending = pendingRatioRef.current;
		pendingRatioRef.current = null;
		if (pending)
			onSplitRatioChange(nodeRef.current.id, pending.ratio, pending.index);
	}, [onSplitRatioChange]);
	const scheduleRatioChange = useCallback(
		(ratio: number[], index: number) => {
			pendingRatioRef.current = { ratio, index };
			if (rafRef.current !== null) return;
			rafRef.current = requestAnimationFrame(() => {
				rafRef.current = null;
				flushRatio();
			});
		},
		[flushRatio],
	);
	// Keep the latest drag-state callback in a ref so drag handlers stay stable.
	const dragStateChangeRef = useRef(onSplitDragStateChange);
	dragStateChangeRef.current = onSplitDragStateChange;

	const endDrag = useCallback(() => {
		if (rafRef.current !== null) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		}
		flushRatio(); // land exactly under the finger, not on the last frame
		setIsDragging(null);
		draggingRef.current = null;
		dragStateChangeRef.current?.(false);
	}, [flushRatio]);

	// Shared ratio math for both the pointer and touch drag paths.
	const computeNewRatio = useCallback((clientPos: number): number[] | null => {
		const dragIndex = draggingRef.current;
		if (dragIndex === null || !containerRef.current) return null;
		const currentNode = nodeRef.current;
		const rect = containerRef.current.getBoundingClientRect();
		const containerSize =
			currentNode.direction === "horizontal" ? rect.width : rect.height;
		const offset =
			currentNode.direction === "horizontal" ? rect.left : rect.top;

		const newRatio = [...currentNode.ratio];
		const beforeSum = currentNode.ratio
			.slice(0, dragIndex + 1)
			.reduce((a, b) => a + b, 0);
		const afterSum = currentNode.ratio
			.slice(dragIndex + 1)
			.reduce((a, b) => a + b, 0);
		const position = ((clientPos - offset) / containerSize) * 100;
		const minRatio = 10;
		const newBefore = Math.max(
			minRatio,
			Math.min(beforeSum + afterSum - minRatio, position),
		);
		const diff = newBefore - beforeSum;

		if (
			newRatio[dragIndex] === undefined ||
			newRatio[dragIndex + 1] === undefined
		)
			return null;
		newRatio[dragIndex] = newRatio[dragIndex] + diff;
		newRatio[dragIndex + 1] = newRatio[dragIndex + 1] - diff;
		if (newRatio[dragIndex] < minRatio || newRatio[dragIndex + 1] < minRatio)
			return null;
		return newRatio;
	}, []);

	// Pointer-capture based drag: all pointer events go to the captured element
	const handlePointerDown = useCallback(
		(index: number) => (e: React.PointerEvent) => {
			e.preventDefault();
			e.currentTarget.setPointerCapture(e.pointerId);
			setIsDragging(index);
			draggingRef.current = index;
			dragStateChangeRef.current?.(true);
		},
		[],
	);

	const handlePointerMove = useCallback(
		(e: React.PointerEvent) => {
			const dragIndex = draggingRef.current;
			if (dragIndex === null) return;
			e.preventDefault();
			const currentNode = nodeRef.current;
			const clientPos =
				currentNode.direction === "horizontal" ? e.clientX : e.clientY;
			const ratio = computeNewRatio(clientPos);
			if (ratio) scheduleRatioChange(ratio, dragIndex);
		},
		[computeNewRatio, scheduleRatioChange],
	);

	const handlePointerUp = useCallback(
		(e: React.PointerEvent) => {
			if (draggingRef.current === null) return;
			e.currentTarget.releasePointerCapture(e.pointerId);
			endDrag();
		},
		[endDrag],
	);

	// Touch fallback for devices that don't support pointer capture well
	const handleTouchStart = useCallback(
		(index: number) => () => {
			// No preventDefault: React registers `touchstart` passively, so it is
			// ignored and only produces a console violation. The `touchAction:
			// "none"` on this element is what keeps the drag from scrolling.
			setIsDragging(index);
			draggingRef.current = index;
			dragStateChangeRef.current?.(true);
		},
		[],
	);

	useEffect(() => {
		if (draggingRef.current === null) return;

		const handleTouchMove = (e: TouchEvent) => {
			e.preventDefault();
			const dragIndex = draggingRef.current;
			if (dragIndex === null) return;
			const touch = e.touches[0];
			if (!touch) return;
			const currentNode = nodeRef.current;
			const clientPos =
				currentNode.direction === "horizontal" ? touch.clientX : touch.clientY;
			const ratio = computeNewRatio(clientPos);
			if (ratio) scheduleRatioChange(ratio, dragIndex);
		};

		document.addEventListener("touchmove", handleTouchMove, { passive: false });
		document.addEventListener("touchend", endDrag);

		return () => {
			document.removeEventListener("touchmove", handleTouchMove);
			document.removeEventListener("touchend", endDrag);
		};
	}, [isDragging, computeNewRatio, scheduleRatioChange, endDrag]);

	// Cancel any pending frame if the divider unmounts mid-drag.
	useEffect(
		() => () => {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
		},
		[],
	);

	const isHorizontal = node.direction === "horizontal";

	// Sized for a finger.
	const dividerSize = 8;

	// Build elements array with panes and dividers interleaved
	const elements: React.ReactNode[] = [];
	node.children.forEach((child, index) => {
		// Child pane
		elements.push(
			<div
				key={child.id}
				style={{
					[isHorizontal ? "width" : "height"]:
						`calc(${node.ratio[index]}% - ${index < node.children.length - 1 ? dividerSize / 2 : 0}px)`,
					[isHorizontal ? "height" : "width"]: "100%",
				}}
				className="flex-shrink-0 overflow-hidden"
			>
				<PaneContainer
					node={child}
					activePane={activePane}
					onFocusPane={onFocusPane}
					onSelectSession={onSelectSession}
					onSessionStateChange={onSessionStateChange}
					onSplitRatioChange={onSplitRatioChange}
					onSplitDragStateChange={onSplitDragStateChange}
					onClosePane={onClosePane}
					onSplit={onSplit}
					sessions={sessions}
					terminalRefs={terminalRefs}
					variant={variant}
					paneTabs={paneTabs}
					globalReloadKey={globalReloadKey}
					controlModeContext={controlModeContext}
				/>
			</div>,
		);

		// Divider (not after last child)
		if (index < node.children.length - 1) {
			elements.push(
				<div
					key={`divider-${child.id}`}
					style={{
						[isHorizontal ? "width" : "height"]: `${dividerSize}px`,
						position: "relative",
					}}
					className={`
            ${isHorizontal ? "h-full cursor-col-resize" : "w-full cursor-row-resize"}
            flex items-center justify-center bg-th-surface-hover hover:bg-blue-500/50 transition-colors flex-shrink-0 z-10
            ${isDragging === index ? "bg-blue-500/70" : ""}
          `}
				>
					{/* Expanded touch/click target for easier dragging */}
					<div
						onPointerDown={handlePointerDown(index)}
						onPointerMove={handlePointerMove}
						onPointerUp={handlePointerUp}
						onTouchStart={handleTouchStart(index)}
						style={{
							position: "absolute",
							[isHorizontal ? "left" : "top"]: "-16px",
							[isHorizontal ? "right" : "bottom"]: "-16px",
							[isHorizontal ? "top" : "left"]: "0",
							[isHorizontal ? "bottom" : "right"]: "0",
							touchAction: "none",
							zIndex: 20,
						}}
						className={isHorizontal ? "cursor-col-resize" : "cursor-row-resize"}
					/>
					<div
						className={`
            ${isHorizontal ? "w-0.5 h-8" : "h-0.5 w-8"}
            bg-th-text-muted rounded-full pointer-events-none
          `}
					/>
				</div>,
			);
		}
	});

	return (
		<div
			ref={containerRef}
			className={`h-full w-full flex select-none ${isHorizontal ? "flex-row" : "flex-col"}`}
		>
			{elements}
		</div>
	);
}
