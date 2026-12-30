/** biome-ignore-all lint/correctness/useExhaustiveDependencies: depends on refs and setters that React guarantees stable; adding them would cause unintended re-runs */
import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type ExtendedSessionResponse, LOCAL_PEER_ID, samePeerId, type PaneCover, type PaneFit, type SessionState, type TmuxLayoutNode } from "../../../shared/types";
import type { LayoutVariant } from "../actions/sessionActions";
import { useMultiplexedTerminal } from "../hooks/useMultiplexedTerminal";
import { usePhoneLandscape } from "../hooks/usePhoneLandscape";
import { showPanes } from "../services/mux-connection";
import { usePeerConnection } from "../hooks/usePeerConnection";
import { SessionActionBar } from "./SessionActionBar";
import { nukeClientCache } from "../utils/nuke-cache";
import { fileViewerKey, shouldFollowSessionDir } from "../utils/file-viewer-follow";
import { makeSessionKey, parseSessionKey, sessionKeyOf } from "../utils/sessionKey";
import { usePeers, useServerReachable } from "../hooks/usePeers";
import { updateCachedSessionsByHookEvent, useWorkspaces } from "../hooks/useWorkspaces";
import { fireHookNotification } from "../utils/hookNotification";
import { imagePastePayload } from "../utils/terminal-paste";
import { chooseSession, isLatestChoice } from "../utils/session-choice";
import { showToast } from "../utils/toast";
import { uploadImage } from "../utils/upload-image";
import { displayedPaneRoot, findPaneById } from "../utils/pane-display";
import { soleVisiblePane, visiblePanes } from "../utils/panes";
import { PaneViewportStore } from "../utils/pane-viewport-store";
import { MobileDashboard } from "./dashboard/MobileDashboard";
import { DashboardPanel } from "./DashboardPanel";
import { TabletKeyboard, type TabletKeyboardRef } from "./TabletKeyboard";
import { PartBoundary } from "./TerminalBoundary";
import { coverFit, coverLayout, sameCover } from "../../../shared/pane-cover";
import { useKeyboardSize, useKeyboardSpot } from "../keyboard/placement";
import { countPutAway } from "../keyboard/put-away";
import { useDashboardSide } from "../utils/dashboard-side";
import { besideCover, boxesOver, coverFromBoxes, coverStillHolds, type PaneBoxCells } from "../utils/keyboard-cover";
import { FileViewer } from "./files/FileViewer";
import {
	type ChatInsert,
	type ControlModeContext,
	type DividerMove,
	PaneContainer,
	type PaneNode,
} from "./PaneContainer";
import { SessionModal } from "./SessionModal";
import type { ControlModeConfig, TerminalRef } from "./Terminal";
import { MoveStage } from "./move/MoveStage";
import { WindowTabs } from "./move/WindowTabs";
import {
	closeMoveUi,
	commitMove,
	getMoveUi,
	onMoved,
	openBlockMenu,
	openMoveSheet,
	setDisplayedSession,
	showMoveNotice,
	subscribeMoveUi,
	undoMove,
} from "../services/block-moves";
import { BlockMenu } from "./move/BlockMenu";
import { type DragEnv, MoveDrag, paneRects } from "../services/move-drag";
import { sessionFetch } from "../services/peer-fetch";
import { areasOf, blockNameIn, blockNames, judge, type MoveGoal, type MoveSession, neighbour, type Side } from "../utils/block-move";
import { LONG_PRESS_STYLE, useLongPress } from "../hooks/useLongPress";
import { OPEN_WORKSPACE_EVENT, requestOpenWorkspace } from "../utils/workspace-link";
import { storageKey } from "../utils/app-storage";
import { authFetch } from "../services/api";
import { apiToOpenSession, type OpenSession, refreshOpenSession, sessionDir } from "../utils/open-session";
import { OPEN_FILE_EVENT, type OpenFileDetail, parentDir } from "../utils/codex-sandbox-links";
import { layoutCells, shareForCells, treeAt } from "../utils/pane-cells";
import { type DividerDrag, dragDivider, paneInsetPx, paneRanges, paneSpans } from "../utils/pane-boxes";
import { cellSize, paneGrid } from "../utils/pane-grid";
import { clampSplitShare, MIN_PANE_CELLS } from "../../../shared/split-share";
import { Dialog } from "./ui/Dialog";
import { computeTotalSizeFromTree, extractPaneFits, extractPaneSizes, firstLeafId, getAllPaneIds, refitLayout, tmuxLayoutToPaneNode, totalSizeFrom, updateAllSessionKeys, updateSessionKey } from "../utils/pane-tree";
import { matchDesktopShortcut } from "../utils/desktop-shortcuts";
import { loadDefaultFontSize } from "./terminal-themes";
import { isPeerMain, sessionTitle } from "../utils/main-session";
import { MAIN_CHAT_INSERT_EVENT, type MainChatInsertDetail, OPEN_MAIN_EVENT } from "../utils/main-open";
import { boardGroupOf, boardGroupOfPane } from "../../../shared/board-groups";
import { Lamp } from "./Lamp";
import { type DockedKeyboardHost, publishDockedKeyboardHost } from "../keyboard/docked-host";
import type { Box } from "../utils/keyboard-cover";
import { PaneControls, type PaneControlsProps } from "./pane/PaneControls";
import { openClaudeAppSession } from "../utils/claude-app";

const DESKTOP_STATE_KEY = storageKey("desktop-state");
interface DesktopState {
	root: PaneNode;
	activePane: string;
}

interface DesktopLayoutProps {
	sessions: OpenSession[];
	// Composite `peerId:id` key (utils/sessionKey.ts) of the active session.
	activeSessionKey: string | null;
	sessionSwitchRequest?: {
		sessionKey: string;
		requestId: number;
	} | null;
	/** The sessions that were lost when the app started, which remembered panes are not put back on. */
	lostAtStart: string[];
	/** Start a lost session again; null when that fails, which it has said on screen. */
	onResumeLostSession: (session: ExtendedSessionResponse) => Promise<OpenSession | null>;
	onSessionStateChange: (sessionKey: string, state: SessionState) => void;
	/** Which screen this is drawing for. Every layout difference below hangs off
	 *  this one value rather than off a boolean per difference. */
	variant?: LayoutVariant;
	keyboardControlRef?: React.RefObject<{
		open: () => void;
		close: () => void;
	} | null>;
	/** Mobile only: open the app's session list. Which sessions are open and
	 *  which one is active is the app's state, not the layout's. */
	onShowSessionList?: () => void;
	/** Mobile only: whether that list is on screen, so the file browser can get
	 *  out from under it and the back gesture can close it. */
	sessionListOpen?: boolean;
	onCloseSessionList?: () => void;
	/** Focus one pane of the session being switched to - the session list can
	 *  name a pane, not just a workspace. Held until the server's tree actually
	 *  carries that pane, which is several messages after the switch. */
	paneFocusRequest?: { blockId: string; requestId: number } | null;
	/** Bumped to open the session modal from outside (the tour's last step). */
	sessionModalRequest?: number;
	/** Whether the session modal is open, for the list's tour. */
	onSessionModalChange?: (open: boolean) => void;
}

// Generate unique ID
let paneIdCounter = 0;
function generatePaneId(): string {
	return `pane-${Date.now()}-${++paneIdCounter}`;
}

// Create initial single pane
function createInitialState(sessionKey: string | null): DesktopState {
	const blockId = generatePaneId();
	return {
		root: { type: "terminal", sessionKey, id: blockId },
		activePane: blockId,
	};
}

/** How long a session may be missing from the list before the screen leaves it. */
const GONE_MS = 5000;
type SentSize = { cols: number; rows: number; cover?: PaneCover };

/** By value: a size can be sent twice, and the server answers the first alone. */
function sameSize(a: SentSize | null, b: SentSize): boolean {
	return !!a && a.cols === b.cols && a.rows === b.rows && sameCover(a.cover, b.cover);
}

/** How long rows to spare have to stay before the panes are given them. */
const SPARE_ROWS_SETTLE_MS = 500;

// The width from which `FileViewer` lays out in two columns and can sit
// beside the panes; below it, it covers the screen.
const FILES_DOCK_MIN_PX = 768;
// The pane column's least width, the docked files' and the dashboard's (it is
// wider only from 1280px, where all three fit regardless).
const PANES_MIN_PX = 320;
const BOTH_PANELS_MIN_PX = PANES_MIN_PX + 360 + 360;

const KEYBOARD_VISIBLE_KEY = storageKey("floating-keyboard-visible");

/** The session a pane tree is connected to: the first pane's that has one. */
function controlSessionKeyOf(root: PaneNode): string | null {
	for (const id of getAllPaneIds(root)) {
		const pane = findPaneById(root, id);
		if (pane?.type === "terminal" && pane.sessionKey) return pane.sessionKey;
	}
	return null;
}

/** The panes `state` had on `lostKey`, on `sessionKey` instead, or one empty pane with none. */
function leaveLostSession(state: DesktopState, lostKey: string, sessionKey: string | null): DesktopState {
	if (controlSessionKeyOf(state.root) !== lostKey) return state;
	if (!sessionKey) return createInitialState(null);
	return { ...state, root: updateAllSessionKeys(state.root, sessionKey) };
}

const moveEnvSessionKey = (env: DragEnv) => (env.session ? sessionKeyOf(env.session) : null);

/** Whether the keys are going to a text with something in it, terminals aside. */
function isWriting(target: EventTarget | null): boolean {
	const field = target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;
	return field && target.value !== "" && !target.classList.contains("xterm-helper-textarea");
}

function MobilePaneTab({
	selected,
	onClick,
	onHold,
	className,
	children,
}: {
	selected: boolean;
	onClick: () => void;
	onHold?: () => void;
	className: string;
	children: React.ReactNode;
}) {
	const { handlers, consumeLongPress } = useLongPress(onHold);
	return (
		<button
			type="button"
			role="tab"
			aria-selected={selected}
			{...handlers}
			onClick={(e) => {
				if (!consumeLongPress(e)) onClick();
			}}
			style={{ ...LONG_PRESS_STYLE, touchAction: "pan-x" }}
			className={className}
		>
			{children}
		</button>
	);
}


// The grid each pane is drawn at for a layout. The tree is the whole split
// tree even while a pane is zoomed; the zoomed pane's PTY fills the window
// (or its fit), so it is sized to that rather than to its split rect. The zoom
// is the one that came with the layout, as the state lags a render.
function gridSizes(layout: TmuxLayoutNode, zoomedId: string | null | undefined): Map<string, { cols: number; rows: number }> {
	const fits = extractPaneFits(layout);
	const out = new Map<string, { cols: number; rows: number }>();
	for (const [blockId, size] of extractPaneSizes(layout)) {
		const fit = fits.get(blockId);
		out.set(blockId, zoomedId && blockId === zoomedId ? { cols: fit?.cols ?? layout.width, rows: fit?.rows ?? layout.height } : size);
	}
	return out;
}

export function DesktopLayout({
	sessions: propSessions,
	activeSessionKey,
	sessionSwitchRequest,
	lostAtStart,
	onResumeLostSession,
	onSessionStateChange,
	variant = "tablet",
	keyboardControlRef,
	onShowSessionList,
	sessionListOpen = false,
	onCloseSessionList,
	paneFocusRequest,
	sessionModalRequest = 0,
	onSessionModalChange,
}: DesktopLayoutProps) {
	const isTablet = variant === "tablet";
	const isMobile = variant === "mobile";
	// The keyboard sits over the panes where this device put it, rather than
	// under the terminal: the tablet's always, a phone's when held sideways.
	const phoneLandscape = usePhoneLandscape() && isMobile;
	const docksKeyboard = isTablet || phoneLandscape;
	const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
	useEffect(() => {
		const onResize = () => setViewportWidth(window.innerWidth);
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);
	const isMobileRef = useRef(isMobile);
	// A server that has stopped answering leaves the state last reported, held still.
	const serverDown = useServerReachable() === false;
	isMobileRef.current = isMobile;
	const { t } = useTranslation();
	const terminalRefs = useRef<Map<string, TerminalRef | null>>(new Map());
	const tabletKeyboardRef = useRef<TabletKeyboardRef>(null);
	const activePaneRef = useRef<string>("");
	const paneContainerRef = useRef<HTMLDivElement>(null);

	// Get latest session info (including theme) from API
	const { sessions: apiSessions } = useWorkspaces();

	// Merge prop sessions with API sessions to get latest theme info
	// Sessions missing from propSessions are added from apiSessions (for split panes).
	// `peerId` is an immutable attribute naming the host a session belongs to, so the
	// apiSessions value always wins (propSession can hold a stale or unset one).
	const sessions =
		apiSessions.length > 0
			? apiSessions.map((apiSession) => {
					// The id (workspace name) can collide across peers, so match on peer too
					const propSession = propSessions.find(
						(p) =>
							p.id === apiSession.id && samePeerId(p.peerId, apiSession.peerId),
					);
					return propSession
						? refreshOpenSession(propSession, apiSession)
						: apiToOpenSession(apiSession);
				})
			: propSessions;
	const [fileViewerDirs, setFileViewerDirs] = useState<
		{ key: string; dir: string; peerId?: string }[]
	>([]);
	const [activeFileViewerDir, setActiveFileViewerDir] = useState<string | null>(
		null,
	);
	const [fileViewerOpenDirs, setFileViewerOpenDirs] = useState<Set<string>>(
		new Set(),
	);
	const paneSessionKeyRef = useRef<string | null>(null);
	const openFileViewer = useCallback((dir: string, peerId?: string) => {
		// Asked for, so it is what the session on screen shows, wherever that session is.
		followedSessionKeyRef.current = paneSessionKeyRef.current;
		const key = fileViewerKey(dir, peerId);
		setFileViewerDirs((prev) =>
			prev.some((d) => d.key === key) ? prev : [...prev, { key, dir, peerId }],
		);
		setActiveFileViewerDir(key);
		setFileViewerOpenDirs((prev) => {
			const next = new Set(prev);
			next.add(key);
			return next;
		});
	}, []);
	const openSessionFiles = useCallback(
		async (session: OpenSession | null) => {
			const peerId = session?.peerId;
			const dir = sessionDir(session);
			if (dir) return openFileViewer(dir, peerId);
			// The home is the machine's the session runs on, so that machine is asked.
			const askedFor = paneSessionKeyRef.current;
			try {
				const base = peerId && peerId !== LOCAL_PEER_ID ? `/api/peers/${encodeURIComponent(peerId)}/files` : "/api/files";
				const res = await authFetch(`${import.meta.env.VITE_API_URL || ""}${base}/browse`);
				const home = res.ok ? ((await res.json()) as { path?: string }).path : undefined;
				if (paneSessionKeyRef.current !== askedFor) return;
				if (!home) throw new Error(`browse answered ${res.status}`);
				openFileViewer(home, peerId);
			} catch (err) {
				console.warn("Could not open the home directory:", err);
				if (paneSessionKeyRef.current === askedFor) showToast({ text: t("files.homeFailed"), error: true });
			}
		},
		[openFileViewer, t],
	);
	// A file linked from the chat: the viewer opens on its directory and shows it.
	const [fileViewerOpenFile, setFileViewerOpenFile] = useState<{
		viewer: string;
		path: string;
		seq: number;
	} | null>(null);
	const closeFileViewer = useCallback((key: string) => {
		setFileViewerOpenDirs((prev) => {
			const next = new Set(prev);
			next.delete(key);
			return next;
		});
	}, []);
	const [showSessionModal, setShowSessionModal] = useState(false);
	// A link in a conversation read from the session modal's history opens the
	// viewer, which the modal (and the phone's session list) would cover.
	useEffect(() => {
		const onOpenFile = (e: Event) => {
			const detail = (e as CustomEvent<OpenFileDetail>).detail;
			if (!detail?.path) return;
			const dir = parentDir(detail.path);
			openFileViewer(dir, detail.peerId);
			setFileViewerOpenFile((prev) => ({
				viewer: fileViewerKey(dir, detail.peerId),
				path: detail.path,
				seq: (prev?.seq ?? 0) + 1,
			}));
			setShowSessionModal(false);
			onCloseSessionList?.();
		};
		window.addEventListener(OPEN_FILE_EVENT, onOpenFile);
		return () => window.removeEventListener(OPEN_FILE_EVENT, onOpenFile);
	}, [openFileViewer, onCloseSessionList]);
	// Turning the main on from the settings panel inside the session modal
	// opens the main, which the modal would otherwise keep covering, and so
	// does going to a block that was moved from its list.
	useEffect(() => {
		const close = () => setShowSessionModal(false);
		window.addEventListener(OPEN_MAIN_EVENT, close);
		window.addEventListener(OPEN_WORKSPACE_EVENT, close);
		return () => {
			window.removeEventListener(OPEN_MAIN_EVENT, close);
			window.removeEventListener(OPEN_WORKSPACE_EVENT, close);
		};
	}, []);
	useEffect(() => {
		if (sessionModalRequest > 0) setShowSessionModal(true);
	}, [sessionModalRequest]);
	useEffect(() => {
		onSessionModalChange?.(showSessionModal);
	}, [showSessionModal, onSessionModalChange]);
	const [showDashboard, setShowDashboard] = useState(false);

	// Which panes are showing a transcript rather than a terminal. The panes own
	// that state; this is the layout's copy of it, so the file browser's chat
	// button and the phone's back gesture have something to act on.
	const [chatOpenPanes, setChatOpenPanes] = useState<Set<string>>(new Set());
	const chatOpenPanesRef = useRef(chatOpenPanes);
	chatOpenPanesRef.current = chatOpenPanes;
	const handleChatOpenChange = useCallback((blockId: string, open: boolean) => {
		setChatOpenPanes((prev) => {
			if (prev.has(blockId) === open) return prev;
			const next = new Set(prev);
			if (open) next.add(blockId);
			else next.delete(blockId);
			return next;
		});
	}, []);
	const [chatRequest, setChatRequest] = useState<{
		blockId: string;
		open: boolean | "back";
		requestId: number;
	} | null>(null);
	const chatRequestIdRef = useRef(0);
	const [chatInsert, setChatInsert] = useState<ChatInsert | null>(null);
	const chatInsertIdRef = useRef(0);
	const requestPaneChat = useCallback((blockId: string, open: boolean | "back") => {
		chatRequestIdRef.current += 1;
		setChatRequest({ blockId, open, requestId: chatRequestIdRef.current });
	}, []);

	// Whether the keyboard over the panes is up
	const [showKeyboard, setShowKeyboard] = useState(() => {
		if (!isTablet) return false;
		try {
			return localStorage.getItem(KEYBOARD_VISIBLE_KEY) === "true";
		} catch {}
		return true; // Default to visible on tablet
	});
	const keyboardSpot = useKeyboardSpot();
	const dashboardSide = useDashboardSide();
	const keyboardSize = useKeyboardSize();
	// Where the keyboard is drawn over the panes, for a chat to keep clear of.
	const [keyboardBox, setKeyboardBox] = useState<Box | null>(null);
	const keyboardSpotRef = useRef(keyboardSpot);
	keyboardSpotRef.current = keyboardSpot;
	// A server from before covers (a peer not yet updated) would leave the cells
	// under the keyboard in the PTY, hidden: the keyboard goes above or below
	// the panes there instead.
	const [layoutCoverApplied, setLayoutCoverApplied] = useState(true);
	// The keyboard while it is drawn over the panes: what the panes it covers
	// keep their corners out from under.
	const keyboardCoverRef = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
	const keyboardElRef = useRef<HTMLDivElement | null>(null);
	const paneColumnRef = useRef<HTMLDivElement | null>(null);
	const panelRowRef = useRef<HTMLDivElement | null>(null);
	// The room the keyboard may sit in, from the pane column's left (see
	// DockedSlot), and its own height, which a change of mode or size moves.
	const [keyboardRegion, setKeyboardRegion] = useState<{
		width: number;
		/** From the pane column's left edge: negative over a dashboard on the left. */
		offset: number;
		height: number;
		keyboard: number;
	} | null>(null);
	const keyboardOffsetRef = useRef(0);
	keyboardOffsetRef.current = keyboardRegion?.offset ?? 0;
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [isUploading, setIsUploading] = useState(false);

	// Keyboard elevation for onboarding (raises z-index above overlay)
	const [keyboardElevated, setKeyboardElevated] = useState(false);

	// Register keyboard control for onboarding. Which keyboard that is depends on
	// the screen: a tablet's sits under the panes or floats over them, a phone's is the InputBar
	// inside the one pane it is showing.
	useEffect(() => {
		if (!keyboardControlRef) return;
		if (docksKeyboard) {
			keyboardControlRef.current = {
				open: () => {
					setShowKeyboard(true);
					setKeyboardElevated(true);
				},
				close: () => {
					setShowKeyboard(false);
					setKeyboardElevated(false);
				},
			};
		} else if (isMobile) {
			keyboardControlRef.current = {
				open: () =>
					terminalRefs.current.get(activePaneRef.current)?.showKeyboard(),
				close: () =>
					terminalRefs.current.get(activePaneRef.current)?.hideKeyboard(),
			};
		}
		return () => {
			keyboardControlRef.current = null;
		};
	}, [keyboardControlRef, docksKeyboard, isMobile]);

	// Reload the page to remount every terminal pane from a fresh viewport
	const handleGlobalReload = useCallback(() => {
		window.location.reload();
	}, []);

	// Save keyboard visibility state
	useEffect(() => {
		if (isTablet) {
			localStorage.setItem(KEYBOARD_VISIBLE_KEY, String(showKeyboard));
		}
	}, [showKeyboard, isTablet]);

	// Load/save the pane tree.
	//
	// The phone keeps none of this. Its tree is always the one session the app
	// says is active, so a remembered tree would only be a second opinion about
	// that - and it shares a browser (and this key) with the desktop, whose tree
	// it would overwrite.
	const [desktopState, setDesktopState] = useState<DesktopState>(() => {
		if (isMobile) return createInitialState(activeSessionKey);
		try {
			const saved = localStorage.getItem(DESKTOP_STATE_KEY);
			if (saved) {
				const parsed = JSON.parse(saved) as DesktopState;
				if (parsed.root && parsed.activePane) {
					const key = controlSessionKeyOf(parsed.root);
					const state = { root: parsed.root, activePane: parsed.activePane };
					return key && lostAtStart.includes(key) ? leaveLostSession(state, key, activeSessionKey) : state;
				}
			}
		} catch {
			// Ignore
		}
		return createInitialState(activeSessionKey);
	});

	// Save state on change
	useEffect(() => {
		if (isMobile) return;
		localStorage.setItem(DESKTOP_STATE_KEY, JSON.stringify(desktopState));
	}, [desktopState, isMobile]);

	// The phone shows one session, and which one is the app's decision (the
	// session list, a notification, a restored last session). Desktop and tablet
	// treat the same prop as an initial value so a persisted tree survives.
	const appliedMobileSessionKeyRef = useRef<string | null>(null);
	useEffect(() => {
		if (!isMobile || !activeSessionKey) return;
		if (appliedMobileSessionKeyRef.current === activeSessionKey) return;
		appliedMobileSessionKeyRef.current = activeSessionKey;
		setDesktopState((prev) => ({
			...prev,
			root: updateAllSessionKeys(prev.root, activeSessionKey),
		}));
	}, [isMobile, activeSessionKey]);

	// Keep activePaneRef in sync
	useEffect(() => {
		activePaneRef.current = desktopState.activePane;
	}, [desktopState.activePane]);

	// Update initial session if state was fresh
	const leftSessionKeyRef = useRef<string | null>(null);
	useEffect(() => {
		if (
			activeSessionKey &&
			activeSessionKey !== leftSessionKeyRef.current &&
			desktopState.root.type === "terminal" &&
			!desktopState.root.sessionKey
		) {
			setDesktopState((prev) => ({
				...prev,
				root: updateSessionKey(prev.root, prev.activePane, activeSessionKey),
			}));
		}
	}, [activeSessionKey, desktopState.root]);

	// Notification navigation is an explicit external switch. Keep the ordinary
	// activeSessionKey prop from overwriting the user's persisted desktop state,
	// while still allowing a notification to move every pane to its target.
	const appliedSessionSwitchRequestRef = useRef(0);
	useEffect(() => {
		if (
			!sessionSwitchRequest ||
			sessionSwitchRequest.requestId === appliedSessionSwitchRequestRef.current
		) {
			return;
		}
		appliedSessionSwitchRequestRef.current = sessionSwitchRequest.requestId;
		setShowSessionModal(false);
		setDesktopState((previous) => ({
			...previous,
			root: updateAllSessionKeys(previous.root, sessionSwitchRequest.sessionKey),
		}));
	}, [sessionSwitchRequest]);

	// =========================================================================
	// Control Mode
	// =========================================================================

	// Find the session that should be connected via control mode.
	// For now, use the first terminal pane's session as the control target.
	// The pane tree stores composite keys, so the owning peer comes straight
	// out of the key — no intent / merged-list resolution.
	const controlSessionKey = controlSessionKeyOf(desktopState.root);
	const controlTarget = controlSessionKey
		? parseSessionKey(controlSessionKey)
		: null;
	const controlSessionId = controlTarget?.id ?? null;
	const controlPeerId = controlTarget?.peerId;
	const controlSessionInstanceId = sessions.find(
		(session) =>
			session.id === controlSessionId &&
			samePeerId(session.peerId, controlPeerId),
	)?.instanceId;
	const [terminalGeneration, setTerminalGeneration] = useState(0);
	const [controlLayout, setControlLayout] = useState<TmuxLayoutNode | null>(
		null,
	);
	const controlLayoutRef = useRef(controlLayout);
	controlLayoutRef.current = controlLayout;
	// The panes of the last layout and the session it was of. Unlike
	// `controlLayout` it outlives picking the open session again, which clears
	// that and brings no new layout.
	const [layoutPanes, setLayoutPanes] = useState<{
		sessionKey: string | null;
		blockIds: string[];
	} | null>(null);

	// Multi-server: when the active session lives on a remote peer, switch to that WS
	const { peers } = usePeers();
	const peerConn = usePeerConnection(
		controlSessionId || "",
		apiSessions,
		peers,
		controlPeerId,
	);

	// Refs for remote-control REST operations (avoid re-creating callbacks)
	const controlSessionIdRef = useRef(controlSessionId);
	controlSessionIdRef.current = controlSessionId;
	const controlPeerIdRef = useRef(controlPeerId);
	controlPeerIdRef.current = controlPeerId;
	const peersRef = useRef(peers);
	peersRef.current = peers;

	// Zoom state: when a pane is zoomed, show only that pane full-screen.
	// Mirrors the server's zoomedPaneId, carried on every layout message — the
	// server is the single source of truth. zoomPane sends intent only;
	// the state flips when the server's layout push confirms it, so a zoom made
	// on another client (or restored on reconnect) renders here too.
	const [zoomedPaneId, setZoomedPaneId] = useState<string | null>(null);
	const zoomedPaneIdRef = useRef<string | null>(null);
	zoomedPaneIdRef.current = zoomedPaneId;

	const [viewports] = useState(() => new PaneViewportStore());

	const desktopStateRef = useRef(desktopState);
	desktopStateRef.current = desktopState;
	// The pane the header's controls, the shortcuts and the keyboard act on.
	// While a pane is zoomed it is the one on screen: zoom is the server's,
	// another device or Alt+arrow can change the selection, and the selection
	// can then name a pane that is not shown.
	const headerBlockId =
		!isMobile && zoomedPaneId && getAllPaneIds(desktopState.root).includes(zoomedPaneId)
			? zoomedPaneId
			: desktopState.activePane;
	const headerBlockIdRef = useRef(headerBlockId);
	headerBlockIdRef.current = headerBlockId;
	// A pane asked to be closed, waiting on the confirmation. The id is the one
	// asked about, whatever is selected by the time it is answered.
	const [closeRequest, setCloseRequest] = useState<string | null>(null);
	const sessionsRef = useRef(sessions);
	sessionsRef.current = sessions;

	// Resolve the peer that owns the currently-active pane's session, so
	// image uploads land on the host whose Claude Code will read them.
	const getActivePeerId = useCallback((): string | undefined => {
		const pane = findPaneById(
			desktopStateRef.current.root,
			activePaneRef.current,
		);
		const key = pane?.type === "terminal" ? pane.sessionKey : null;
		return key ? parseSessionKey(key).peerId : undefined;
	}, []);

	// Timer for applying the server layout's exact pane sizes after a layout message
	const layoutSizeTimerRef = useRef<number | null>(null);

	// Flag: true while a layout change is being processed (React re-render pending).
	// While true, sendControlResize is suppressed to avoid sending stale proposed sizes.
	const layoutPendingRef = useRef(false);
	// Counts the layouts applied, so that a timer left from one does not end the next.
	const layoutApplyRef = useRef(0);
	// A size was asked for in that time and not sent.
	const resizeSkippedRef = useRef(false);
	// The size and cover this device last sent, kept across sessions (unlike
	// lastSentSizeRef, which another client's size clears), and whether the
	// session open now has yet to answer one.
	const deviceSizeRef = useRef<{ cols: number; rows: number; cover?: PaneCover } | null>(null);
	// The size sent that the session was last laid out for. Behind the last one
	// sent, the server is still waiting to see whether that one lasts.
	const laidOutSizeRef = useRef<{ cols: number; rows: number; cover?: PaneCover } | null>(null);
	const awaitingOwnLayoutRef = useRef(false);
	const awaitingSessionRef = useRef(controlSessionKey);
	if (awaitingSessionRef.current !== controlSessionKey) {
		awaitingSessionRef.current = controlSessionKey;
		awaitingOwnLayoutRef.current = true;
	}

	const controlTerminal = useMultiplexedTerminal({
		sessionId: controlSessionId || "",
		sessionInstanceId: controlSessionInstanceId,
		peerWsBase: peerConn.wsBase,
		token: peerConn.token,
		live: true,
		onPaneViewport: (blockId, viewport) => viewports.receive(blockId, viewport),
		onLayoutChange: (layout, serverZoomedPaneId, coverApplied, beside) => {
			setControlLayout(layout);
			// Only a layout laid out for what this device sent says where its
			// keyboard goes: one a session sends before that is for another size,
			// another keyboard, and following it would send a size twice.
			const sentNow = lastSentSizeRef.current;
			const answersUs =
				!!sentNow &&
				layout.width === sentNow.cols &&
				layout.height === (beside && sentNow.cover ? sentNow.rows - sentNow.cover.rows : sentNow.rows);
			const laid = laidOutSizeRef.current;
			if (answersUs) laidOutSizeRef.current = sentNow;
			else if (
				laid &&
				(layout.width !== laid.cols || layout.height !== (beside && laid.cover ? laid.rows - laid.cover.rows : laid.rows))
			) {
				laidOutSizeRef.current = null;
			}
			if (answersUs) {
				setKeyboardBeside(beside);
				// Ahead of the render too, for what this layout's own resize sends.
				const keyboardUp = keyboardOverPanesRef.current || keyboardBesideActiveRef.current;
				keyboardBesideActiveRef.current = keyboardUp && coverApplied && beside;
				keyboardOverPanesRef.current = keyboardUp && coverApplied && !beside;
			}
			// A session just opened answers first with the size it last had, from
			// before it heard from this device: its panes are drawn as they will be
			// once it has, rather than from the top of their boxes, under a
			// keyboard there, until it answers.
			const device = deviceSizeRef.current;
			const ownSize = !!device && layout.width === device.cols && layout.height === device.rows;
			if (ownSize) awaitingOwnLayoutRef.current = false;
			const shown =
				awaitingOwnLayoutRef.current && coverApplied && device?.cover && keyboardOverPanesRef.current && !ownSize
					? refitLayout(layout, device.cols, device.rows, device.cover, serverZoomedPaneId)
					: layout;
			// Ahead of the render: the frames this layout's resize sends arrive
			// before it, and a pane without its fit would read as stuck.
			paneFitsRef.current = extractPaneFits(shown);
			paneSizesRef.current = gridSizes(shown, serverZoomedPaneId);
			setLayoutCoverApplied(coverApplied);
			setLayoutPanes({
				sessionKey: controlSessionKey,
				blockIds: [...extractPaneSizes(layout).keys()],
			});
			setZoomedPaneId(serverZoomedPaneId);
			viewports.dropFrames();
			// "Last-write-wins": if the session's total size (from the layout root) differs
			// significantly from what we last sent, another client changed it.
			// Clear lastSentSizeRef so the next user interaction re-sends our size.
			// A size larger than ours by any amount is also someone else's: its
			// last column or row would be cut off here.
			const sent = lastSentSizeRef.current;
			// Laid out with the keyboard beside the panes, the window is the one
			// sent less the cover's rows.
			const last = sent && beside && sent.cover ? { ...sent, rows: sent.rows - sent.cover.rows } : sent;
			if (
				last &&
				(Math.abs(last.cols - layout.width) > 3 ||
					Math.abs(last.rows - layout.height) > 3 ||
					layout.width > last.cols ||
					layout.height > last.rows)
			) {
				lastSentSizeRef.current = null;
			}
			// Suppress sendControlResize while React re-renders with new CSS ratios.
			// Without this, ResizeObserver fires with OLD container sizes → stale
			// proposed dimensions → wrong total sent to the server → size oscillation.
			layoutPendingRef.current = true;

			// Force each xterm.js to match the server layout's exact pane sizes.
			// In control mode, FitAddon.fit() is NOT called (proposeDimensions() is used
			// instead), so xterm size is ONLY set here from the server's layout messages.
			//
			// We must wait for React to re-render with updated CSS ratios AND for the
			// browser to paint (layout reflow). Use requestAnimationFrame to ensure
			// the DOM update has completed before applying sizes.
			if (layoutSizeTimerRef.current) {
				clearTimeout(layoutSizeTimerRef.current);
			}
			const apply = ++layoutApplyRef.current;
			const layoutApplied = () => {
				// A newer layout is being applied, and answers for itself.
				if (apply !== layoutApplyRef.current) return;
				layoutPendingRef.current = false;
				if (!resizeSkippedRef.current) return;
				resizeSkippedRef.current = false;
				// The last size of a pinch can fall in that time, and nothing asks
				// again after it. Only where the layout was the answer to this
				// client's own size: answering another's would have the two
				// resizing each other in turn.
				if (answersUs) sendControlResize();
			};
			layoutSizeTimerRef.current = window.setTimeout(() => {
				requestAnimationFrame(() => {
					const fits = extractPaneFits(shown);
					for (const [blockId, size] of gridSizes(shown, serverZoomedPaneId)) {
						terminalRefs.current?.get(blockId)?.setExactSize(size.cols, size.rows, fits.get(blockId)?.side);
					}
					// Nothing is sent here for the layout itself: it is the server's
					// response to our resize, and sending another creates a feedback
					// loop (223→221→223→…).
					layoutApplied();
				});
				// Safety timeout: ensure layoutPending is cleared even if rAF doesn't fire
				// (e.g. tab in background, browser throttling)
				setTimeout(layoutApplied, 500);
			}, 50);
		},
		onConnect: () => {
			awaitingOwnLayoutRef.current = true;
			// Declare the device so this client can own the glasses focus.
			controlTerminal.sendClientInfo(variant);
			// Send resize with retries for terminal refresh on session switch.
			// The first resize triggers the backend to emit initial state snapshots.
			const delays = [100, 300, 600, 1000];
			for (const delay of delays) {
				setTimeout(() => sendControlResize(), delay);
			}
			// Fallback: explicitly request a viewport per pane in case resize was
			// skipped (layoutPending, dedup). Viewport fetches are idempotent.
			const requestAllViewports = (attempt = 0) => {
				const blockIds = viewports.listenedPaneIds();
				if (blockIds.length === 0 && attempt < 5) {
					setTimeout(() => requestAllViewports(attempt + 1), 300);
					return;
				}
				for (const blockId of blockIds) {
					controlTerminalRef.current.requestViewport(
						blockId,
						viewports.offset(blockId),
					);
				}
			};
			setTimeout(() => requestAllViewports(), 500);
		},
		onHookEvent: (event, cwd, sessionId, data, message) => {
			// `deliveredToGlasses` used to silence this. It says a relay item was
			// created, which only establishes that the glasses app holds a socket
			// — not that anyone is looking at a panel. Glasses in a case with the
			// app still running silenced everything else for nothing.
			fireHookNotification(event, cwd, sessionId, data, message, peerConn.peerId);
			// Update indicatorState on every useWorkspaces instance immediately
			updateCachedSessionsByHookEvent(event, sessionId);
		},
		onDisconnect: () => {},
		onSessionExit: (_reason, movedTo) => {
			setControlLayout(null);
			setLayoutPanes(null);
			setZoomedPaneId(null);
			viewports.clear();
			lastSentSizeRef.current = null;
			// Dispose every xterm surface immediately so a deleted terminal cannot
			// remain visible while the sessions list catches up.
			setTerminalGeneration((generation) => generation + 1);
			if (movedTo) requestOpenWorkspace(movedTo, controlPeerId, activePaneRef.current, true);
		},
		onError: (err) => {
			console.error("[control-mode] Error:", err);
		},
	});

	// Ref for accessing control terminal in callbacks without deps
	const controlTerminalRef = useRef(controlTerminal);
	controlTerminalRef.current = controlTerminal;

	// Reset control mode state when session changes (but NOT on initial mount).
	// On initial mount, child Terminal components register callbacks before this
	// parent effect runs (React runs child effects first). Clearing on initial mount
	// would wipe those callbacks, causing the first viewport push to be lost.
	const controlSessionInitializedRef = useRef(false);
	useEffect(() => {
		if (!controlSessionInitializedRef.current) {
			controlSessionInitializedRef.current = true;
			return; // Skip initial mount - refs are fresh/empty
		}
		setControlLayout(null);
		setZoomedPaneId(null);
		followedMobileZoomRef.current = null;
		viewports.forgetPositions();
		lastSentSizeRef.current = null;
	}, [controlSessionKey, controlSessionInstanceId]);

	// Connect/disconnect control mode.
	useEffect(() => {
		if (controlSessionId) controlTerminal.connect();
		return () => {
			controlTerminal.disconnect();
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [controlSessionKey, controlSessionInstanceId]);

	// Control mode resize: compute TOTAL window size from layout tree.
	// The resize message carries cols×rows for the entire session window,
	// which is the sum of individual pane sizes + borders.
	const controlResizeTimerRef = useRef<number | null>(null);
	const lastSentSizeRef = useRef<{ cols: number; rows: number; cover?: PaneCover } | null>(null);
	// Whether the keyboard is drawn over the panes now, for the cover a resize
	// carries.
	const keyboardOverPanesRef = useRef(false);
	const paneBox = useCallback(
		(id: string) =>
			paneContainerRef.current?.querySelector(`[data-block-id="${CSS.escape(id)}"]`)?.getBoundingClientRect() ?? null,
		[],
	);
	const gridOf = useCallback((id: string) => paneGrid(id, terminalRefs.current ?? new Map(), paneBox), [paneBox]);
	// Each pane's grid on screen, with its place in a window `cols` x `rows`.
	const measurePanes = useCallback((cols: number, rows: number, shown: PaneNode) => {
		const panes: (PaneBoxCells & { id: string })[] = [];
		let unmeasured = false;
		for (const [id, rect] of layoutCells(shown, cols, rows).rects) {
			const grid = gridOf(id);
			if (!grid) {
				unmeasured = true;
				continue;
			}
			const { box, cell } = grid;
			const pane = paneBox(id);
			const head = pane ? Math.max(0, box.top - pane.top) : 0;
			const foot = pane ? Math.max(0, pane.bottom - box.bottom) : 0;
			const sides = pane ? { lead: Math.max(0, box.left - pane.left), tail: Math.max(0, pane.right - box.right) } : {};
			panes.push({ id, ...rect, box, head, foot, ...sides, cellWidth: cell.width, cellHeight: cell.height });
		}
		return { panes, unmeasured };
	}, [gridOf, paneBox]);
	// The measured panes as they will be drawn once the server has laid out a
	// window `cols` x `rows`: until its layout comes back they are drawn for
	// the last one, and the server rounds every split again for the new size,
	// so a pane's edge a pixel off where it is now is a cell off there.
	const panesAt = useCallback(
		(panes: readonly (PaneBoxCells & { id: string })[], shown: PaneNode, cols: number, rows: number, column: DOMRect) => {
			const tree = treeAt(shown, cols, rows);
			const spans = paneSpans(tree, column.height, paneInsetPx("vertical"));
			const across = paneRanges(tree, column.width, paneInsetPx("horizontal"), "horizontal");
			return boxesOver(panes, spans, column, across);
		},
		[],
	);
	// The rows the measured panes of `shown` add up to when drawn `height` tall.
	const rowsWithin = useCallback((shown: PaneNode, panes: readonly (PaneBoxCells & { id: string })[], height: number): number | undefined => {
		const spans = paneSpans(shown, height, paneInsetPx("vertical"));
		return totalSizeFrom(shown, (id) => {
			const p = panes.find((q) => q.id === id);
			const span = spans.get(id);
			return p && span ? { cols: p.cols, rows: (span.bottom - span.top - p.head - p.foot) / p.cellHeight } : null;
		})?.rows;
	}, []);
	// The cover a resize of a window `cols` x `rows` carries, for the panes of
	// `shown` on screen now: the cells under the keyboard, mapped through each
	// pane's box and its place in the window by the server's rounding. Where the
	// server will put the keyboard beside the panes for it, it is the one sent
	// from there, or the panes would be resized again once they are measured.
	const currentCover = useCallback((cols: number, rows: number, shown: PaneNode): PaneCover | undefined => {
		const keyboard = keyboardOverPanesRef.current ? keyboardElRef.current?.getBoundingClientRect() : undefined;
		if (!keyboard) return undefined;
		const measured = measurePanes(cols, rows, shown);
		const { unmeasured } = measured;
		const column = paneColumnRef.current?.getBoundingClientRect();
		const boxes = column ? panesAt(measured.panes, shown, cols, rows, column) : measured.panes;
		// A pane showing its chat is left out: its terminal is not on screen, and
		// the chat keeps clear of the keyboard by itself (`chatClearance`). Counted
		// as a terminal, a short one would send every pane above or below the
		// keyboard for want of five rows of a grid nobody sees.
		const panes = boxes.filter((p) => !chatOpenPanesRef.current.has(p.id));
		// A pane just mounted (another tab, another session) has no cells to
		// measure yet. The keyboard has not moved, so the cover last sent is
		// still where it is; without one, the pane would be given the rows
		// under it.
		const prev = lastSentSizeRef.current?.cover;
		if (unmeasured && prev) return prev;
		const { edge } = keyboardSpotRef.current;
		let next = coverFromBoxes(panes, keyboard, edge, cols, rows);
		const rects = panes.map((p) => ({ x: p.x, y: p.y, width: p.cols, height: p.rows }));
		if (column && coverLayout(rects, cols, rows, next).declined) {
			const left = rowsWithin(shown, panes, column.height - keyboard.height);
			if (left !== undefined) next = besideCover(panes, keyboard, edge, cols, left, rows);
		}
		return coverStillHolds(prev, next) ? prev : next;
	}, [measurePanes, panesAt, rowsWithin]);
	const panesMeasured = useCallback(
		(shown: PaneNode) => getAllPaneIds(shown).every((id) => gridOf(id) !== null),
		[gridOf],
	);
	// Whether the server laid the panes out with the keyboard above or below
	// them (`keyboardBeside` on the layout): over them it would leave a pane no
	// usable part. The server decides, from the size and cover each resize
	// carries, so a tab or a split that changes it is laid out once.
	const [keyboardBeside, setKeyboardBeside] = useState(false);
	const keyboardBesideActiveRef = useRef(false);
	// What a resize carries while the keyboard is above or below the panes:
	// the window it would be with the keyboard over them, and the cover it
	// would have there, so the server can tell when it fits again. The
	// server takes the cover's rows back off, which leaves the panes the
	// `rows` measured here whatever those rows come to.
	const besideSize = useCallback((cols: number, rows: number, shown: PaneNode): { cols: number; rows: number; cover?: PaneCover } => {
		const kb = keyboardElRef.current?.getBoundingClientRect();
		const column = paneColumnRef.current?.getBoundingClientRect();
		const cell = cellSize(terminalRefs.current ?? new Map());
		if (!kb || !column || !cell) return { cols, rows };
		// The keyboard and the panes' column as they were when this device last
		// sent a size (to this session or another): that size and cover stand,
		// as long as the panes have the rows it leaves them. Rows measured here
		// depend on how many strips the tree stacks, so adding the cover back
		// to them would make a window a row off the one measured over the
		// panes, and every pane would be resized for it. A tree that
		// measures fewer is estimated afresh. Another tab of the session can
		// measure a few columns more, which the resize tolerates.
		const last = deviceSizeRef.current;
		const spare = last && last === lastSentSizeRef.current ? 3 : 0;
		if (
			last?.cover &&
			cols >= last.cols &&
			cols - last.cols <= spare &&
			rows >= last.rows - last.cover.rows &&
			sentWithKeyboardRef.current === keyboardKey()
		) {
			return last;
		}
		const edge = keyboardSpotRef.current.edge;
		// What the panes will measure once the keyboard is over them.
		const now = measurePanes(cols, rows, shown);
		if (!now.unmeasured) {
			const overRows = rowsWithin(shown, now.panes, column.height);
			if (overRows) {
				const over = panesAt(now.panes, shown, cols, overRows, column);
				const { rects } = layoutCells(shown, cols, overRows);
				// Left out as `currentCover` leaves them, or the cover sent from
				// beside the panes would not be the one measured once over them.
				const terminals = over.filter((p) => !chatOpenPanesRef.current.has(p.id));
				if (terminals.length === 0) return { cols, rows: overRows };
				const cover = besideCover(terminals.map((p) => ({ ...p, ...rects.get(p.id) })), kb, edge, cols, rows, overRows);
				if (cover) return { cols, rows: overRows, cover };
			}
		}
		// A pane just mounted has no cells to measure yet: counted from the
		// column's edge, with the cover rounded up and the window down.
		const coverRows = Math.ceil(kb.height / cell.height);
		const windowRows = rows + Math.floor(kb.height / cell.height);
		const col0 = Math.max(0, Math.min(cols, Math.floor((kb.left - column.left) / cell.width) - 1));
		const col1 = Math.max(col0, Math.min(cols, Math.ceil((kb.right - column.left) / cell.width)));
		return { cols, rows: windowRows, cover: { edge, rows: coverRows, col0, col1 } };
	}, [measurePanes, panesAt, rowsWithin]);
	// Where the keyboard is and how large, for telling whether the cover last
	// sent still describes it.
	const sentWithKeyboardRef = useRef<string | null>(null);
	const keyboardKey = useCallback((): string | null => {
		const kb = keyboardElRef.current?.getBoundingClientRect();
		const column = paneColumnRef.current?.getBoundingClientRect();
		if (!kb || !column) return null;
		const { edge, align } = keyboardSpotRef.current;
		return `${edge}-${align} ${Math.round(kb.width)}x${Math.round(kb.height)} ${Math.round(column.width)}x${Math.round(column.height)} ${keyboardOffsetRef.current}`;
	}, []);
	// The size and cover a resize of what measures `cols` x `rows` carries.
	const sizeToSend = useCallback(
		(cols: number, rows: number, shown: PaneNode): { cols: number; rows: number; cover?: PaneCover } =>
			keyboardBesideActiveRef.current ? besideSize(cols, rows, shown) : { cols, rows, cover: currentCover(cols, rows, shown) },
		[besideSize, currentCover],
	);
	// Set while a divider is held: the drag moves the panes' boxes, and their
	// proposed sizes then add up to a window a cell or two off the real one.
	// Nothing is sent until the release, which sends ratios rather than a size.
	const dividerDragActiveRef = useRef(false);
	// Spare rows seen, and since when; and the screen they were last sent for.
	const spareRowsRef = useRef<{ key: string; since: number } | null>(null);
	const settledScreenRef = useRef<string | null>(null);

	const sendControlResizeRef = useRef<() => void>(() => {});
	const sendControlResize = useCallback(() => {
		if (controlResizeTimerRef.current) {
			clearTimeout(controlResizeTimerRef.current);
		}
		controlResizeTimerRef.current = window.setTimeout(() => {
			if (!controlTerminalRef.current.isConnected) {
				console.log("[Resize] Skipped: not connected");
				return;
			}

			// Skip while layout change is being processed by React.
			// Container CSS sizes haven't been updated yet, so proposeDimensions()
			// would return stale values and cause size oscillation.
			if (layoutPendingRef.current) {
				console.log("[Resize] Skipped: layout pending");
				resizeSkippedRef.current = true;
				return;
			}
			if (dividerDragActiveRef.current) return;

			// When zoomed, compute size from the zoomed pane only (it fills the screen).
			// When not zoomed, compute from the full tree.
			const zoomedId = zoomedPaneIdRef.current;
			// A phone draws its one pane before the server has zoomed it, so
			// between those two moments the pane on screen is not the whole
			// window. Sending its size as the window's would have the server
			// divide it again; saying nothing leaves the pane at its last size
			// until the zoom lands, which is the recoverable half of the trade.
			if (isMobileRef.current) {
				const shown = displayedPaneRoot(desktopStateRef.current.root, {
					activePane: desktopStateRef.current.activePane,
					zoomedPaneId: zoomedId,
					isMobile: true,
				});
				if (
					getAllPaneIds(desktopStateRef.current.root).length > 1 &&
					zoomedId !== shown.id
				) {
					console.log("[Resize] Skipped: mobile zoom not confirmed");
					return;
				}
			}
			const root = zoomedId
				? findPaneById(desktopStateRef.current.root, zoomedId) ||
					desktopStateRef.current.root
				: desktopStateRef.current.root;
			// Use proposed dimensions (what fits each container) instead of actual
			// xterm size, since in control mode xterm size is set by the server's
			// layout messages, not by FitAddon.fit().
			const totalSize = computeTotalSizeFromTree(root, terminalRefs, gridOf);
			if (totalSize && totalSize.cols > 0 && totalSize.rows > 0) {
				// Back to where the session is laid out, within the tolerance or
				// not: unsaid, the server would take the smaller size sent since.
				const laid = laidOutSizeRef.current;
				const sent = lastSentSizeRef.current;
				const laidRows = laid && keyboardBesideActiveRef.current ? laid.rows - (laid.cover?.rows ?? 0) : laid?.rows;
				const isBack =
					!!laid &&
					!!sent &&
					laidRows !== undefined &&
					laid.cols === sent.cols &&
					laid.rows > sent.rows &&
					totalSize.cols >= laid.cols &&
					totalSize.cols - laid.cols <= 3 &&
					totalSize.rows >= laidRows &&
					totalSize.rows - laidRows <= 3 &&
					(!keyboardBesideActiveRef.current || sentWithKeyboardRef.current === keyboardKey());
				if (isBack) lastSentSizeRef.current = deviceSizeRef.current = laid;
				const last = lastSentSizeRef.current;
				// Tolerate up to 3 spare cols/rows to prevent resize oscillation:
				// proposeDimensions() and the server layout can disagree by 2-3
				// due to integer rounding of pane border allocation (the wire
				// layout's tmux-convention cell rects) and CSS layout differences.
				// Never tolerate fewer than were sent: the screen would then be cut
				// off at the pane's edge.
				// Beside the panes, what is sent is the window with the keyboard over
				// them, which is what the tolerance compares.
				const beside = keyboardBesideActiveRef.current ? besideSize(totalSize.cols, totalSize.rows, root) : null;
				const target = beside ?? totalSize;
				const withinTolerance =
					last &&
					target.cols >= last.cols &&
					target.rows >= last.rows &&
					target.cols - last.cols <= 3 &&
					target.rows - last.rows <= 3;
				let cover = beside
					? withinTolerance && last && last.cols !== target.cols
						? besideSize(last.cols, totalSize.rows, root).cover
						: beside.cover
					: withinTolerance && last
						? currentCover(last.cols, last.rows, root)
						: currentCover(target.cols, target.rows, root);
				let rows = withinTolerance && last ? last.rows : target.rows;
				const column = paneContainerRef.current?.getBoundingClientRect();
				const cell = gridOf(desktopStateRef.current.activePane)?.cell.height;
				const screen = `${column?.width}x${column?.height} ${cell} ${root.id}`;
				if (settledScreenRef.current !== screen) settledScreenRef.current = null;
				if (withinTolerance && !isBack && sameCover(last.cover, cover)) {
					// Rows to spare that stay are given to the panes, once for a
					// screen: where the rounding makes them, it would make them again.
					if (beside || target.rows === last.rows || !sameSize(laidOutSizeRef.current, last) || settledScreenRef.current) {
						spareRowsRef.current = null;
						return;
					}
					const key = `${screen} ${target.rows}`;
					if (spareRowsRef.current?.key !== key) {
						spareRowsRef.current = { key, since: performance.now() };
						window.setTimeout(() => sendControlResizeRef.current(), SPARE_ROWS_SETTLE_MS);
						return;
					}
					if (performance.now() - spareRowsRef.current.since < SPARE_ROWS_SETTLE_MS) return;
					settledScreenRef.current = screen;
					rows = target.rows;
					cover = currentCover(last.cols, rows, root);
				}
				spareRowsRef.current = null;
				// Only the cover moved: the window keeps the size it has, or the
				// rounding the tolerance absorbs would resize every pane with it.
				const size = { cols: withinTolerance && last ? last.cols : target.cols, rows };
				lastSentSizeRef.current = { cols: size.cols, rows: size.rows, cover };
				deviceSizeRef.current = lastSentSizeRef.current;
				sentWithKeyboardRef.current = keyboardKey();
				console.log(
					`[Resize] Sending: ${size.cols}x${size.rows}${cover ? ` cover ${cover.edge} ${cover.rows} ${cover.col0}-${cover.col1}` : ""}`,
				);
				controlTerminalRef.current.resize(size.cols, size.rows, undefined, cover);
			} else {
				console.log(
					`[Resize] Failed to compute size, root type=${root.type}, totalSize=`,
					totalSize,
				);
			}
		}, 50);
	}, [currentCover, gridOf]);
	sendControlResizeRef.current = sendControlResize;

	// Compute control pane tree synchronously (not via useEffect) to avoid blockId mismatch
	const controlPaneTree = useMemo(() => {
		if (!controlLayout || !controlSessionKey) return null;
		return tmuxLayoutToPaneNode(controlLayout, controlSessionKey);
	}, [controlLayout, controlSessionKey]);

	// While a divider is actively dragged (real pointer/touch down..up, reported
	// by SplitContainer), keep the optimistic local ratios and defer any
	// incoming server tree. Applying it mid-drag would snap every divider to
	// the server's freshly-rounded ratios, so dragging one divider visibly
	// nudges the others.
	const pendingControlTreeRef = useRef<PaneNode | null>(null);

	const applyControlTree = useCallback((tree: PaneNode) => {
		const allPanes = getAllPaneIds(tree);
		setDesktopState((prev) =>
			// A layout can arrive in the same moment another session is opened - an
			// undo does both at once - and must not bring the one being left back.
			controlSessionKeyOf(prev.root) !== controlSessionKeyOf(tree)
				? prev
				: {
						root: tree,
						activePane: allPanes.includes(prev.activePane)
							? prev.activePane
							: allPanes[0] || prev.activePane,
					},
		);
	}, []);

	// Update desktopState when control pane tree changes
	useEffect(() => {
		if (!controlPaneTree) return;
		if (dividerDragActiveRef.current) {
			pendingControlTreeRef.current = controlPaneTree;
			return;
		}
		// The server sends the full tree even while zoomed; zoom rides alongside
		// as zoomedPaneId and displayRoot applies it at render time.
		applyControlTree(controlPaneTree);
	}, [controlPaneTree, applyControlTree]);

	// React to a server-confirmed zoom change: re-measure and report our size
	// once the zoom-aware DOM has settled (the layout push that flipped the
	// state keeps layoutPending true for ~50ms+rAF, so an immediate call would
	// be skipped), and after an unzoom refetch the panes that were hidden —
	// their PTYs were resized back and their last viewports are stale.
	const prevZoomedPaneIdRef = useRef<string | null>(null);
	useEffect(() => {
		const prev = prevZoomedPaneIdRef.current;
		prevZoomedPaneIdRef.current = zoomedPaneId;
		if (prev === zoomedPaneId) return;
		const timer = window.setTimeout(() => {
			sendControlResize();
			if (prev && !zoomedPaneIdRef.current) {
				for (const pid of getAllPaneIds(desktopStateRef.current.root)) {
					if (pid === prev) continue;
					controlTerminalRef.current.requestViewport(pid, viewports.offset(pid));
				}
			}
		}, 300);
		return () => window.clearTimeout(timer);
	}, [zoomedPaneId, sendControlResize]);

	// Build control mode context for PaneContainer.
	// Always defined - Terminal components always use control mode.
	const paneSizes = useMemo(
		() => (controlLayout ? extractPaneSizes(controlLayout) : new Map<string, { cols: number; rows: number }>()),
		[controlLayout],
	);
	const paneFits = useMemo(
		() => (controlLayout ? extractPaneFits(controlLayout) : new Map<string, PaneFit>()),
		[controlLayout],
	);
	const paneFitsRef = useRef(paneFits);
	paneFitsRef.current = paneFits;
	// The grid each pane is given by the last layout, for a pane mounted after
	// it was applied (a split remounts the one split) to keep, rather than
	// whatever its box measures.
	const paneSizesRef = useRef(new Map<string, { cols: number; rows: number }>());
	// While a divider is held, the sizes the panes will have once it is let go,
	// from the ratios on screen by the server's own rounding and what the
	// keyboard's cover leaves of them, so what the drag shows is what the
	// release gives.
	const [dividerDragging, setDividerDragging] = useState(false);
	const predictedPaneSizes = useMemo(() => {
		if (!dividerDragging || !controlLayout || zoomedPaneId) return null;
		const { width, height } = controlLayout;
		// The cover the release will send, not the one sent last: the keyboard
		// maps to other cells of a pane once the divider has moved its box.
		const cover =
			keyboardBesideActiveRef.current || !lastSentSizeRef.current ? undefined : currentCover(width, height, desktopState.root);
		return new Map(
			[...layoutCells(desktopState.root, width, height).rects].map(([id, r]) => {
				const fit = coverFit({ x: r.x, y: r.y, width: r.cols, height: r.rows }, width, height, cover);
				return [id, fit ? { cols: fit.cols, rows: fit.rows } : { cols: r.cols, rows: r.rows }];
			}),
		);
	}, [dividerDragging, controlLayout, zoomedPaneId, desktopState.root, currentCover]);
	const controlModeContext: ControlModeContext = {
		// A zoomed pane is the whole window; the layout still carries the split
		// it will return to.
		paneSize: (blockId: string) =>
			blockId === zoomedPaneId && controlLayout
				? {
						cols: paneFits.get(blockId)?.cols ?? controlLayout.width,
						rows: paneFits.get(blockId)?.rows ?? controlLayout.height,
					}
				: (predictedPaneSizes?.get(blockId) ?? paneSizes.get(blockId)),
		paneFit: (blockId: string) => paneFits.get(blockId),
		getControlConfig: (blockId: string): ControlModeConfig | undefined => {
			return {
				blockId,
				sendInput: (data: string) => {
					if (controlTerminalRef.current.isConnected) {
						controlTerminalRef.current.sendInput(blockId, data);
					}
				},
				registerOnViewport: (callback) => {
					const stop = viewports.listen(blockId, callback);
					// Always request a fresh viewport when a Terminal mounts, in case
					// it joined after the initial viewport was sent.
					if (controlTerminalRef.current.isConnected) {
						controlTerminalRef.current.requestViewport(
							blockId,
							viewports.offset(blockId),
						);
					}
					return stop;
				},
				isConnected: controlTerminal.isConnected,
				claimActive: () => {
					controlTerminalRef.current.claimActiveSize();
				},
				onResize: () => {
					// Individual pane resize triggers total container size calculation.
					// The resize message must carry the TOTAL window size, not per-pane.
					sendControlResize();
				},
				forceResize: (cols: number, rows: number) => {
					if (!controlTerminalRef.current.isConnected) return;
					// forceResize sets the WHOLE client size. That is only correct when a
					// single pane fills the window (pane size == client size). With
					// multiple panes, a per-pane proposal (~1/N of the width) must NOT be
					// sent as the client size — doing so collapses the layout and the
					// client oscillates violently between one pane's width and the real
					// window width. Let normal convergence (sendControlResize + the ±3
					// tolerance) reconcile the per-pane rounding instead.
					if (getAllPaneIds(desktopStateRef.current.root).length > 1) return;
					// Send the requested geometry without consulting the dedup cache;
					// this is the escape hatch when the server's pane size disagrees
					// with what we last sent (e.g. a stale size held it stuck).
					// A pane too new to measure has not been drawn at a size yet, so
					// it cannot be stuck at one; the resize its layout is followed
					// by carries the cover it will be measured to.
					if (keyboardOverPanesRef.current && !panesMeasured(desktopStateRef.current.root)) {
						sendControlResize();
						return;
					}
					// `cols` x `rows` is what fits the pane; the cover comes off it on the server.
					const out = sizeToSend(cols, rows, desktopStateRef.current.root);
					lastSentSizeRef.current = out;
					deviceSizeRef.current = out;
					sentWithKeyboardRef.current = keyboardKey();
					controlTerminalRef.current.resize(out.cols, out.rows, undefined, out.cover);
				},
				scrollBy: (lines: number) => {
					if (!controlTerminalRef.current.isConnected) return;
					const next = viewports.scrollBy(blockId, lines);
					if (next !== null) {
						controlTerminalRef.current.requestViewport(blockId, next);
					}
				},
				scrollToLive: () => {
					if (!controlTerminalRef.current.isConnected) return;
					if (viewports.scrollToLive(blockId)) {
						controlTerminalRef.current.requestViewport(blockId, 0);
					}
				},
				refreshViewport: () => {
					if (!controlTerminalRef.current.isConnected) return;
					controlTerminalRef.current.requestViewport(
						blockId,
						viewports.offset(blockId),
					);
				},
				getScrollState: () => ({
					offset: viewports.offset(blockId),
					historySize: viewports.historySize(blockId),
				}),
				coveredBy: () => keyboardCoverRef.current?.getBoundingClientRect() ?? null,
				fit: () => paneFitsRef.current.get(blockId),
				size: () => paneSizesRef.current.get(blockId),
			};
		},
		zoomPane: (blockId: string) => {
			console.log(`[zoom] ${blockId} (current=${zoomedPaneId})`);
			// Send explicit intent only; the zoom state flips when the server's
			// layout push confirms it, so all clients stay in sync.
			controlTerminalRef.current.zoomPane(blockId, zoomedPaneId !== blockId);
		},
		onCopyPrompt: (text: string) => {
			// A pane showing its chat has no terminal input on screen: the text
			// goes to the chat's composer, where it will be sent from.
			const pane = headerBlockIdRef.current;
			if (chatOpenPanes.has(pane)) {
				chatInsertIdRef.current += 1;
				setChatInsert({ blockId: pane, text, id: chatInsertIdRef.current });
				return;
			}
			if (docksKeyboard) {
				setShowKeyboard(true);
				tabletKeyboardRef.current?.setInputText(text);
			} else if (isMobile) {
				terminalRefs.current
					.get(activePaneRef.current)
					?.setInputText?.(text);
			} else {
				navigator.clipboard.writeText(text).catch(() => {});
			}
		},
		// The phone's list is the app's own screen: it decides which session is
		// open, which is more than picking one for a pane.
		onShowSessions: isMobile
			? onShowSessionList
			: () => setShowSessionModal(true),
		sessionListShown: isMobile ? sessionListOpen : showSessionModal,
		keyboardBox,
		chatRequest,
		chatInsert,
		onChatInsertApplied: (id: number) =>
			setChatInsert((cur) => (cur?.id === id ? null : cur)),
		onChatOpenChange: handleChatOpenChange,
	};

	// Moving blocks. The drag reads its surroundings through a ref because it is
	// made once and lives across every render of this.
	const controlApiSession = apiSessions.find((s) => sessionKeyOf(s) === controlSessionKey) ?? null;
	const rootRef = useRef<HTMLDivElement>(null);
	const moveEnvRef = useRef<DragEnv>(null as unknown as DragEnv);
	moveEnvRef.current = {
		root: rootRef.current,
		stage: paneContainerRef.current,
		session: controlApiSession,
		sessions: apiSessions,
		zoomed: zoomedPaneId !== null,
		t,
	};
	const [moveDrag] = useState(() => new MoveDrag(() => moveEnvRef.current));
	useEffect(() => () => moveDrag.dispose(), [moveDrag]);
	const moving = useSyncExternalStore(moveDrag.subscribe, () => moveDrag.get() !== null);
	useEffect(() => {
		setDisplayedSession(controlSessionKey);
		// A menu is for a block on screen: one left open while the session
		// changed would come back over the next visit, about nothing in view.
		if (getMoveUi().menu) closeMoveUi();
	}, [controlSessionKey]);
	// A zoomed block hides where the moved one went. The phone always zooms.
	useEffect(
		() =>
			onMoved((sessionKey) => {
				const zoomed = zoomedPaneIdRef.current;
				if (isMobileRef.current || !zoomed || sessionKey !== moveEnvSessionKey(moveEnvRef.current)) return;
				controlTerminalRef.current.zoomPane(zoomed, false);
			}),
		[],
	);
	const moveByKey = useCallback((side: Side) => {
		const { session, stage, zoomed, t } = moveEnvRef.current;
		const blockId = activePaneRef.current;
		const windowId = session?.blocks?.find((b) => b.blockId === blockId)?.windowId;
		if (!session || !windowId || !stage) return;
		const other = neighbour(zoomed ? areasOf(session, windowId) : paneRects(stage), blockId, side);
		const goal: MoveGoal = other
			? { kind: "swap", session, blockId: other }
			: { kind: "edge", session, windowId, side };
		const subject = { kind: "block", session, blockId } as const;
		if (judge(subject, goal, t).ok) void commitMove(subject, goal);
		else showMoveNotice(t(session.main ? "move.refuse.outOfMain" : "move.refuse.edge"), true);
	}, []);
	const openMenuFor = useCallback((blockId: string) => {
		const key = moveEnvSessionKey(moveEnvRef.current);
		if (!key || moveEnvRef.current.session?.main) return;
		(isMobileRef.current ? openBlockMenu : openMoveSheet)({ sessionKey: key, blockId });
	}, []);
	// A phone's menu is for the session on screen, the main's included: it holds
	// the files, the dashboard and the reload as well as the block's own rows.
	const openPhoneMenu = (blockId: string) => {
		if (activeSession) openBlockMenu({ sessionKey: sessionKeyOf(activeSession), blockId });
	};
	controlModeContext.onBlockMenu = isMobile ? openPhoneMenu : openMenuFor;
	controlModeContext.onGripPress = (e, blockId) => {
		const { session } = moveEnvRef.current;
		if (session && !session.main) moveDrag.press(e, { kind: "block", session, blockId });
	};
	const windowRequest = useCallback((windowId: string | null) => {
		const { session } = moveEnvRef.current;
		if (!session) return;
		const base = `/api/sessions/${encodeURIComponent(session.id)}/windows`;
		const [path, init]: [string, RequestInit] = windowId
			? [`${base}/${encodeURIComponent(windowId)}`, { method: "PATCH", body: JSON.stringify({ active: true }) }]
			: [base, { method: "POST" }];
		sessionFetch(session, peersRef.current, path, {
			...init,
			headers: { "Content-Type": "application/json" },
		})
			.then((res) => {
				if (!res.ok) throw new Error(`status ${res.status}`);
			})
			.catch((err) => console.error("Window request failed:", err));
	}, []);

	// Started with nothing to show: the list to pick from, in place of an empty
	// pane. A phone's is the app's to open.
	useEffect(() => {
		if (!isMobile && !controlSessionKey && !activeSessionKey) setShowSessionModal(true);
	}, []);
	// The first load knows this server's sessions alone, so whether remembered
	// panes are on another's lost one is told by the first list that has it.
	// One in no list is left below, and that also counts as nothing to show.
	const restoredKeyRef = useRef(isMobile ? null : controlSessionKey);
	useEffect(() => {
		const restored = restoredKeyRef.current;
		if (!restored) return;
		if (controlSessionKey === restored && !controlApiSession) return;
		restoredKeyRef.current = null;
		if (controlSessionKey === restored) {
			if (controlApiSession?.state !== "lost") return;
			setDesktopState((prev) => leaveLostSession(prev, restored, activeSessionKey));
		} else if (controlSessionKey) return;
		if (!activeSessionKey) setShowSessionModal(true);
	}, [controlSessionKey, controlApiSession, activeSessionKey]);

	// A session that is gone for good would leave "Connecting..." on screen for
	// ever. Missing from a list that does hold its server's other sessions is
	// the evidence; a server that is away has no list at all.
	const controlGone =
		!!controlSessionKey &&
		!controlApiSession &&
		apiSessions.some((s) => samePeerId(s.peerId, controlPeerId));
	useEffect(() => {
		if (!controlGone || !controlSessionKey) return;
		const timer = window.setTimeout(() => {
			if (isMobile) {
				onShowSessionList?.();
				return;
			}
			leftSessionKeyRef.current = controlSessionKey;
			setDesktopState(createInitialState(null));
		}, GONE_MS);
		return () => window.clearTimeout(timer);
	}, [controlGone, controlSessionKey, isMobile]);

	const activeIsMainRef = useRef(false);
	const handleSplit = useCallback((direction: "horizontal" | "vertical") => {
		// The shortcut reaches here with the buttons hidden on the main.
		if (activeIsMainRef.current) return;
		const activeId = headerBlockIdRef.current;
		const dir = direction === "horizontal" ? "h" : "v";
		controlTerminalRef.current.splitPane(activeId, dir);
		// The server responds with a layout message
	}, []);

	const handleClosePane = useCallback((blockId?: string) => {
		const targetId = blockId || headerBlockIdRef.current;
		controlTerminalRef.current.closePane(targetId);
		// The server responds with a layout message
	}, []);

	// Handle paste (text or image)
	const handlePaste = useCallback(async () => {
		const pasteText = async (text: string) => {
			if (text) {
				const ref = terminalRefs.current?.get(headerBlockIdRef.current);
				ref?.sendInput(text);
			}
		};

		try {
			// Try to read clipboard items (for images)
			const items = await navigator.clipboard.read();
			let handled = false;
			for (const item of items) {
				// Check for image
				const imageType = item.types.find((t) => t.startsWith("image/"));
				if (imageType) {
					const blob = await item.getType(imageType);
					const result = await uploadImage(
						blob,
						getActivePeerId(),
						"clipboard-image.png",
					);
					if (result.ok && result.path) {
						const ref = terminalRefs.current?.get(headerBlockIdRef.current);
						ref?.sendInput(imagePastePayload(result.path));
					} else {
						console.error("Upload failed:", result.error);
						showToast({ text: t("files.uploadFailed", { error: result.error ?? "" }), error: true });
					}
					return;
				}

				// Check for text
				if (item.types.includes("text/plain")) {
					const blob = await item.getType("text/plain");
					const text = await blob.text();
					await pasteText(text);
					handled = true;
					break;
				}
			}
			// If no items were handled, try readText as fallback
			if (!handled) {
				const text = await navigator.clipboard.readText();
				await pasteText(text);
			}
		} catch {
			// Fallback to readText for browsers that don't support clipboard.read()
			try {
				const text = await navigator.clipboard.readText();
				await pasteText(text);
			} catch (err) {
				console.error("Clipboard read failed:", err);
			}
		}
	}, []);

	const handleFocusNavigation = useCallback(
		(key: string) => {
			const { root, activePane } = desktopStateRef.current;
			const allPanes = getAllPaneIds(root);
			const currentIndex = allPanes.indexOf(activePane);
			if (currentIndex === -1) return;

			let nextIndex = currentIndex;
			if (key === "ArrowLeft" || key === "ArrowUp") {
				nextIndex = (currentIndex - 1 + allPanes.length) % allPanes.length;
			} else {
				nextIndex = (currentIndex + 1) % allPanes.length;
			}

			// The same path as a click: moving only the keyboard's focus left the
			// active block behind, and a split or close then acted on that one.
			handleFocusPaneRef.current(allPanes[nextIndex]);
			terminalRefs.current.get(allPanes[nextIndex])?.focus();
		},
		[],
	);

	// What the last number to name a lost session is bringing back. Coming back
	// moves the sessions after it, and the number pressed again would name another.
	const numberedRef = useRef<{ index: number; session: ExtendedSessionResponse } | null>(null);
	// Declared below, after what it is made of.
	const openInActivePaneRef = useRef<(session: ExtendedSessionResponse) => Promise<boolean>>(async () => false);

	// Keyboard shortcuts. Which chord means what is `matchDesktopShortcut`'s;
	// what each one does to this layout is here.
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			const shortcut = matchDesktopShortcut(e);
			if (!shortcut) return;
			// On a Mac this chord selects by the word in a text being written.
			if (shortcut.kind === "move-block" && isWriting(e.target)) return;
			e.preventDefault();
			const activeTerminal = () =>
				terminalRefs.current?.get(headerBlockIdRef.current);

			switch (shortcut.kind) {
				case "focus-pane":
					handleFocusNavigation(shortcut.key);
					return;
				case "move-block":
					moveByKey(shortcut.side);
					return;
				case "move-sheet":
					openMenuFor(headerBlockIdRef.current);
					return;
				case "undo-move":
					void undoMove();
					return;
				case "split":
					handleSplit(shortcut.direction);
					return;
				case "close-block":
					// The server refuses a window's last pane; there is nothing to ask.
					if (getAllPaneIds(desktopStateRef.current.root).length > 1) {
						setCloseRequest(headerBlockIdRef.current);
					}
					return;
				case "copy": {
					// With no selection the browser's own copy is still suppressed and
					// the key left to xterm, which sends it on to the pane as SIGINT.
					const selection = activeTerminal()?.getSelection();
					if (selection) {
						navigator.clipboard.writeText(selection).catch((err) => {
							console.error("Clipboard write failed:", err);
						});
					}
					return;
				}
				case "paste":
					handlePaste();
					return;
				case "font-size":
					activeTerminal()?.changeFontSize(shortcut.delta);
					return;
				case "font-size-reset": {
					const ref = activeTerminal();
					if (ref) ref.changeFontSize(loadDefaultFontSize() - ref.getFontSize());
					return;
				}
				case "toggle-session-modal":
					setShowSessionModal((prev) => !prev);
					return;
				case "toggle-dashboard":
					setShowDashboard((prev) => !prev);
					return;
				case "resize-block":
					controlTerminalRef.current.adjustPane(
						activePaneRef.current,
						shortcut.direction,
						shortcut.amount,
					);
					return;
				case "equalize-blocks": {
					const root = desktopStateRef.current.root;
					const dir =
						root.type === "split" && root.direction === "vertical"
							? "vertical"
							: "horizontal";
					controlTerminalRef.current.equalizePanes(dir);
					return;
				}
				case "reload":
					void nukeClientCache();
					return;
				case "switch-session": {
					// Held down, it would go on to whatever takes the number next.
					if (e.repeat) return;
					// Numbered as the list shows them, which leaves out a peer's main.
					const session = sessions.filter((s) => !isPeerMain(s))[shortcut.index];
					const pressedAgain = numberedRef.current?.index === shortcut.index ? numberedRef.current.session : null;
					if (pressedAgain || session?.state === "lost") {
						// Until the list comes, one that was open can have been resumed since.
						const lost = pressedAgain ?? apiSessions.find((s) => sessionKeyOf(s) === sessionKeyOf(session));
						if (!lost) return;
						const numbered = { index: shortcut.index, session: lost };
						numberedRef.current = numbered;
						void openInActivePaneRef.current(lost).finally(() => {
							if (numberedRef.current === numbered) numberedRef.current = null;
						});
						return;
					}
					if (!session) return;
					chooseSession();
					setDesktopState((prev) => ({
						...prev,
						root: updateSessionKey(
							prev.root,
							prev.activePane,
							makeSessionKey(session.id, session.peerId),
						),
					}));
					return;
				}
			}
		};

		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [
		sessions,
		apiSessions,
		handleClosePane,
		handleFocusNavigation,
		handlePaste,
		handleSplit,
	]);

	// What the keyboard over the panes sends and shows
	const handleKeyboardSend = useCallback((char: string): boolean => {
		if (!controlTerminalRef.current.isConnected) return false;
		const ref = terminalRefs.current?.get(headerBlockIdRef.current);
		if (!ref) return false;
		ref.sendInput(char);
		return true;
	}, []);

	// The word being composed is drawn by the focused pane's terminal, and the
	// system keyboard types into its field. Each is taken back from the terminal
	// it was given to, held itself: focus may have moved on, and a phone's one
	// terminal goes on to the next pane, so its old pane's id finds nothing.
	const preeditTerminalRef = useRef<TerminalRef | null>(null);
	const handleKeyboardReading = useCallback((text: string) => {
		const terminal = terminalRefs.current?.get(headerBlockIdRef.current) ?? null;
		if (preeditTerminalRef.current !== terminal) preeditTerminalRef.current?.setPreedit("");
		terminal?.setPreedit(text);
		preeditTerminalRef.current = text ? terminal : null;
	}, []);

	const keyboardCursorText = useCallback(
		() => terminalRefs.current?.get(headerBlockIdRef.current)?.cursorText() ?? null,
		[],
	);

	const systemTerminalRef = useRef<TerminalRef | null>(null);
	const handleSystemKeyboard = useCallback((on: boolean) => {
		const terminal = on ? (terminalRefs.current?.get(headerBlockIdRef.current) ?? null) : systemTerminalRef.current;
		systemTerminalRef.current = on ? terminal : null;
		terminal?.systemKeyboard(on);
	}, []);

	const handleFilePicker = useCallback(() => {
		fileInputRef.current?.click();
	}, []);

	const handleFileSelect = useCallback(
		async (e: React.ChangeEvent<HTMLInputElement>) => {
			const file = e.target.files?.[0];
			if (!file) return;

			e.target.value = "";
			setIsUploading(true);

			try {
				const result = await uploadImage(file, getActivePeerId());
				if (result.ok && result.path) {
					const ref = terminalRefs.current?.get(headerBlockIdRef.current);
					ref?.sendInput(imagePastePayload(result.path));
				} else {
					console.error("Upload failed:", result.error);
					showToast({ text: t("files.uploadFailed", { error: result.error ?? "" }), error: true });
				}
			} finally {
				setIsUploading(false);
			}
		},
		[getActivePeerId, t],
	);

	const handleFocusPane = useCallback((blockId: string) => {
		// A stale selection on the other panes only: the press that focuses this
		// one has already started a selection of its own.
		for (const [id, ref] of terminalRefs.current) {
			if (id !== blockId) ref?.clearSelection();
		}
		setDesktopState((prev) => ({ ...prev, activePane: blockId }));
		controlTerminalRef.current.selectPane(blockId);
	}, []);
	// Reached from an effect declared above this point.
	const handleFocusPaneRef = useRef(handleFocusPane);
	handleFocusPaneRef.current = handleFocusPane;

	const handleSelectSessionForPane = useCallback(
		(blockId: string, sessionKey?: string) => {
			if (!sessionKey) return;
			chooseSession();

			// All panes belong to one workspace (session).
			// Update ALL panes' sessionKey so controlSessionKeyOf() returns the new
			// session, triggering control WebSocket reconnection to the new session.
			setDesktopState((prev) => ({
				...prev,
				root: updateAllSessionKeys(prev.root, sessionKey),
				// A session that took time to come back can outlive the pane it was
				// asked for in.
				activePane: getAllPaneIds(prev.root).includes(blockId) ? blockId : prev.activePane,
			}));
			// Clear stale layout so the new session's layout takes effect
			setControlLayout(null);
			viewports.forgetPositions();
			lastSentSizeRef.current = null;
		},
		[],
	);

	// True when at least one ratio change happened during the current drag, so
	// drag-end knows whether there is anything to sync to the server.
	const dividerDragDirtyRef = useRef(false);

	// During a drag, only the local (optimistic) tree updates — nothing is
	// sent. On release, handleSplitDragStateChange syncs the ratios once.
	const handleSplitRatioChange = useCallback(
		(nodeId: string, dividerIndex: number, { pos, length, direction }: DividerMove) => {
			dividerDragDirtyRef.current = true;
			setDesktopState((prev) => {
				const cell = cellSize(terminalRefs.current ?? new Map());
				const drag: DividerDrag = {
					pos,
					length,
					inset: paneInsetPx(direction),
					min:
						direction === "horizontal"
							? MIN_PANE_CELLS.cols * (cell?.width ?? 8)
							: MIN_PANE_CELLS.rows * (cell?.height ?? 18),
				};
				return { ...prev, root: dragDivider(prev.root, nodeId, dividerIndex, drag) };
			});
		},
		[],
	);

	const handleSplitDragStateChange = useCallback(
		(active: boolean) => {
			dividerDragActiveRef.current = active;
			setDividerDragging(active);
			if (active) return;
			// Drag ended. Any tree deferred mid-drag predates the final ratios —
			// drop it; the layout push answering set-split-ratios supersedes it.
			pendingControlTreeRef.current = null;
			const dirty = dividerDragDirtyRef.current;
			dividerDragDirtyRef.current = false;
			if (!dirty || !controlTerminalRef.current.isConnected) return;
			// Each split lands on whole cells, as the server will count them: the
			// share sent is one the server rounds back to the cells the drag
			// showed, and the boxes on screen take those proportions now rather
			// than when the layout comes back.
			const layout = controlLayoutRef.current;
			const cells = layout
				? layoutCells(desktopStateRef.current.root, layout.width, layout.height).splits
				: null;
			const onCells = (node: PaneNode): PaneNode => {
				if (node.type !== "split") return node;
				const children = node.children.map(onCells);
				const split = node.children.length === 2 ? cells?.get(node.id) : undefined;
				if (!split) return { ...node, children };
				const share = shareForCells(split);
				return { ...node, children, ratio: [share * 100, 100 - share * 100], cells: split.usable + 1, share };
			};
			const root = onCells(desktopStateRef.current.root);
			desktopStateRef.current = { ...desktopStateRef.current, root };
			setDesktopState((prev) => ({ ...prev, root: onCells(prev.root) }));
			// A boundary drag renormalizes several splits, so sync ALL split
			// ratios in one atomic relayout — idempotent, no diffing needed. Each
			// split is identified for the server by one leaf from each side:
			// their lowest common ancestor is exactly that split, which sidesteps
			// the "deepest same-direction ancestor" ambiguity of pane-size-based
			// resizing (h[h[A,B],C]'s outer divider is unreachable per-pane).
			const entries: Array<{
				paneA: string;
				paneB: string;
				dir: "h" | "v";
				ratio: number;
			}> = [];
			const collect = (node: PaneNode): void => {
				if (node.type !== "split") return;
				node.children.forEach(collect);
				if (node.children.length !== 2) return; // server splits are binary
				const paneA = firstLeafId(node.children[0]);
				const paneB = firstLeafId(node.children[1]);
				const share = (node.ratio[0] ?? 50) / 100;
				if (!paneA || !paneB || !Number.isFinite(share)) return;
				entries.push({
					paneA,
					paneB,
					dir: node.direction === "horizontal" ? "h" : "v",
					ratio: clampSplitShare(share),
				});
			};
			collect(desktopStateRef.current.root);
			// The keyboard may have come to reach other panes under the drag,
			// which nothing sent while the divider was held. Its cover over the
			// boxes as let go goes with the ratios, or each pane it now reaches
			// is resized twice: to the ratios, then to the cover.
			const last = lastSentSizeRef.current;
			// Beside the panes the keyboard has not moved, and the cover sent last
			// is still the one it would have over them.
			const cover = last ? (keyboardBesideActiveRef.current ? last.cover : currentCover(last.cols, last.rows, root)) : undefined;
			const coverChanged = !!last && !sameCover(last.cover, cover);
			if (coverChanged && last) lastSentSizeRef.current = { ...last, cover };
			controlTerminalRef.current.setSplitRatios(entries.slice(0, 32), coverChanged ? (cover ?? null) : undefined);
			// Once the layout answering the ratios has landed, so the size
			// measured is the real one.
			window.setTimeout(() => sendControlResize(), 300);
		},
		[sendControlResize, currentCover],
	);

	// What is actually on screen. The rule, and the reason a phone does not wait
	// for the server's zoom to narrow it, are in `utils/pane-display.ts`.
	const displayRoot = useMemo(
		() =>
			displayedPaneRoot(desktopState.root, {
				activePane: desktopState.activePane,
				zoomedPaneId,
				isMobile,
			}),
		[desktopState.root, desktopState.activePane, zoomedPaneId, isMobile],
	);

	// The panes the phone's tab bar offers, in tree order.
	const mobilePaneIds = useMemo(
		() => (isMobile ? getAllPaneIds(desktopState.root) : []),
		[isMobile, desktopState.root],
	);

	// The pane on screen is drawn at the size of the whole window, so the server
	// has to agree that it *is* the whole window - which is what the zoom asks
	// for. The rendering does not wait for that answer (see `pane-display.ts`);
	// this keeps asking until it arrives.
	//
	// It has to keep asking rather than ask once. `zoom-pane` is dropped without
	// error when the socket is not open, and the zoom is server state any other
	// client can change - a desktop on the same workspace unzooms, and this
	// phone is left sized for a pane it no longer has. Neither surfaces as an
	// error, only as a terminal wrapping at the wrong width, so checking and
	// re-asserting is the only way to notice.
	useEffect(() => {
		if (!isMobile || !controlTerminal.isConnected) return;
		if (mobilePaneIds.length <= 1) return;
		// The pane the tree actually draws, which is not always the focused one:
		// a stale id resolves to the first leaf rather than to a split.
		const shown = displayRoot.id;
		if (zoomedPaneId === shown) return;
		controlTerminalRef.current.zoomPane(shown, true);
		const timer = window.setInterval(() => {
			if (zoomedPaneIdRef.current === shown) return;
			controlTerminalRef.current.zoomPane(shown, true);
		}, 2000);
		return () => window.clearInterval(timer);
	}, [
		isMobile,
		displayRoot,
		mobilePaneIds,
		zoomedPaneId,
		controlTerminal.isConnected,
	]);

	const [pendingPaneFocus, setPendingPaneFocus] = useState<string | null>(null);
	const appliedPaneFocusRef = useRef(0);
	useEffect(() => {
		if (
			!paneFocusRequest ||
			paneFocusRequest.requestId === appliedPaneFocusRef.current
		)
			return;
		appliedPaneFocusRef.current = paneFocusRequest.requestId;
		setPendingPaneFocus(paneFocusRequest.blockId);
	}, [paneFocusRequest]);
	// One that never turns up must not take the focus when it is opened later.
	useEffect(() => {
		if (!pendingPaneFocus) return;
		const timer = window.setTimeout(() => setPendingPaneFocus(null), 15_000);
		return () => window.clearTimeout(timer);
	}, [pendingPaneFocus]);
	// Pane ids repeat across workspaces (`%1` is in most of them), so finding
	// the pane in the tree is not evidence the tree is the right session's: a
	// request made while opening a session matched the one being left, and the
	// focus went out before the subscribe it depended on.
	const paneFocusReady = controlTerminal.connectedSessionId === controlSessionId;
	useEffect(() => {
		if (!pendingPaneFocus || !paneFocusReady) return;
		if (!findPaneById(desktopState.root, pendingPaneFocus)) return;
		setPendingPaneFocus(null);
		handleFocusPaneRef.current(pendingPaneFocus);
		// With another pane zoomed the one asked for would take the keys unseen.
		const zoomed = zoomedPaneIdRef.current;
		if (!isMobile && zoomed && zoomed !== pendingPaneFocus) {
			controlTerminalRef.current.zoomPane(pendingPaneFocus, true);
		}
	}, [pendingPaneFocus, desktopState.root, paneFocusReady, isMobile]);

	// A reload restores whatever the server had zoomed. Follow it once so the
	// tab bar marks the pane that is actually on screen; after that the bar owns
	// the choice again.
	const followedMobileZoomRef = useRef<string | null>(null);
	useEffect(() => {
		if (!isMobile || !zoomedPaneId) return;
		if (followedMobileZoomRef.current === zoomedPaneId) return;
		followedMobileZoomRef.current = zoomedPaneId;
		setDesktopState((prev) =>
			prev.activePane === zoomedPaneId
				? prev
				: { ...prev, activePane: zoomedPaneId },
		);
	}, [isMobile, zoomedPaneId]);

	// "Ask the main to fix this" from a space: the main is being brought to the
	// front as this arrives, so the text waits until its pane is active, with its
	// chat open, before it goes into the composer.
	const [pendingMainInsert, setPendingMainInsert] = useState<MainChatInsertDetail | null>(null);
	useEffect(() => {
		const onInsert = (e: Event) => setPendingMainInsert((e as CustomEvent<MainChatInsertDetail>).detail);
		window.addEventListener(MAIN_CHAT_INSERT_EVENT, onInsert);
		return () => window.removeEventListener(MAIN_CHAT_INSERT_EVENT, onInsert);
	}, []);
	useEffect(() => {
		if (!pendingMainInsert) return;
		const blockId = desktopState.activePane;
		const pane = findPaneById(desktopState.root, blockId);
		if (pane?.type !== "terminal" || !pane.sessionKey) return;
		const target = parseSessionKey(pane.sessionKey);
		if (target.id !== pendingMainInsert.workspaceId || !samePeerId(target.peerId, pendingMainInsert.peerId)) return;
		if (!chatOpenPanes.has(blockId)) {
			requestPaneChat(blockId, true);
			return;
		}
		chatInsertIdRef.current += 1;
		setChatInsert({ blockId, text: pendingMainInsert.text, id: chatInsertIdRef.current });
		setPendingMainInsert(null);
	}, [pendingMainInsert, desktopState.activePane, desktopState.root, chatOpenPanes, requestPaneChat]);

	// Get active session for file viewer — the pane's composite key carries the
	// owning peer, so a same-name session on another peer can't match.
	const activePane = findPaneById(desktopState.root, desktopState.activePane);
	const activePaneSessionKey =
		activePane?.type === "terminal" ? activePane.sessionKey : null;
	const activePaneTarget = activePaneSessionKey
		? parseSessionKey(activePaneSessionKey)
		: null;
	const activeSession = activePaneTarget
		? (sessions.find(
				(s) =>
					s.id === activePaneTarget.id &&
					samePeerId(s.peerId, activePaneTarget.peerId),
			) ?? null)
		: null;
	activeIsMainRef.current = !!activeSession?.main;
	paneSessionKeyRef.current = activePaneSessionKey;
	/** The session the file viewer was last opened for or followed to. */
	const followedSessionKeyRef = useRef<string | null>(activePaneSessionKey);
	// Another session is on screen and its directory is not known yet. The open
	// viewer is still the last one's, maybe on another machine, and would save
	// there under this one's name.
	const filesAwaitDir = followedSessionKeyRef.current !== activePaneSessionKey && !sessionDir(activeSession);

	// The phone's back gesture closes what is on top rather than leaving the app.
	// Once something has been opened there is always a history entry to pop, and
	// the handler pushes a new one each time so the trap stays armed.
	//
	// Desktop and tablet are left alone: nothing here ever pushes on those, so
	// back has always walked out of the app and this would silently change that.
	// Files sit beside the panes from the width the viewer lays out in two
	// columns (`FileViewer`'s own test); below it they cover the screen.
	const filesDocked = !isMobile && viewportWidth >= FILES_DOCK_MIN_PX;
	const fileViewerVisible =
		!!activeFileViewerDir && fileViewerOpenDirs.has(activeFileViewerDir) && (filesDocked || !filesAwaitDir);
	// Files and the dashboard side by side need their least widths and the
	// panes' together. Short of that, the one opened last stays.
	const lastPanelRef = useRef<"files" | "dashboard" | null>(null);
	useLayoutEffect(() => {
		if (fileViewerVisible) lastPanelRef.current = "files";
	}, [fileViewerVisible]);
	useLayoutEffect(() => {
		if (showDashboard) lastPanelRef.current = "dashboard";
	}, [showDashboard]);
	useLayoutEffect(() => {
		if (!filesDocked || !fileViewerVisible || !showDashboard) return;
		if (viewportWidth >= BOTH_PANELS_MIN_PX) return;
		if (lastPanelRef.current === "dashboard" && activeFileViewerDir) {
			closeFileViewer(activeFileViewerDir);
		} else {
			setShowDashboard(false);
		}
	}, [filesDocked, fileViewerVisible, showDashboard, viewportWidth, activeFileViewerDir, closeFileViewer]);
	// The pane that keyboard types into, once the session list has
	// described it: the one the header acts on, which is the one on screen.
	const keyboardBlock = docksKeyboard
		? activeSession?.blocks?.find((p) => p.blockId === headerBlockId)
		: undefined;
	const keyboardPane = keyboardBlock
		? {
				blockId: keyboardBlock.blockId,
				agent: keyboardBlock.agent,
				cwd: keyboardBlock.currentPath ?? activeSession?.currentPath,
			}
		: undefined;
	const chatPaneOnScreen = chatOpenPanes.has(desktopState.activePane)
		? desktopState.activePane
		: null;

	// A phone's list, dashboard and files take the whole screen, the keyboard's too.
	const phonePageOpen = isMobile && (!!sessionListOpen || showDashboard || fileViewerVisible);
	// A chat's field asks for the slot while it has the focus: its keyboard is
	// drawn there, and the terminal's is not.
	const [chatClaims, setChatClaims] = useState<ReadonlySet<string>>(() => new Set());
	const [chatKeyboardEl, setChatKeyboardEl] = useState<HTMLElement | null>(null);
	const claimChatKeyboard = useCallback((id: string, on: boolean) => {
		setChatClaims((prev) => {
			if (prev.has(id) === on) return prev;
			const next = new Set(prev);
			if (on) next.add(id);
			else next.delete(id);
			return next;
		});
	}, []);
	const chatKeyboardHost = useMemo<DockedKeyboardHost | null>(
		() => (docksKeyboard ? { el: chatKeyboardEl, claim: claimChatKeyboard } : null),
		[docksKeyboard, chatKeyboardEl, claimChatKeyboard],
	);
	useEffect(() => {
		publishDockedKeyboardHost(chatKeyboardHost);
		return () => publishDockedKeyboardHost(null);
	}, [chatKeyboardHost]);
	const chatKeyboardUp = docksKeyboard && chatClaims.size > 0;
	const keyboardShown =
		docksKeyboard && !phonePageOpen && (chatKeyboardUp || (showKeyboard && !chatPaneOnScreen));
	// One keyboard in the slot, so one control for it: on a pane showing its
	// chat the control opens and closes the chat's keyboard, which lives as
	// long as its field has the focus.
	const showSlotKeyboard = () => {
		if (!chatPaneOnScreen) {
			setShowKeyboard(true);
			return;
		}
		document
			.querySelector<HTMLTextAreaElement>(
				`[data-block-id="${CSS.escape(chatPaneOnScreen)}"] [data-chat-field]`,
			)
			?.focus();
	};
	const hideSlotKeyboard = () => {
		if (chatKeyboardUp) {
			const focused = document.activeElement;
			if (focused instanceof HTMLElement) focused.blur();
			return;
		}
		if (keyboardShown) countPutAway("button");
		setShowKeyboard(false);
	};
	const toggleSlotKeyboard = () => (keyboardShown ? hideSlotKeyboard() : showSlotKeyboard());
	// The phone's bar keeps to the pane keyboard: it also puts that keyboard
	// away when the phone is turned upright, which must not take the focus from
	// a chat field being typed into.
	controlModeContext.dockedKeyboard = phoneLandscape
		? { shown: showKeyboard, show: () => setShowKeyboard(true), hide: () => setShowKeyboard(false) }
		: undefined;
	// The dashboard is the one thing beside the panes the keyboard may sit over.
	// On the right, open files stand between the two; below the panes rather
	// than over them, it has their column alone.
	const dashboardBeside =
		showDashboard && filesDocked && layoutCoverApplied && (dashboardSide === "left" || !fileViewerVisible);
	useEffect(() => {
		const column = paneColumnRef.current;
		const row = panelRowRef.current;
		const keyboard = keyboardElRef.current;
		if (!keyboardShown || !column || !row || !keyboard) {
			setKeyboardRegion(null);
			return;
		}
		const measure = () => {
			// The column's own edges, reaching to the row's on the dashboard's side.
			const c = column.getBoundingClientRect();
			const r = row.getBoundingClientRect();
			const left = dashboardBeside && dashboardSide === "left" ? r.left : c.left;
			const right = dashboardBeside && dashboardSide === "right" ? r.right : c.right;
			const next = {
				width: Math.round(right - left),
				offset: Math.round(left - c.left),
				height: Math.round(column.clientHeight),
				keyboard: Math.round(keyboard.offsetHeight),
			};
			setKeyboardRegion((prev) =>
				prev && prev.width === next.width && prev.offset === next.offset && prev.height === next.height && prev.keyboard === next.keyboard
					? prev
					: next,
			);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(column);
		observer.observe(row);
		observer.observe(keyboard);
		return () => observer.disconnect();
	}, [keyboardShown, dashboardBeside, dashboardSide]);
	// On a phone the strip that opens the keyboard goes as it comes up, and the
	// terminal gains the strip's rows. They are few enough to be taken for the
	// rounding a resize tolerates, so the next one is sent as measured.
	useEffect(() => {
		if (phoneLandscape && keyboardShown) lastSentSizeRef.current = null;
	}, [phoneLandscape, keyboardShown]);
	const keyboardInFlow = !layoutCoverApplied || keyboardBeside;
	const keyboardOverPanes = keyboardShown && !keyboardInFlow;
	// Read after the slot has settled where its region and spot put it.
	const boxOffsetRef = useRef(0);
	useEffect(() => {
		const el = keyboardElRef.current;
		if (!keyboardOverPanes || !el) {
			setKeyboardBox(null);
			return;
		}
		const frame = requestAnimationFrame(() => {
			const r = el.getBoundingClientRect();
			const next = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
			// The dashboard changing sides can move the panes under a keyboard that
			// stays where it is: a new box, for the chats to measure against again.
			const offset = keyboardRegion?.offset ?? 0;
			const panesMoved = boxOffsetRef.current !== offset;
			boxOffsetRef.current = offset;
			setKeyboardBox((prev) =>
				prev &&
				!panesMoved &&
				prev.left === next.left &&
				prev.top === next.top &&
				prev.right === next.right &&
				prev.bottom === next.bottom
					? prev
					: next,
			);
		});
		return () => cancelAnimationFrame(frame);
	}, [keyboardOverPanes, keyboardRegion, keyboardSpot, keyboardSize, viewportWidth]);
	useLayoutEffect(() => {
		keyboardOverPanesRef.current = keyboardOverPanes;
		keyboardBesideActiveRef.current = keyboardShown && layoutCoverApplied && keyboardBeside;
		keyboardCoverRef.current = keyboardOverPanes ? keyboardElRef.current : null;
	}, [keyboardOverPanes, keyboardShown, layoutCoverApplied, keyboardBeside]);
	// Moving the keyboard, or a change of its size, leaves the panes' boxes as
	// they are, so nothing else would send the new cover. A drag moves it only
	// once let go. Late enough for a layout behind the change to have been
	// applied, or the resize is skipped as pending.
	const keyboardSpotName = `${keyboardSpot.edge}-${keyboardSpot.align}`;
	const chatOpenKey = [...chatOpenPanes].sort().join();
	useEffect(() => {
		if (!docksKeyboard) return;
		const timer = window.setTimeout(() => sendControlResize(), 300);
		return () => window.clearTimeout(timer);
	}, [
		docksKeyboard,
		keyboardOverPanes,
		keyboardSpotName,
		keyboardSize,
		chatOpenKey,
		keyboardRegion?.keyboard,
		keyboardRegion?.width,
		keyboardRegion?.offset,
		sendControlResize,
	]);

	// The tree keeps the last session's panes until this one's layout arrives,
	// so only what the layout names is on screen. A tablet's files sit beside
	// the panes rather than over them.
	const panesCovered =
		(!filesDocked && fileViewerVisible) ||
		(isMobile ? sessionListOpen || showDashboard : showSessionModal);
	const panesOnScreen =
		layoutPanes?.sessionKey === controlSessionKey &&
		!panesCovered &&
		controlTerminal.connectedSessionId === controlSessionId
			? getAllPaneIds(displayRoot).filter((id) => layoutPanes.blockIds.includes(id))
			: [];
	const panesOnScreenKey = panesOnScreen.join();
	useEffect(() => {
		showPanes(panesOnScreenKey ? panesOnScreenKey.split(",") : []);
	}, [panesOnScreenKey]);
	useEffect(() => () => showPanes([]), []);
	useEffect(() => {
		if (!isMobile) return;
		const handlePopState = () => {
			if (sessionListOpen) {
				if (activeSessionKey) onCloseSessionList?.();
			} else if (fileViewerVisible) {
				if (activeFileViewerDir) closeFileViewer(activeFileViewerDir);
			} else if (chatPaneOnScreen) {
				requestPaneChat(chatPaneOnScreen, "back");
			}
			window.history.pushState({ view: "terminal" }, "", window.location.href);
		};
		window.addEventListener("popstate", handlePopState);
		return () => window.removeEventListener("popstate", handlePopState);
	}, [
		isMobile,
		activeSessionKey,
		sessionListOpen,
		onCloseSessionList,
		fileViewerVisible,
		activeFileViewerDir,
		closeFileViewer,
		chatPaneOnScreen,
		requestPaneChat,
	]);

	useEffect(() => {
		if (!isMobile) return;
		if (sessionListOpen || fileViewerVisible || chatPaneOnScreen) {
			window.history.pushState({ view: "overlay" }, "", window.location.href);
		}
	}, [isMobile, sessionListOpen, fileViewerVisible, chatPaneOnScreen]);

	// A file can be opened from the list before any session is. Put away, it
	// goes back to the list, as there is no session under it.
	useEffect(() => {
		if (isMobile && !activeSessionKey && !sessionListOpen && !fileViewerVisible && !showDashboard) onShowSessionList?.();
	}, [isMobile, activeSessionKey, sessionListOpen, fileViewerVisible, showDashboard, onShowSessionList]);

	// The pane the file browser's chat button would switch, when an agent is
	// running in it. Mobile only: chat is one of the phone's actions,
	// and the other two layouts toggle it from the pane header instead.
	const activeChatPane = (() => {
		if (!isMobile) return null;
		const pane = activeSession?.blocks?.find(
			(p) => p.blockId === desktopState.activePane,
		);
		return pane?.agent ? desktopState.activePane : null;
	})();

	// Whose edits the file browser's Claude changes list shows: the focused
	// pane's own session. The browser is one per directory and a directory can
	// hold several sessions, so the directory cannot answer this.
	const activeClaudeSessionId = (() => {
		const pane =
			activeSession?.blocks?.find((p) => p.blockId === desktopState.activePane) ??
			activeSession?.blocks?.find((p) => p.isActive);
		return pane?.agent === "claude" ? (pane.agentSessionId ?? undefined) : undefined;
	})();

	// An open file browser follows the session the pane is showing. Without
	// this it keeps whichever directory it was opened for while the header
	// names the new session — so the panel lists one workspace's files under
	// another's name, and the Changes tab reports a repo the pane is not in.
	//
	// Keyed on the session, not on its currentPath: currentPath is the pane's
	// foreground cwd, so keying on it would yank the panel elsewhere the moment
	// someone typed `cd` in the terminal.
	useEffect(() => {
		if (followedSessionKeyRef.current === activePaneSessionKey) return;
		const dir = sessionDir(activeSession);
		// The session list can arrive a render after the switch. Leave the ref
		// alone until it does, or the switch is recorded as handled and the
		// panel stays where it was.
		if (!dir) return;
		followedSessionKeyRef.current = activePaneSessionKey;
		if (!shouldFollowSessionDir(fileViewerKey(dir, activeSession?.peerId), activeFileViewerDir, fileViewerOpenDirs))
			return;
		openFileViewer(dir, activeSession?.peerId);
	}, [
		activePaneSessionKey,
		activeSession,
		activeFileViewerDir,
		fileViewerOpenDirs,
		openFileViewer,
	]);

	/** Resolves to whether it was opened: a lost one may not come back, or
	 *  another may be picked meanwhile. */
	const openInActivePane = useCallback(
		async (session: ExtendedSessionResponse): Promise<boolean> => {
			const blockId = activePaneRef.current;
			let opened: { id: string; peerId?: string } | null = session;
			if (session.state === "lost") {
				const choice = chooseSession();
				opened = await onResumeLostSession(session);
				if (!isLatestChoice(choice)) return false;
			}
			if (!opened) return false;
			handleSelectSessionForPane(blockId, sessionKeyOf(opened));
			return true;
		},
		[handleSelectSessionForPane, onResumeLostSession],
	);
	openInActivePaneRef.current = openInActivePane;

	// The list stays up while a lost session comes back, as a phone's does.
	const handleModalSelectSession = useCallback(
		async (session: ExtendedSessionResponse) => {
			if (await openInActivePane(session)) setShowSessionModal(false);
		},
		[openInActivePane],
	);

	/** From the choices in an empty pane. */
	const handlePaneSelectSession = useCallback(
		(blockId: string, sessionKey?: string) => {
			const lost = apiSessions.find((s) => s.state === "lost" && sessionKeyOf(s) === sessionKey);
			if (lost) void openInActivePane(lost);
			else handleSelectSessionForPane(blockId, sessionKey);
		},
		[apiSessions, openInActivePane, handleSelectSessionForPane],
	);

	const handleModalSelectPane = useCallback(
		(session: { id: string; peerId?: string }, blockId: string) => {
			handleSelectSessionForPane(
				activePaneRef.current,
				makeSessionKey(session.id, session.peerId),
			);
			setPendingPaneFocus(blockId);
		},
		[handleSelectSessionForPane],
	);

	// The phone's substitute for a split, shown only when there is more than one
	// pane to choose between. Handed to the pane, which draws it under its header.
	// Listed from the session rather than from the rendered tree. The tree is the
	// layout this client has been sent, and it can carry one pane while the
	// workspace has two - which is exactly when the tabs are needed. The session
	// list is where their labels already came from.
	const mobileTabPanes = isMobile ? visiblePanes(activeSession) : [];
	const moveUi = useSyncExternalStore(subscribeMoveUi, getMoveUi);
	const mobileTabNames = activeSession && isMobile ? blockNames(activeSession, t) : undefined;
	const mobilePaneTabs =
		isMobile && mobileTabPanes.length > 1 ? (
			<div
				role="tablist"
				aria-label={t("move.blockTabs")}
				data-testid="pane-tabs"
				className="flex shrink-0 gap-1 overflow-x-auto border-b border-th-border bg-th-surface px-2 py-1 [scrollbar-width:none]"
			>
				{mobileTabPanes.map((apiPane) => {
					const blockId = apiPane.blockId;
					const isActive = blockId === desktopState.activePane;
					const held = moveUi.menu?.blockId === blockId;
					const state = boardGroupOfPane(apiPane);
					return (
						<MobilePaneTab
							key={blockId}
							selected={isActive}
							onClick={() => handleFocusPane(blockId)}
							// Held, the tab is also chosen: its menu acts on the pane on screen.
							onHold={() => {
								if (!isActive) handleFocusPane(blockId);
								openPhoneMenu(blockId);
							}}
							className={`flex h-tap max-w-[16rem] shrink-0 items-center gap-2 whitespace-nowrap rounded-control px-3 text-body transition-colors ${
								isActive
									? "bg-th-surface-active font-semibold text-th-text"
									: "text-th-text-secondary hover:bg-th-surface-hover hover:text-th-text"
							} ${held ? "outline-2 -outline-offset-2 outline-key" : ""}`}
						>
							<Lamp variant="single" state={state} label={t(`board.${state}`)} still={serverDown} />
							<span className="min-w-0 truncate">{mobileTabNames?.get(blockId) ?? apiPane.currentCommand ?? blockId}</span>
							{/* Where every lamp is one colour, a lone one cannot say which
							    state it is: the name gives way before the state does. */}
							<span
								aria-hidden="true"
								className="hidden shrink-0 text-caption font-normal text-th-text-muted mono:inline phosphor:inline"
							>
								{t(`board.${state}`)}
							</span>
						</MobilePaneTab>
					);
				})}
			</div>
		) : null;

	// The phone's menu for one block, here because its rows act on the layout.
	// The menu opens without the block's details too: it is the phone's only way
	// to files, reload and the dashboard.
	const menuFor =
		isMobile && moveUi.menu && activeSession && sessionKeyOf(activeSession) === moveUi.menu.sessionKey
			? moveUi.menu.blockId
			: undefined;
	const menuBlock = menuFor ? activeSession?.blocks?.find((b) => b.blockId === menuFor) : undefined;
	const menuSize = menuFor && controlModeContext.paneSize?.(menuFor);

	// The selected pane's controls, once in the tablet's header rather than over
	// every pane's corner.
	// `selectedBlockId` is the tree's id, which the pane's own chat state and
	// the split, zoom and close handlers go by; the block is found as the pane
	// finds the one it shows, since the tree can run ahead of the session list.
	const selectedBlockId = headerBlockId;
	const selectedBlock = isTablet
		? (activeSession?.blocks?.find((b) => b.blockId === selectedBlockId) ??
			activeSession?.blocks?.find((b) => b.isActive) ??
			soleVisiblePane(activeSession))
		: undefined;
	const selectedSize = paneSizes.get(selectedBlockId);
	const selectedChat = chatOpenPanes.has(selectedBlockId);
	const visibleCount = visiblePanes(activeSession).length;
	const paneControls: PaneControlsProps | null =
		activeSession && selectedBlock
			? {
					name: blockNameIn({ blocks: activeSession.blocks } as MoveSession, selectedBlock.blockId, t),
					view:
						selectedBlock.agent || selectedChat
							? { chat: selectedChat, onChange: (chat) => requestPaneChat(selectedBlockId, chat) }
							: undefined,
					split: activeSession.main
						? undefined
						: {
								// Along the longer side; a cell is about twice as tall as wide.
								direction:
									!selectedSize || selectedSize.cols >= selectedSize.rows * 2
										? "horizontal"
										: "vertical",
								onSplit: handleSplit,
							},
					// Hidden beside the chat, which fills the pane anyway, but not while
					// zoomed: there would be no way back from the header.
					zoom:
						visibleCount > 1 && (!selectedChat || zoomedPaneId !== null)
							? {
									zoomed: zoomedPaneId !== null,
									onToggle: () => controlModeContext.zoomPane?.(selectedBlockId),
								}
							: undefined,
					onMove: activeSession.main ? undefined : () => openMenuFor(selectedBlock.blockId),
					onOpenClaudeApp: selectedBlock.bridgeSessionId
						? () => openClaudeAppSession(selectedBlock.bridgeSessionId as string)
						: undefined,
					onReload: () => terminalRefs.current.get(selectedBlockId)?.refreshTerminal(),
					onClose: visibleCount > 1 ? () => setCloseRequest(selectedBlockId) : undefined,
				}
			: null;

	// data-layout pins which of the three layout trees rendered; the responsive
	// e2e matrix asserts on it so a viewport can't silently fall through to the
	// wrong one.
	return (
		<div ref={rootRef} className="h-full flex flex-col bg-th-bg" data-layout={variant}>
			{/* Header on a tablet. The phone has none: its bar is at the bottom,
			    under the thumb, and a strip here would cost rows on the smallest
			    screen there is. */}
			{isTablet && (
				<div data-keep-clear="header" className="shrink-0 select-none bg-th-bg border-b border-th-tint/[0.06]">
					{/* Top bar: session selector + core actions */}
					<div className="flex items-center gap-2 px-3 py-1.5">
						{/* Left: Session selector */}
						<button
							type="button"
							onClick={() => setShowSessionModal((prev) => !prev)}
							className="flex min-h-10 items-center gap-1.5 px-2 py-1 rounded-md hover:bg-th-tint/[0.06] transition-colors"
							data-onboarding="session-list"
						>
							<Lamp
								state={activeSession ? boardGroupOf(activeSession) : "idle"}
								label={t(`board.${activeSession ? boardGroupOf(activeSession) : "idle"}`)}
							/>
							<span className="text-[13px] font-medium text-th-text truncate max-w-[200px]">
								{activeSession ? sessionTitle(activeSession, t) : "Hrdle"}
							</span>
							<ChevronDown className="w-3 h-3 text-th-text-muted" />
						</button>

						{controlApiSession ? (
							<WindowTabs
								session={controlApiSession}
								sessions={apiSessions}
								drag={moveDrag}
								onSelect={windowRequest}
								onCreate={() => windowRequest(null)}
							/>
						) : (
							<div className="flex-1" />
						)}

						{paneControls && <PaneControls {...paneControls} />}
						<div aria-hidden="true" className="mx-1 h-6 w-px shrink-0 bg-th-border" />

						{/* Right: Action icons, from the shared definition */}
						<SessionActionBar
							variant="tablet"
							className="flex items-center gap-0.5"
							handlers={{
								files: {
									active: fileViewerVisible,
									onSelect: () =>
										fileViewerVisible && activeFileViewerDir
											? closeFileViewer(activeFileViewerDir)
											: void openSessionFiles(activeSession),
								},
								dashboard: {
									active: showDashboard,
									onSelect: () => setShowDashboard((prev) => !prev),
								},
								reload: { onSelect: handleGlobalReload },
								keyboard: {
									active: docksKeyboard ? keyboardShown : showKeyboard,
									onSelect: docksKeyboard ? toggleSlotKeyboard : () => setShowKeyboard((prev) => !prev),
									keepsFocus: true,
								},
							}}
						/>
					</div>
				</div>
			)}

			{/* Under the header: the panes, then what opens beside them (files,
			    the dashboard), which take their room from the panes rather than
			    covering them. */}
			<div ref={panelRowRef} className="flex min-h-0 flex-1">
			{/* Main content. Keeps room for a terminal however much opens beside it. */}
			<div
				ref={paneColumnRef}
				className="relative flex-1 flex flex-col"
				style={{ minWidth: `min(${PANES_MIN_PX}px, 100%)` }}
				data-keyboard-below={(keyboardShown && keyboardInFlow && keyboardSpot.edge === "bottom") || undefined}
			>
				{/* Pane container */}
				<MoveStage
					drag={moveDrag}
					sessions={apiSessions}
					peerName={(peerId) => peers.find((p) => samePeerId(p.id, peerId))?.nickname}
					stageRef={paneContainerRef}
				>
					<PaneContainer
						node={displayRoot}
						activePane={headerBlockId}
						onFocusPane={handleFocusPane}
						onSelectSession={handlePaneSelectSession}
						onSessionStateChange={onSessionStateChange}
						onSplitRatioChange={handleSplitRatioChange}
						onSplitDragStateChange={handleSplitDragStateChange}
						sessions={sessions}
						terminalRefs={terminalRefs}
						globalReloadKey={terminalGeneration}
						variant={variant}
						paneTabs={mobilePaneTabs}
						controlModeContext={controlModeContext}
					/>
				</MoveStage>

				{/* The keyboard that sits over the panes, or above or below them where
				    over them would leave one no usable part. */}
				{docksKeyboard && (
					// Hidden rather than closed while a block is dragged over where it
					// is: closing it would lose what is written in it.
					<div className={`contents ${moving ? "invisible" : ""}`}>
						<input
							type="file"
							accept="image/png,image/jpeg,image/gif,image/webp"
							className="hidden"
							ref={fileInputRef}
							onChange={handleFileSelect}
						/>
						<PartBoundary message="inputBar.failed" of={keyboardPane?.blockId} hidden={!keyboardShown}>
							<TabletKeyboard
								ref={tabletKeyboardRef}
								region={keyboardRegion}
								inFlow={keyboardInFlow}
								dockedRef={(el) => {
									keyboardElRef.current = el;
								}}
								// A chat on screen types through its composer, whose keyboard takes
								// this slot while the field has the focus.
								visible={keyboardShown}
								chatHost={chatKeyboardUp ? setChatKeyboardEl : undefined}
								onClose={() => setShowKeyboard(false)}
								putAway={isMobile ? "swipe" : "button"}
								onSend={handleKeyboardSend}
								onReading={handleKeyboardReading}
								cursorText={keyboardCursorText}
								onSystemKeyboard={handleSystemKeyboard}
								onFilePicker={handleFilePicker}
								isUploading={isUploading}
								elevated={keyboardElevated}
								sessionId={activeSession?.id}
								peerId={activeSession?.peerId}
								pane={keyboardPane}
							/>
						</PartBoundary>
					</div>
				)}
			</div>

			{/* Files, one instance per machine and directory kept mounted. A tablet's
			    sit beside the panes, which shrink for them, so nothing is hidden;
			    a phone's take the screen. */}
			{fileViewerDirs.map(({ key, dir, peerId }) => (
				<FileViewer
					key={key}
					sessionWorkingDir={dir}
					peerId={peerId}
					// A link in another machine's conversation opens that machine's
					// file under this session's name.
					machine={
						activeSession && !samePeerId(peerId, activeSession.peerId)
							? (peers.find((p) => samePeerId(p.id, peerId))?.nickname ?? t("files.otherMachine"))
							: undefined
					}
					openFile={fileViewerOpenFile?.viewer === key ? fileViewerOpenFile : undefined}
					claudeSessionId={
						key === activeFileViewerDir ? activeClaudeSessionId : undefined
					}
					onClose={() => closeFileViewer(key)}
					docked={filesDocked ? (showDashboard ? "narrow" : "half") : undefined}
					hidden={
						!fileViewerOpenDirs.has(key) ||
						key !== activeFileViewerDir ||
						(isMobile && sessionListOpen) ||
						(!filesDocked && filesAwaitDir)
					}
					waiting={filesDocked && filesAwaitDir}
					onOpenHome={activeSession ? () => openSessionFiles(activeSession) : undefined}
					onCopyPrompt={(text) => {
						controlModeContext.onCopyPrompt?.(text);
						closeFileViewer(key);
					}}
					onShowSessions={() => {
						controlModeContext.onShowSessions?.();
					}}
					sessionName={activeSession ? sessionTitle(activeSession, t) : undefined}
					sessionLamp={activeSession ? boardGroupOf(activeSession) : undefined}
					onShowConversation={
						activeChatPane
							? () => requestPaneChat(activeChatPane, true)
							: undefined
					}
					onShowDashboard={() => setShowDashboard((prev) => !prev)}
					sessionPlaces={sessions
						.filter(
							(s) =>
								samePeerId(s.peerId, peerId) &&
								!!s.currentPath &&
								s.currentPath !== dir,
						)
						.map((s) => ({ name: sessionTitle(s, t), path: s.currentPath as string }))}
				/>
			))}

			{/* Dashboard - a side panel beside the terminal, except on a phone,
			    where it takes the screen. */}
			{isMobile ? (
				showDashboard && (
					<MobileDashboard
						onClose={() => setShowDashboard(false)}
						defaultAgent={activeSession?.agent}
					/>
				)
			) : (
				<DashboardPanel
					isOpen={showDashboard}
					onClose={() => setShowDashboard(false)}
					defaultAgent={activeSession?.agent}
					flat={filesDocked}
				/>
			)}

			{menuFor && activeSession && (
				<BlockMenu
					session={activeSession}
					blockId={menuFor}
					onClose={closeMoveUi}
					actions={{
						chat: menuBlock?.agent
							? {
									open: chatOpenPanes.has(menuFor),
									onChange: (open) => requestPaneChat(menuFor, open),
								}
							: undefined,
						onFiles: () =>
							menuBlock?.currentPath
								? openFileViewer(menuBlock.currentPath, activeSession.peerId)
								: void openSessionFiles(activeSession),
						movable: !!menuBlock && !activeSession.main,
						onOpenClaudeApp: menuBlock?.bridgeSessionId
							? () => openClaudeAppSession(menuBlock.bridgeSessionId as string)
							: undefined,
						onReload: () => terminalRefs.current.get(menuFor)?.refreshTerminal(),
						onDashboard: () => setShowDashboard(true),
						onCloseBlock: menuBlock && visibleCount > 1 ? () => setCloseRequest(menuFor) : undefined,
						size: menuSize ? `${menuSize.cols}×${menuSize.rows}` : undefined,
					}}
				/>
			)}

			{closeRequest && (
				<Dialog
					title={t("pane.closePaneConfirm")}
					message={t("pane.closeMessage")}
					confirmLabel={t("common.close")}
					danger
					onConfirm={() => {
						setCloseRequest(null);
						handleClosePane(closeRequest);
					}}
					onClose={() => setCloseRequest(null)}
				/>
			)}

			{/* Session modal. The phone has no use for it - its list is a screen of
			    the app's own, opened through onShowSessionList. */}
			{!isMobile && (
				<SessionModal
					isOpen={showSessionModal}
					onClose={() => setShowSessionModal(false)}
					onSelectSession={handleModalSelectSession}
					onSelectPane={handleModalSelectPane}
					activeSessionKey={activeSessionKey}
				/>
			)}
			</div>
		</div>
	);
}
