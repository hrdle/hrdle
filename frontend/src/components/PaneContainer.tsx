/** biome-ignore-all lint/correctness/useExhaustiveDependencies: depends on refs and setters that React guarantees stable; adding them would cause unintended re-runs */
/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { ChevronLeft, Menu, MoreVertical } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { actionTestId, type LayoutVariant } from "../actions/sessionActions";
import { storageKey } from "../utils/app-storage";
import {
	type AgentProvider,
	type IndicatorState,
	type BlockInfo,
	type PaneFit,
	samePeerId,
	type SessionState,
	type SessionTheme,
} from "../../../shared/types";
import { makeSessionKey, parseSessionKey } from "../utils/sessionKey";
import { toHomeShortPath } from "../utils/path";
import { ChatView } from "./chat/ChatView";
import { IconButton } from "./ui/IconButton";
import { Segmented } from "./ui/Segmented";
import { useServerReachable } from "../hooks/usePeers";
import { useSpacesAvailable } from "../hooks/useMainSettings";
import { remotePeerId, requestOpenSpaces } from "../utils/spaces";
import { SpacesMenu } from "./spaces/SpacesOverlay";
import { useMarkMainChat } from "../utils/main-chat-presence";
import type { ControlModeConfig, DockedKeyboardControl } from "./Terminal";
import { TerminalComponent, type TerminalRef } from "./Terminal";
import { PartBoundary, TerminalBoundary } from "./TerminalBoundary";
import { soleVisiblePane } from "../utils/panes";
import { useChatTint } from "../hooks/useChatTint";
import { useFirstView } from "../utils/first-view";
import { sessionTitle } from "../utils/main-session";
import { boardGroupOf, boardGroupOfPane } from "../../../shared/board-groups";
import { Lamp } from "./Lamp";
import { chatClearance, type Insets } from "../utils/keyboard-clearance";
import type { Box } from "../utils/keyboard-cover";
import { PaneRail } from "./pane/PaneRail";
import { SNAP_FRACTIONS, snapToFractions } from "../utils/divider-snap";
import { childLengthsCss, SEAM_PX, type SplitDirection } from "../utils/pane-boxes";

const SPACES_PANEL_KEY = storageKey("main-spaces-panel");

/** Chat or terminal for a pane, as last chosen there, else `chatFirst`. */
function readConversationMode(key: string | null, chatFirst: boolean, legacyKey?: string): boolean {
	if (!key) return false;
	try {
		const stored = localStorage.getItem(key) ?? (legacyKey ? localStorage.getItem(legacyKey) : null);
		return stored === null ? chatFirst : stored === "1";
	} catch {
		return false;
	}
}

/**
 * Migration: the key used to name the session too. Moves what is under that
 * name to the key read now. Delete a week after 0.5.0 is released,
 * with `legacyKey` above.
 */
function moveConversationMode(key: string, legacyKey: string): void {
	try {
		const old = localStorage.getItem(legacyKey);
		if (old === null) return;
		if (localStorage.getItem(key) === null) localStorage.setItem(key, old);
		localStorage.removeItem(legacyKey);
	} catch {
		/* ignore */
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
			/** Each child's part of the split, as the server counts it: in cells, the separators inside a child included. */
			ratio: number[];
			/** The cells the ratio was taken from, the split's own separators included. */
			cells?: number;
			/** The server's share of the first child, which it rounds those cells from. Absent once the divider moves here. */
			share?: number;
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

/** Where a divider is held: pixels from the start of its split, `length` long. */
export interface DividerMove {
	pos: number;
	length: number;
	direction: SplitDirection;
}

// Control mode context passed through the pane tree
export interface ChatInsert {
	blockId: string;
	text: string;
	id: number;
}

export interface ControlModeContext {
	getControlConfig: (blockId: string) => ControlModeConfig | undefined;
	zoomPane?: (blockId: string) => void;
	onCopyPrompt?: (text: string) => void;
	/** A phone held sideways: its keyboard is the layout's, over the panes. */
	dockedKeyboard?: DockedKeyboardControl;
	onShowSessions?: () => void;
	/** The list sessions are picked from covers the panes: coming back opens a pane anew. */
	sessionListShown?: boolean;
	/** A pane owns whether it is showing its transcript, because that survives
	 *  the pane being remounted and the layout is not the thing being switched.
	 *  These two let the layout read that state and ask for it: the phone's file
	 *  browser has a chat button, and its back gesture ("back") leaves the
	 *  transcript for wherever this pane is left to. */
	chatRequest?: { blockId: string; open: boolean | "back"; requestId: number } | null;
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
	/** A pane's size in cells as the server last laid it out. */
	paneSize?: (blockId: string) => { cols: number; rows: number } | undefined;
	/** The part of a pane the tablet's keyboard leaves it, where it covers one. */
	paneFit?: (blockId: string) => PaneFit | undefined;
	/** Where the keyboard is drawn over the panes, for a chat to keep clear of. */
	keyboardBox?: Box | null;
}

/** True inside the two sides of a divider being dragged. */
const PaneSizingContext = createContext(false);

interface PaneContainerProps {
	node: PaneNode;
	activePane: string;
	onFocusPane: (blockId: string) => void;
	onSelectSession: (blockId: string, sessionKey?: string) => void;
	onSessionStateChange: (sessionKey: string, state: SessionState) => void;
	// dividerIndex = which divider moved (between children[i] and children[i+1]);
	// parents use it for boundary-style renormalization of nested splits.
	onSplitRatioChange: (nodeId: string, dividerIndex: number, move: DividerMove) => void;
	// Fires when a divider drag physically starts (pointer/touch down) and
	// ends (release). Lets the parent defer server layout application mid-drag.
	onSplitDragStateChange?: (active: boolean) => void;
	sessions: ExtendedSession[];
	terminalRefs: React.RefObject<Map<string, TerminalRef | null>>;
	variant?: LayoutVariant;
	/** The phone's block tabs, drawn under its header by the pane on screen.
	 *  See `mobilePaneTabs` in DesktopLayout. */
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
	sessions,
	terminalRefs,
	globalReloadKey = 0,
	variant = "tablet",
	paneTabs,
	controlModeContext,
}: TerminalPaneProps) {
	const { t } = useTranslation();
	const serverDown = useServerReachable() === false;
	const isTablet = variant === "tablet";
	const isMobile = variant === "mobile";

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
	const listedPane =
		session?.blocks?.find((p) => p.blockId === controlledPaneId) ??
		session?.blocks?.find((p) => p.isActive) ??
		soleVisiblePane(session);
	// A list that names a session without its blocks says nothing about them:
	// what was last known stands, or the pane would leave its chat until the
	// next one.
	const knownPaneRef = useRef<{ sessionKey: string | null; pane: typeof listedPane } | null>(null);
	if (session?.blocks) knownPaneRef.current = { sessionKey, pane: listedPane };
	const activeTmuxPane =
		listedPane ??
		(session && !session.blocks && knownPaneRef.current?.sessionKey === sessionKey
			? knownPaneRef.current.pane
			: undefined);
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
	// The main opens on its chat until someone chooses the terminal there, and
	// every other agent's pane on what the device's setting says, so a choice is
	// stored either way rather than only when it is "chat".
	const isMain = !!session?.main;
	const conversationAvailable = !!activeTmuxPane?.agent;
	const firstView = useFirstView();
	const chatFirst = isMain || (firstView === "chat" && conversationAvailable);
	const [showConversation, setShowConversationState] = useState<boolean>(() =>
		readConversationMode(conversationModeKey, chatFirst, legacyModeKey),
	);
	// Ahead of the effect that reads the key for the pane now on screen.
	useEffect(() => {
		if (conversationModeKey && legacyModeKey) moveConversationMode(conversationModeKey, legacyModeKey);
	}, [conversationModeKey, legacyModeKey]);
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
	// Going back is no choice of the terminal: recorded as one, a single press
	// would undo the setting for this pane. Where the chat is what the pane
	// opens on, there is only the session list to go back to.
	const { onShowSessions } = controlModeContext;
	const goBackFromChat = useCallback(() => {
		if (chatFirst) {
			onShowSessions?.();
			return;
		}
		setShowConversationState(false);
		try {
			if (conversationModeKey) localStorage.removeItem(conversationModeKey);
		} catch {
			/* ignore */
		}
	}, [chatFirst, onShowSessions, conversationModeKey]);
	const paneSize = controlModeContext.paneSize?.(blockId);
	// A pane the keyboard leaves only part of takes its strip along to that
	// part (down over the space left empty above it, or in from a side), so the
	// strip is not under the keyboard.
	const fit = controlModeContext.paneFit?.(blockId);
	const [railShift, setRailShift] = useState<{ top: number; left: number; right: number } | null>(null);
	useLayoutEffect(() => {
		if (!fit || fit.side === "top") {
			setRailShift(null);
			return;
		}
		let frame = 0;
		let tries = 0;
		const measure = () => {
			const box = terminalRef.current?.getGridBox();
			const cell = terminalRef.current?.getCellDimensions();
			// A terminal just mounted has no cells to measure until it has drawn.
			if (!box || !cell) {
				cancelAnimationFrame(frame);
				if (++tries < 30) frame = requestAnimationFrame(measure);
				return;
			}
			const spareY = Math.max(0, Math.floor(box.bottom - box.top - fit.rows * cell.height));
			const spareX = Math.max(0, Math.ceil(box.right - box.left - fit.cols * cell.width));
			// From the pane's edge, which the strip spans, not the grid's padded box.
			const pane = containerRef.current?.getBoundingClientRect();
			const next = {
				top: fit.side === "bottom" ? spareY : 0,
				left: fit.side === "right" ? spareX + Math.round(pane ? box.left - pane.left : 0) : 0,
				right: fit.side === "left" ? spareX + Math.round(pane ? pane.right - box.right : 0) : 0,
			};
			setRailShift((prev) =>
				prev && prev.top === next.top && prev.left === next.left && prev.right === next.right ? prev : next,
			);
		};
		measure();
		// The pane's box can change height with its fit unchanged (the window
		// settling at load), and the spare room with it.
		const pane = containerRef.current;
		const observer = pane ? new ResizeObserver(() => measure()) : null;
		if (pane) observer?.observe(pane);
		return () => {
			cancelAnimationFrame(frame);
			observer?.disconnect();
		};
	}, [fit?.side, fit?.rows, fit?.cols]);
	// A chat is drawn over its pane's whole box, so a keyboard over the pane
	// would cover it: it keeps to the part the server left the pane's terminal.
	const chatAreaRef = useRef<HTMLDivElement>(null);
	const keyboardBox = controlModeContext.keyboardBox;
	const [chatClear, setChatClear] = useState<Insets | null>(null);
	useLayoutEffect(() => {
		const area = chatAreaRef.current;
		if (!showConversation || !keyboardBox || !area) {
			setChatClear(null);
			return;
		}
		const measure = () => {
			const r = area.getBoundingClientRect();
			const pane = containerRef.current?.getBoundingClientRect();
			// The strip a tablet draws above the area moves with the chat; a phone's header stays.
			const head = !isMobile && pane ? Math.max(0, r.top - pane.top) : 0;
			const next = chatClearance(r, keyboardBox, head);
			setChatClear((prev) =>
				prev && next && prev.top === next.top && prev.right === next.right && prev.bottom === next.bottom && prev.left === next.left
					? prev
					: next,
			);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(area);
		return () => observer.disconnect();
	}, [showConversation, keyboardBox, isMobile]);
	const stripShift = showConversation && chatClear ? { top: chatClear.top, left: chatClear.left, right: chatClear.right } : railShift;
	// While a divider beside this pane is dragged, `paneSize` is the size it
	// will have once released, worked out the way the server will.
	const sizing = useContext(PaneSizingContext);
	const sizingChip = sizing && !showConversation ? paneSize : undefined;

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

	// Whether the terminal is being used, since the pane was opened: something
	// was typed, or the person put the focus there (a PC's terminal takes it by
	// itself).
	const typedRef = useRef(false);
	const pressedRef = useRef(false);
	const terminalBoxRef = useRef<HTMLDivElement>(null);
	const markTyped = useCallback(() => {
		typedRef.current = true;
	}, []);

	// What the pane opens on, read when another pane comes on screen or an agent
	// comes or goes. Without an agent it is the terminal: only what is on screen
	// falls back, and the saved choice stays, because a list built while the
	// agents could not be read carries none on any pane. An agent whose session
	// id is not reported still gets the chat view, which says why it cannot show
	// the conversation.
	//
	// An agent starting under someone typing leaves the terminal up until the
	// pane is opened again: the next keys are meant for it (a folder to trust),
	// and the chat would leave them nowhere.
	const { sessionListShown } = controlModeContext;
	const shownRef = useRef({ key: conversationModeKey, available: conversationAvailable });
	const heldRef = useRef(false);
	useEffect(() => {
		const shown = shownRef.current;
		const opened = shown.key !== conversationModeKey;
		const started = !shown.available && conversationAvailable;
		shownRef.current = { key: conversationModeKey, available: conversationAvailable };
		if (opened || sessionListShown) {
			typedRef.current = false;
			pressedRef.current = false;
		} else if (started) {
			heldRef.current =
				typedRef.current ||
				(pressedRef.current && !!terminalBoxRef.current?.contains(document.activeElement));
			if (heldRef.current) return;
		} else if (heldRef.current && conversationAvailable) {
			return;
		}
		heldRef.current = false;
		setShowConversationState(
			conversationAvailable && readConversationMode(conversationModeKey, chatFirst),
		);
	}, [conversationAvailable, conversationModeKey, chatFirst, sessionListShown]);

	const { chatRequest, onChatOpenChange } = controlModeContext;
	// A request is for the pane on screen when it was made. Pane ids repeat
	// across workspaces (`%1` is in most of them), so one replayed on mount
	// would set the mode of whichever session is switched to next.
	const appliedChatRequestRef = useRef(chatRequest?.requestId ?? 0);
	useEffect(() => {
		if (!chatRequest || chatRequest.requestId === appliedChatRequestRef.current)
			return;
		appliedChatRequestRef.current = chatRequest.requestId;
		if (chatRequest.blockId !== blockId) return;
		if (chatRequest.open === "back") goBackFromChat();
		else setShowConversation(chatRequest.open);
	}, [chatRequest, blockId, setShowConversation, goBackFromChat]);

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

	// What comes down from the top of a phone's screen (the move toast, the
	// update prompt) starts under the header and the tabs, whose height
	// depends on the text size and on whether there are tabs at all.
	const phoneTopRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = phoneTopRef.current;
		if (!isMobile || !isActive || !el) return;
		const root = document.documentElement;
		const place = () => {
			const top = el.closest("#root")?.getBoundingClientRect().top ?? 0;
			root.style.setProperty("--phone-chrome-bottom", `${Math.max(0, Math.round(el.getBoundingClientRect().bottom - top))}px`);
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(el);
		return () => {
			observer.disconnect();
			root.style.removeProperty("--phone-chrome-bottom");
		};
	}, [isMobile, isActive]);

	// The phone's header: where it is (back to the list, the session, its state)
	// at the top, what to do with it (typing) left to the thumb at the bottom.
	// The state is the pane's on screen, as its tab says; while its chat is being
	// read, its own "unseen" is not news.
	const shownState = activeTmuxPane ? boardGroupOfPane(activeTmuxPane) : session ? boardGroupOf(session) : "idle";
	const mobileState = showConversation && shownState === "unseen" ? "idle" : shownState;
	const mobileHeader = isMobile ? (
		<div className="flex min-h-[52px] shrink-0 items-center gap-1 border-b border-th-border bg-th-bg px-1.5">
			<IconButton
				data-onboarding="session-list"
				label={t("pane.backToSessions")}
				icon={<ChevronLeft />}
				onClick={() => controlModeContext.onShowSessions?.()}
			/>
			{/* The main's spaces open from its corner, as a chat app's list does. */}
			{isMain && spacesAvailable && (
				<IconButton
					data-onboarding="spaces"
					label={t("spaces.openMenu")}
					icon={<Menu />}
					onClick={() => requestOpenSpaces(undefined, spacesPeerId)}
				/>
			)}
			<Lamp variant="single" state={mobileState} still={serverDown} />
			<div className="min-w-0 flex-1 pl-1">
				<div className="truncate text-title font-semibold leading-tight text-th-text">
					{session ? sessionTitle(session, t) : "-"}
				</div>
				{/* The state in words: in Mono a lone lamp is told only by how bright it is. */}
				<div className="truncate text-caption leading-tight text-th-text-muted">
					{[t(`board.${mobileState}`), session?.currentPath && toHomeShortPath(session.currentPath)]
						.filter(Boolean)
						.join(" · ")}
				</div>
			</div>
			{conversationAvailable && (
				<span data-testid={actionTestId("chat")} data-onboarding="conversation" className="shrink-0">
					<Segmented
						label={t("pane.view")}
						value={showConversation ? "chat" : "terminal"}
						options={[
							{ value: "chat", label: t("pane.chat") },
							{ value: "terminal", label: t("pane.terminalShort") },
						]}
						onChange={(v) => setShowConversation(v === "chat")}
					/>
				</span>
			)}
			{controlModeContext.onBlockMenu && (
				<IconButton
					data-testid={actionTestId("block-menu")}
					data-onboarding="phone-menu"
					label={t("action.blockMenu")}
					icon={<MoreVertical />}
					onClick={() => controlModeContext.onBlockMenu?.(activeTmuxPane?.blockId ?? blockId)}
				/>
			)}
		</div>
	) : null;

	// The transcript in place of the terminal; the phone's header above it says
	// which session is being read and what its agent is doing.
	const mobileChat =
		isMobile && sessionTarget && conversationAvailable ? (
			<div
				className="absolute inset-0 flex flex-col bg-cv-bg"
				style={{ ...chatTint, ...(chatClear ?? {}) }} data-keyboard-below={!!chatClear?.bottom || undefined}
				data-onboarding={isMain ? "main-chat" : undefined}>
				<div className="flex-1 min-h-0">
					<PartBoundary message="conversation.failed" of={activeTmuxPane?.blockId}>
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
							beforeFirstPrompt={activeTmuxPane?.beforeFirstPrompt}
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
					</PartBoundary>
				</div>
			</div>
		) : null;

	return (
		<div
			ref={containerRef}
			data-block-id={blockId}
			className="h-full flex flex-col bg-th-bg relative select-none"
			onMouseDown={onFocus}
		>
			{/* A phone's header and its block tabs; elsewhere the pane's header is
			    one 18px strip, and the selected pane's controls on a tablet are
			    the app header's. */}
			{isMobile && (
				<div ref={phoneTopRef} data-keep-clear="header" className="shrink-0">
					{mobileHeader}
					{paneTabs}
				</div>
			)}
			{!isMobile && (
				<div
					// Above the grid only when moved down over the room left empty above
					// it; moved in from a side it overlaps nothing, and raised it would
					// take the divider above it from the finger.
					className={stripShift?.top ? "relative z-10 shrink-0" : "shrink-0"}
					style={
						stripShift
							? {
									transform: `translateY(${stripShift.top}px)`,
									marginLeft: stripShift.left,
									marginRight: stripShift.right,
								}
							: undefined
					}
				>
				<PaneRail
					blocks={session?.blocks}
					block={activeTmuxPane}
					active={isActive}
					right={
						showConversation
							? t("pane.chat")
							: paneSize
								? `${paneSize.cols}×${paneSize.rows}`
								: undefined
					}
					onGripPress={
						session && !isMain && activeTmuxPane && controlModeContext.onGripPress
							? (e) => controlModeContext.onGripPress?.(e, activeTmuxPane.blockId)
							: undefined
					}
				/>
				</div>
			)}

			{/* Terminal, conversation, or session selector */}
			<div ref={chatAreaRef} className="relative flex-1 min-h-0">
				{sizingChip && (
					<div className="pointer-events-none absolute inset-0 z-30 grid place-items-center">
						<span className="instrument rounded-control border border-th-border bg-th-bg/85 px-3.5 py-2 font-mono text-heading font-medium text-th-text">
							{sizingChip.cols} × {sizingChip.rows}
						</span>
					</div>
				)}
				{showConversation && !isMobile && sessionTarget && (
					<div className="absolute inset-0 flex" style={{ ...chatTint, ...(chatClear ?? {}) }} data-keyboard-below={!!chatClear?.bottom || undefined}>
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
					<PartBoundary message="conversation.failed" of={activeTmuxPane?.blockId}>
						<ChatView
							sessionId={sessionTarget.id}
							cwd={activeTmuxPane?.currentPath ?? session?.currentPath}
							active={isActive}
							title={t("conversation.history")}
							subtitle={session ? sessionTitle(session, t) : undefined}
							agent={activeTmuxPane?.agent}
							agentSessionId={activeTmuxPane?.agentSessionId}
							agentSessionMissing={activeTmuxPane?.agentSessionMissing}
							beforeFirstPrompt={activeTmuxPane?.beforeFirstPrompt}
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
					</PartBoundary>
					</div>
					</div>
				)}
				{sessionTarget ? (
					<div
						ref={terminalBoxRef}
						className={showConversation && !isMobile ? "hidden" : "h-full"}
						onPointerDownCapture={() => {
							pressedRef.current = true;
						}}
					>
						<TerminalBoundary
							key={`${sessionKey}-${session?.instanceId ?? "legacy"}-${globalReloadKey}`}
						>
							<TerminalComponent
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
								// type into the pane directly or through the tablet keyboard.
								hideKeyboard={!isMobile}
								dockedKeyboard={isMobile ? controlModeContext.dockedKeyboard : undefined}
								// The chat has its own composer, with a keyboard of its own.
								lockInputHidden={isMobile && showConversation}
								onTyped={markTyped}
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
						</TerminalBoundary>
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
	onSplitRatioChange: (nodeId: string, dividerIndex: number, move: DividerMove) => void;
	onSplitDragStateChange?: (active: boolean) => void;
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
	sessions,
	terminalRefs,
	variant = "tablet",
	paneTabs,
	globalReloadKey = 0,
	controlModeContext,
}: SplitContainerProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	// A divider further out being dragged resizes everything in here too.
	const outerSizing = useContext(PaneSizingContext);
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
	const pendingMoveRef = useRef<{ index: number; move: DividerMove } | null>(null);
	const flushMove = useCallback(() => {
		const pending = pendingMoveRef.current;
		pendingMoveRef.current = null;
		if (pending) onSplitRatioChange(nodeRef.current.id, pending.index, pending.move);
	}, [onSplitRatioChange]);
	const scheduleMove = useCallback(
		(index: number, move: DividerMove) => {
			pendingMoveRef.current = { index, move };
			if (rafRef.current !== null) return;
			rafRef.current = requestAnimationFrame(() => {
				rafRef.current = null;
				flushMove();
			});
		},
		[flushMove],
	);
	// Keep the latest drag-state callback in a ref so drag handlers stay stable.
	const dragStateChangeRef = useRef(onSplitDragStateChange);
	dragStateChangeRef.current = onSplitDragStateChange;

	// The divider follows the finger, pulled onto a third, a half or two thirds
	// when it comes close.
	const moveTo = useCallback(
		(clientPos: number) => {
			const dragIndex = draggingRef.current;
			const rect = containerRef.current?.getBoundingClientRect();
			if (dragIndex === null || !rect) return;
			const { direction } = nodeRef.current;
			const horizontal = direction === "horizontal";
			const length = horizontal ? rect.width : rect.height;
			const pos = snapToFractions(clientPos - (horizontal ? rect.left : rect.top), length);
			scheduleMove(dragIndex, { pos, length, direction });
		},
		[scheduleMove],
	);

	const endDrag = useCallback(() => {
		if (rafRef.current !== null) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		}
		// Land exactly under the finger, not on the last frame. The release
		// then rounds the ratios to whole cells (`handleSplitDragStateChange`).
		flushMove();
		setIsDragging(null);
		draggingRef.current = null;
		dragStateChangeRef.current?.(false);
	}, [flushMove]);

	const beginDrag = useCallback((index: number) => {
		setIsDragging(index);
		draggingRef.current = index;
		dragStateChangeRef.current?.(true);
	}, []);

	// Pointer-capture based drag: all pointer events go to the captured element
	const handlePointerDown = useCallback(
		(index: number) => (e: React.PointerEvent) => {
			e.preventDefault();
			e.stopPropagation();
			e.currentTarget.setPointerCapture(e.pointerId);
			beginDrag(index);
		},
		[beginDrag],
	);

	const handlePointerMove = useCallback(
		(e: React.PointerEvent) => {
			if (draggingRef.current === null) return;
			e.preventDefault();
			moveTo(nodeRef.current.direction === "horizontal" ? e.clientX : e.clientY);
		},
		[moveTo],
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
			if (draggingRef.current === index) return;
			beginDrag(index);
		},
		[beginDrag],
	);

	useEffect(() => {
		if (draggingRef.current === null) return;

		const handleTouchMove = (e: TouchEvent) => {
			e.preventDefault();
			const touch = e.touches[0];
			if (!touch || draggingRef.current === null) return;
			moveTo(nodeRef.current.direction === "horizontal" ? touch.clientX : touch.clientY);
		};
		const handleTouchEnd = () => {
			if (draggingRef.current !== null) endDrag();
		};

		document.addEventListener("touchmove", handleTouchMove, { passive: false });
		document.addEventListener("touchend", handleTouchEnd);

		return () => {
			document.removeEventListener("touchmove", handleTouchMove);
			document.removeEventListener("touchend", handleTouchEnd);
		};
	}, [isDragging, moveTo, endDrag]);

	// Cancel any pending frame if the divider unmounts mid-drag.
	useEffect(
		() => () => {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
		},
		[],
	);

	const isHorizontal = node.direction === "horizontal";
	const count = node.children.length;
	const lengths = childLengthsCss(node);
	// The seam is a hairline; what a finger finds is the band around it.
	const HIT_PX = 24;
	// Under a stacked divider sits the lower pane's strip, which is how that
	// pane is picked up; the band reaches mostly into the pane above, whose
	// bottom row is the least likely place for a tap.
	const HIT_BELOW_PX = 4;

	// Build elements array with panes and dividers interleaved
	const elements: React.ReactNode[] = [];
	node.children.forEach((child, index) => {
		const beside =
			outerSizing ||
			(isDragging !== null && (index === isDragging || index === isDragging + 1));
		elements.push(
			<div
				key={child.id}
				style={{
					[isHorizontal ? "width" : "height"]: lengths[index],
					[isHorizontal ? "height" : "width"]: "100%",
				}}
				className="flex-shrink-0 overflow-hidden"
			>
				<PaneSizingContext.Provider value={beside}>
					<PaneContainer
						node={child}
						activePane={activePane}
						onFocusPane={onFocusPane}
						onSelectSession={onSelectSession}
						onSessionStateChange={onSessionStateChange}
						onSplitRatioChange={onSplitRatioChange}
						onSplitDragStateChange={onSplitDragStateChange}
						sessions={sessions}
						terminalRefs={terminalRefs}
						variant={variant}
						paneTabs={paneTabs}
						globalReloadKey={globalReloadKey}
						controlModeContext={controlModeContext}
					/>
				</PaneSizingContext.Provider>
			</div>,
		);

		if (index < count - 1) {
			const dragging = isDragging === index;
			elements.push(
				<div
					key={`divider-${child.id}`}
					data-divider
					style={{ [isHorizontal ? "width" : "height"]: `${SEAM_PX}px` }}
					className={`relative z-10 flex-shrink-0 ${isHorizontal ? "h-full" : "w-full"} ${
						dragging ? "bg-th-text" : "bg-th-border"
					}`}
				>
					<div
						onPointerDown={handlePointerDown(index)}
						onPointerMove={handlePointerMove}
						onPointerUp={handlePointerUp}
						onPointerCancel={handlePointerUp}
						onTouchStart={handleTouchStart(index)}
						style={{
							position: "absolute",
							[isHorizontal ? "left" : "top"]: isHorizontal
								? `${(SEAM_PX - HIT_PX) / 2}px`
								: `${SEAM_PX + HIT_BELOW_PX - HIT_PX}px`,
							[isHorizontal ? "width" : "height"]: `${HIT_PX}px`,
							[isHorizontal ? "top" : "left"]: 0,
							[isHorizontal ? "bottom" : "right"]: 0,
							touchAction: "none",
							zIndex: 20,
						}}
						className={isHorizontal ? "grid cursor-col-resize place-items-center" : "cursor-row-resize"}
					>
						<span
							aria-hidden="true"
							style={
								isHorizontal
									? undefined
									: { position: "absolute", left: "50%", top: HIT_PX - HIT_BELOW_PX - 2, marginLeft: -15 }
							}
							className={`block rounded-full ${isHorizontal ? "h-[30px] w-[3px]" : "h-[3px] w-[30px]"} ${
								dragging ? "bg-th-text" : "bg-th-text-faint opacity-70"
							}`}
						/>
					</div>
				</div>,
			);
		}
	});

	return (
		<div
			ref={containerRef}
			className={`relative h-full w-full flex select-none ${isHorizontal ? "flex-row" : "flex-col"}`}
		>
			{elements}
			{/* Where the divider snaps to, shown while one is held. */}
			{isDragging !== null &&
				SNAP_FRACTIONS.map((f) => (
					<span
						key={f}
						aria-hidden="true"
						className="pointer-events-none absolute z-30 bg-th-text-muted"
						style={
							isHorizontal
								? { left: `${f * 100}%`, top: 0, width: 1, height: 6 }
								: { top: `${f * 100}%`, left: 0, height: 1, width: 6 }
						}
					/>
				))}
		</div>
	);
}
