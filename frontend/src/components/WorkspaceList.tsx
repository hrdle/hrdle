/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { isPeerMain, mainTally, sessionTitle } from "../utils/main-session";
import {
	BarChart3,
	ChevronLeft,
	LayoutGrid,
	Plus,
	Rows3,
	Search,
	X,
	Settings,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { type AgentProvider, type BlockInfo, DEFAULT_AGENT_PROVIDER, type ExtendedSessionResponse, LOCAL_PEER_ID, PLAIN_SHELL, type SessionLaunch, type SessionTheme, threadAgentOf } from "../../../shared/types";
import { usePeers, useServerReachable } from "../hooks/usePeers";
import { ServerUnreachableBanner, ServerUnreachableNotice } from "./ServerUnreachable";
import { applyLocalSessionReorder, useWorkspaces } from "../hooks/useWorkspaces";
import { sessionFetch } from "../services/peer-fetch";

import { SessionHistoryV2 } from "./history/SessionHistoryV2";
import { storageKey } from "../utils/app-storage";
import { WorkspaceBoard } from "./WorkspaceBoard";
import { PhoneListHeader } from "./workspace-list/PhoneListHeader";
import { CreateSessionModal } from "./workspace-list/CreateSessionModal";
import {
	AGENT_FAILURE_KEYS,
	SessionItem,
	SortableSessionItem,
	sessionCompositeKey,
} from "./workspace-list/SessionItem";
import { ErrorBanner } from "./ui/ErrorBanner";
import { sessionsReceivedAt } from "../hooks/usePeerSessionsWatcher";
import { paneName } from "./workspace-list/PaneRows";
import { openMoveSheet } from "../services/block-moves";
import { sessionKeyOf } from "../utils/sessionKey";
import { PaneMenuDialog } from "./workspace-list/PaneMenuDialog";
import { DeleteSessionDialog, SessionMenuDialog } from "./workspace-list/SessionMenuDialog";
import { fullPaneId } from "../utils/pane-ids";
import { cardPanes, isPrimaryPane, paneState, paneStateWords, saysInCard, windowName } from "../utils/session-card";
import { refusesPlainShell } from "../utils/plain-shell";

function windowOf(session: ExtendedSessionResponse, pane: BlockInfo, t: TFunction) {
	if (!pane.windowId) return undefined;
	const panes = session.blocks ?? [];
	return {
		id: pane.windowId,
		name: windowName(session.windows, pane.windowId),
		panes: panes
			.filter((p) => p.windowId === pane.windowId)
			.map((p) => ({
				id: p.blockId,
				name: paneName(p, t),
				state:
					p.agent || p.program
						? paneStateWords(paneState(session, p, isPrimaryPane(session, p, panes)), t)
						: undefined,
			})),
		only: (session.windows?.length ?? 0) < 2,
	};
}

interface SessionListProps {
	onSelectSession: (session: ExtendedSessionResponse) => void;
	onSelectPane?: (session: ExtendedSessionResponse, blockId: string) => void;
	onBack?: () => void;
	onClose?: () => void; // Close button in header (used in modal)
	isOnboarding?: boolean; // Show dummy session for onboarding
	onToggleDashboard?: () => void; // Show a dashboard toggle in the header when provided
	dashboardOpen?: boolean; // Active state for the dashboard toggle button
	onOpenSettings?: () => void;
	// Whether this list is the whole screen. It is what decides the bottom
	// room: the browser toolbar overlaps the viewport itself, so a list ending
	// at the bottom edge loses its last row. Inside the desktop picker the
	// list ends at the modal's edge, which nothing overlaps.
	fullScreen?: boolean;
	/** Whether the screen a pane opens on shows one at a time (a phone's). */
	onePaneAtATime?: boolean;
	/** The session open behind the list (`peerId:id`): its row carries the icon's eleven lamps. */
	activeSessionKey?: string | null;
}

export function WorkspaceList({
	onSelectSession,
	onSelectPane,
	onBack,
	onClose,
	isOnboarding = false,
	onToggleDashboard,
	dashboardOpen = false,
	onOpenSettings,
	fullScreen = false,
	onePaneAtATime = false,
	activeSessionKey = null,
}: SessionListProps) {
	const { t } = useTranslation();
	const {
		sessions,
		isLoading,
		error,
		createSession,
		deleteSession,
		updateSessionTheme,
	} = useWorkspaces();
	const { peers, refresh: refreshPeers } = usePeers();
	const serverReachable = useServerReachable();

	const [sessionForMenu, setSessionForMenu] = useState<ExtendedSessionResponse | null>(
		null,
	);
	// Held by name and looked up in the list as it is now: while a dialog is
	// open the window can gain a pane and a lost session can come back.
	const [paneMenuFor, setPaneMenuFor] = useState<{
		sessionKey: string;
		blockId: string;
		name: string;
	} | null>(null);
	const [lostToDeleteKey, setLostToDeleteKey] = useState<string | null>(null);
	const [openPaneFailed, setOpenPaneFailed] = useState(false);
	const [closePaneError, setClosePaneError] = useState<string | null>(null);
	const [showCreateModal, setShowCreateModal] = useState(false);
	const [activeTab, setActiveTab] = useState<"sessions" | "history">(
		"sessions",
	);
	const [boardView, setBoardView] = useState(
		() =>
			typeof localStorage !== "undefined" &&
			localStorage.getItem(storageKey("workspace-board")) === "1",
	);
	const chooseBoardView = (on: boolean) => {
		setBoardView(on);
		try {
			localStorage.setItem(storageKey("workspace-board"), on ? "1" : "0");
		} catch {
			// private mode: the choice lasts for this page only
		}
	};
	const [historyQuery, setHistoryQuery] = useState("");
	const [historyFiltersOpen, setHistoryFiltersOpen] = useState(false);
	const [historyBar, setHistoryBar] = useState({ sidebar: false, filters: 0 });
	const [showSearch, setShowSearch] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");

	// Resume an agent session, preserving the original agent (claude / codex / ...)
	const handleResume = useCallback(
		async (session: ExtendedSessionResponse) => {
			try {
				const isLost = session.state === "lost";
				// Per-agent conversation id: Claude → ccSessionId, thread agents
				// (codex / grok / ...) → agentSessionId. Pick the one matching the
				// session's agent so we don't accidentally hand a Codex thread id to
				// `claude -r` (or vice versa).
				const conversationId = threadAgentOf(session.agent)
					? session.agentSessionId
					: session.ccSessionId;

				if (isLost && session.currentPath) {
					if (conversationId) {
						// Lost session with a known conversation id: resume via history API.
						// Route to the owning peer so a remote peer's lost session is resumed
						// on that peer's Hub, not the local one.
						const response = await sessionFetch(
							session,
							peers,
							`/api/conversations/${encodeURIComponent(conversationId)}/resume`,
							{
								method: "POST",
								headers: { "Content-Type": "application/json" },
								body: JSON.stringify({
									projectPath: session.currentPath,
									agent: session.agent,
								}),
							},
						);
						if (response.ok) {
							const data = await response.json();
							// Build a session object from the API response + the lost session's metadata
							// so we can navigate immediately, instead of waiting for the WS push and
							// searching `sessions` (which is stale inside this closure).
							onSelectSession({
								id: data.sessionId,
								name: data.name ?? data.sessionId,
								createdAt: "",
								lastAccessedAt: "",
								state: "working",
								currentPath: session.currentPath,
								agent: data.agent ?? session.agent,
								theme: session.theme,
								customTitle: session.customTitle,
								peerId: session.peerId,
							});
						}
					} else {
						// Lost session without a conversation id: create a fresh session in the same
						// directory using the original agent so a Codex session doesn't come back as Claude,
						// and one no agent was ever seen in comes back as the shell it was.
						// Pass through the peerId so a remote lost session re-creates on the same peer.
						const newSession = await createSession(
							session.name,
							session.currentPath,
							session.agent ?? PLAIN_SHELL,
							session.peerId,
						);
						if (newSession) onSelectSession(newSession);
					}
				} else {
					// Active session: resume the agent in the existing tmux session.
					// Route via the owning peer for the same reason as above.
					const response = await sessionFetch(
						session,
						peers,
						`/api/sessions/${encodeURIComponent(session.id)}/resume`,
						{
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								ccSessionId: conversationId,
								agent: session.agent,
							}),
						},
					);
					if (response.ok) {
						onSelectSession(session);
					}
				}
			} catch (err) {
				console.error("Failed to resume session:", err);
			}
		},
		[onSelectSession, createSession, peers],
	);

	// Routed over sessionFetch so they reach the owning Hub/peer; they rely on the resulting sessions push (via the
	// backend's notifySessionChange) to reflect the new tab set.
	const handleTabAction = useCallback(
		async (
			session: ExtendedSessionResponse,
			action: "select" | "create" | "close",
			windowId?: string,
		) => {
			try {
				const windows = `/api/sessions/${encodeURIComponent(session.id)}/windows`;
				const one = `${windows}/${encodeURIComponent(windowId ?? "")}`;
				const [path, request]: [string, RequestInit] =
					action === "create"
						? [windows, { method: "POST" }]
						: action === "select"
							? [one, { method: "PATCH", body: JSON.stringify({ active: true }) }]
							: [one, { method: "DELETE" }];
				const response = await sessionFetch(session, peers, path, {
					...request,
					headers: { "Content-Type": "application/json" },
				});
				if (response.ok) return true;
				console.error(`Tab ${action} failed: ${response.status}`);
			} catch (err) {
				console.error(`Tab ${action} failed:`, err);
			}
			return false;
		},
		[peers],
	);

	// The list's card and the board's row open the same pane the same way. The
	// terminal shows one window at a time, so switch to the pane's first, or
	// the tap lands on some other window's.
	const openPane = useCallback(
		async (session: ExtendedSessionResponse, pane: BlockInfo | undefined) => {
			if (!pane || cardPanes(session).length === 1 || !onSelectPane) {
				onSelectSession(session);
				return;
			}
			const activeWindowId =
				session.activeWindowId ?? session.windows?.find((w) => w.active)?.id;
			if (pane.windowId && activeWindowId && pane.windowId !== activeWindowId) {
				const switched = await handleTabAction(session, "select", pane.windowId);
				setOpenPaneFailed(!switched);
				if (!switched) return;
			}
			onSelectPane(session, pane.blockId);
		},
		[onSelectSession, onSelectPane, handleTabAction],
	);

	// Drag-to-reorder handler. The order lives in herdr (workspace order) and
	// nowhere else, so a drag writes straight through to the owning peer's
	// herdr and the resulting `sessions-updated` push is what actually reorders
	// the list. A herdr only knows its own machine's workspaces, so the list is
	// grouped by peer and a drag across a peer boundary has nowhere to be
	// stored — ignore it rather than half-applying it.
	const handleDragEnd = useCallback(
		async (event: DragEndEvent) => {
			const { active, over } = event;
			if (!over || active.id === over.id) return;

			const oldIndex = sessions.findIndex(
				(s) => sessionCompositeKey(s) === active.id,
			);
			const newIndex = sessions.findIndex(
				(s) => sessionCompositeKey(s) === over.id,
			);
			if (oldIndex === -1 || newIndex === -1) return;

			const moved = sessions[oldIndex];
			const peerOf = (s: ExtendedSessionResponse) => s.peerId ?? LOCAL_PEER_ID;
			if (peerOf(moved) !== peerOf(sessions[newIndex])) return;
			// The main stays first; the server refuses the move as well.
			if (moved.main || sessions[newIndex].main) return;

			const reordered = [...sessions];
			reordered.splice(oldIndex, 1);
			reordered.splice(newIndex, 0, moved);

			// herdr indexes within one machine's workspaces, so translate the
			// merged-list position into the target's index among its own peer.
			const targetIndex = reordered
				.filter((s) => peerOf(s) === peerOf(moved))
				.findIndex((s) => sessionCompositeKey(s) === active.id);
			if (targetIndex === -1) return;

			// Optimistic local update so the UI reorders before the round-trip.
			applyLocalSessionReorder(reordered);

			try {
				const res = await sessionFetch(
					moved,
					peers,
					`/api/sessions/${encodeURIComponent(moved.id)}`,
					{
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ index: targetIndex }),
					},
				);
				if (!res.ok) {
					console.error("Failed to move session:", await res.text());
				}
			} catch (err) {
				console.error("Failed to move session:", err);
			}
		},
		[sessions, peers],
	);

	const [createError, setCreateError] = useState<string | null>(null);
	const [agentFailure, setAgentFailure] = useState<{
		session: ExtendedSessionResponse;
		agent: AgentProvider;
		message: string;
	} | null>(null);

	// Bumped on every submit and on cancel, so an answer that arrives after the
	// modal was closed (the create waits for the agent) does not reopen or
	// navigate anything.
	const createAttemptRef = useRef(0);

	const handleCreateSession = async (
		name: string,
		workingDir?: string,
		agent: SessionLaunch = DEFAULT_AGENT_PROVIDER,
		peerId?: string,
	) => {
		const attempt = ++createAttemptRef.current;
		setCreateError(null);
		setAgentFailure(null);
		try {
			const created = await createSession(
				name || undefined,
				workingDir,
				agent,
				peerId,
				true,
			);
			if (attempt !== createAttemptRef.current) return;
			if (created) {
				const { agentReady, agentError, promptSent, ...session } = created;
				if (agentError && agent !== PLAIN_SHELL) {
					setAgentFailure({
						session,
						agent,
						// herdr's own wording is the useful part of a refused start;
						// the rest are hrdle's codes and read better translated.
						message: AGENT_FAILURE_KEYS.has(agentError.code)
							? t(`session.agentFailure.${agentError.code}`)
							: agentError.message,
					});
					return;
				}
				setShowCreateModal(false);
				onSelectSession(session);
			}
		} catch (err) {
			if (attempt !== createAttemptRef.current) return;
			setCreateError(
				agent === PLAIN_SHELL && refusesPlainShell(err)
					? t("session.shellNeedsUpdate")
					: (err as Error).message || t("common.error"),
			);
		}
	};

	const handleMenuDelete = async () => {
		if (sessionForMenu) {
			await deleteSession(
				sessionForMenu.id,
				(sessionForMenu as ExtendedSessionResponse).peerId ?? LOCAL_PEER_ID,
			);
			setSessionForMenu(null);
		}
	};

	const handleMenuChangeTheme = async (theme: SessionTheme | null) => {
		if (sessionForMenu) {
			await updateSessionTheme(
				sessionForMenu.id,
				theme,
				(sessionForMenu as ExtendedSessionResponse).peerId ?? LOCAL_PEER_ID,
			);
			setSessionForMenu(null);
		}
	};

	const handleMenuChangeTitle = async (title: string) => {
		if (sessionForMenu) {
			try {
				await sessionFetch(
					sessionForMenu as ExtendedSessionResponse,
					peers,
					`/api/sessions/${encodeURIComponent(sessionForMenu.id)}`,
					{
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ title }),
					},
				);
				setSessionForMenu(null);
			} catch (err) {
				console.error("Failed to update title:", err);
			}
		}
	};

	const handleMenuChangeSttPrompt = async (sttPrompt: string | null) => {
		if (sessionForMenu) {
			try {
				await sessionFetch(
					sessionForMenu as ExtendedSessionResponse,
					peers,
					`/api/sessions/${encodeURIComponent(sessionForMenu.id)}/stt-prompt`,
					{
						method: "PUT",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ sttPrompt }),
					},
				);
				setSessionForMenu(null);
			} catch (err) {
				console.error("Failed to update STT prompt:", err);
			}
		}
	};

	const menuSession =
		paneMenuFor && sessions.find((s) => sessionCompositeKey(s) === paneMenuFor.sessionKey);
	const menuPane = menuSession?.blocks?.find((p) => p.blockId === paneMenuFor?.blockId);
	const paneMenu = paneMenuFor && menuSession && menuPane && {
		session: menuSession,
		blockId: menuPane.blockId,
		name: paneMenuFor.name,
		window: windowOf(menuSession, menuPane, t),
	};
	// Deleting one that is running again would close it.
	const lostToDelete = sessions.find(
		(s) => s.state === "lost" && sessionCompositeKey(s) === lostToDeleteKey,
	);

	const closePaneMenu = () => {
		setPaneMenuFor(null);
		setClosePaneError(null);
	};

	const handleClosePane = async () => {
		if (!paneMenu) return;
		// Route to the owning Hub/peer instead of always the local Hub, where
		// closing a pane on a remote peer's session silently fails.
		const { session } = paneMenu;
		let failure: string | null = null;
		try {
			const res = await sessionFetch(
				session,
				peers,
				`/api/sessions/${encodeURIComponent(session.id)}/blocks/${encodeURIComponent(paneMenu.blockId)}`,
				{ method: "DELETE" },
			);
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string };
				failure = body.error?.includes("last pane")
					? t("session.closePaneLast")
					: t("session.closePaneFailed", { reason: body.error || res.status });
			}
		} catch (err) {
			failure = t("session.closePaneFailed", {
				reason: err instanceof Error ? err.message : String(err),
			});
		}
		// A refusal has to be seen: closing the dialog on it looks exactly like
		// the tap not registering.
		if (failure) setClosePaneError(failure);
		else closePaneMenu();
	};

	const handleMenuClose = () => {
		setSessionForMenu(null);
	};

	const handleShowMenu = (session: ExtendedSessionResponse) => {
		setSessionForMenu(session);
	};

	// Nothing to list and nothing answering: say so, rather than spinning for as
	// long as the VPN is off. The sessions themselves arrive over a WebSocket
	// that has no failure of its own to report, so the peers poll is what knows.
	if (serverReachable === false && sessions.length === 0 && !isOnboarding) {
		return (
			<div
				className="h-full flex items-center justify-center bg-th-bg"
			>
				<ServerUnreachableNotice onRetry={() => void refreshPeers()} />
			</div>
		);
	}

	// Don't show loading screen during onboarding (need to show UI elements)
	if (isLoading && sessions.length === 0 && !isOnboarding) {
		return (
			<div
				className="h-full flex items-center justify-center bg-th-bg"
			>
				<div className="text-th-text-muted">{t("common.loading")}</div>
			</div>
		);
	}

	const others = mainTally(sessions);

	// A connection that fails is not a state of any session: it is said once,
	// above the list, and the sessions it affects keep the state last reported,
	// held still. The whole list when this server is not answering, else each
	// peer that is not.
	const hubDown = serverReachable === false;
	const downPeers = hubDown
		? []
		: peers.filter(
				(p) =>
					p.id !== LOCAL_PEER_ID &&
					p.status === "offline" &&
					sessions.some((s) => s.peerId === p.id),
			);
	const isStill = (s: ExtendedSessionResponse) =>
		hubDown || downPeers.some((p) => p.id === s.peerId);
	const lastConfirmed = (peerId: string, lastSeenAt?: string) =>
		Math.max(sessionsReceivedAt(peerId) ?? 0, lastSeenAt ? Date.parse(lastSeenAt) || 0 : 0) || undefined;

	const listed = sessions.filter((s) => !isPeerMain(s));
	// Filter sessions by search query
	const filteredSessions = searchQuery
		? listed.filter((s) => {
				const q = searchQuery.toLowerCase();
				return (
					s.name.toLowerCase().includes(q) ||
					sessionTitle(s, t).toLowerCase().includes(q) ||
					(s.currentPath || "").toLowerCase().includes(q) ||
					saysInCard(s, q)
				);
			})
		: listed;

	const mainSession = filteredSessions.find((s) => s.main);
	const workSessions = filteredSessions.filter((s) => !s.main);

	const isDraggable = !searchQuery; // Disable drag during search

	// One search, drawn either always-open (wide header) or behind the search
	// button (narrow header); both edit the same query.
	const renderSearchInput = (autoFocus: boolean) => (
		<div className="relative">
			<Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-th-text-muted" />
			<input
				// biome-ignore lint/a11y/noAutofocus: only the narrow header's input autofocuses, and it is mounted by the user's own tap on the search button
				autoFocus={autoFocus}
				value={searchQuery}
				onChange={(e) => setSearchQuery(e.target.value)}
				placeholder={`${t("session.title")}…`}
				className="w-full pl-9 pr-8 py-1.5 bg-th-tint/[0.05] border border-th-tint/[0.08] rounded-lg text-[13px] text-th-text placeholder:text-th-text-faint focus:outline-none focus:border-th-text-muted focus:ring-1 focus:ring-th-text-muted transition-all"
			/>
			{searchQuery && (
				<button
					type="button"
					onClick={() => setSearchQuery("")}
					className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-th-text-muted hover:text-th-text-soft"
				>
					<X className="w-3.5 h-3.5" />
				</button>
			)}
		</div>
	);

	return (
		<div className="h-full flex flex-col bg-th-bg text-th-text overflow-hidden">
			{/* ─── Header: frosted glass ─── */}
			{/* The first line holds what means the same on every tab; the second
			    holds the workspace list's own view switch and search, and exists
			    only on that tab. Where the header is wide enough the two lines
			    join into one. That is decided by the header's own width rather
			    than the device, because a dashboard opened beside the list
			    narrows it on a tablet. */}
			{fullScreen ? (
				<PhoneListHeader
					tab={activeTab}
					onTab={setActiveTab}
					board={boardView}
					onBoard={chooseBoardView}
					query={activeTab === "sessions" ? searchQuery : historyQuery}
					onQuery={activeTab === "sessions" ? setSearchQuery : setHistoryQuery}
					searchPlaceholder={activeTab === "sessions" ? `${t("session.title")}…` : t("history.searchPlaceholder")}
					onFilters={historyBar.sidebar ? undefined : () => setHistoryFiltersOpen(true)}
					filterCount={historyBar.filters}
					onBack={onBack}
					onSettings={onOpenSettings}
					onDashboard={onToggleDashboard}
					onCreate={() => setShowCreateModal(true)}
				/>
			) : (
				<div className="@container shrink-0 px-4 pt-3 pb-2 bg-th-bg/80 backdrop-blur-xl border-b border-th-tint/[0.06] sticky top-0 z-10">
					<div className="flex flex-wrap items-center gap-x-1 gap-y-2 mb-2">
						<div className="order-1 flex items-center gap-2 min-w-0">
							{onBack && (
								<button
									type="button"
									onClick={onBack}
									className="p-1.5 -ml-1.5 rounded-lg text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06] transition-colors shrink-0"
								>
									<ChevronLeft className="w-[18px] h-[18px]" />
								</button>
							)}
							<div className="inline-flex bg-th-tint/[0.04] rounded-lg p-0.5">
								<button
									type="button"
									onClick={() => setActiveTab("sessions")}
									className={`px-3 sm:px-5 py-1.5 text-[13px] font-medium whitespace-nowrap rounded-md transition-all duration-200 ${
										activeTab === "sessions"
											? "bg-th-tint/[0.09] text-th-text shadow-sm"
											: "text-th-text-muted hover:text-th-text-secondary"
									}`}
								>
									{t("session.title")}
								</button>
								<button
									type="button"
									onClick={() => setActiveTab("history")}
									className={`px-3 sm:px-5 py-1.5 text-[13px] font-medium whitespace-nowrap rounded-md transition-all duration-200 ${
										activeTab === "history"
											? "bg-th-tint/[0.09] text-th-text shadow-sm"
											: "text-th-text-muted hover:text-th-text-secondary"
									}`}
									data-onboarding="history-tab"
								>
									{t("history.title")}
								</button>
							</div>
						</div>

						{activeTab === "sessions" && (
							<>
								<div aria-hidden className="order-3 basis-full h-0 @3xl:hidden" />
								<span
									aria-hidden
									className="hidden @3xl:block order-4 w-px h-5 mx-2 bg-th-tint/[0.1]"
								/>
								<div className="order-4 inline-flex bg-th-tint/[0.04] rounded-lg p-0.5">
									<button
										type="button"
										onClick={() => chooseBoardView(false)}
										aria-pressed={!boardView}
										className={`flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium whitespace-nowrap rounded-md transition-all duration-200 ${
											!boardView
												? "bg-th-tint/[0.09] text-th-text shadow-sm"
												: "text-th-text-muted hover:text-th-text-secondary"
										}`}
									>
										<LayoutGrid className="w-3.5 h-3.5" />
										{t("board.list")}
									</button>
									<button
										type="button"
										onClick={() => chooseBoardView(true)}
										aria-pressed={boardView}
										className={`flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium whitespace-nowrap rounded-md transition-all duration-200 ${
											boardView
												? "bg-th-tint/[0.09] text-th-text shadow-sm"
												: "text-th-text-muted hover:text-th-text-secondary"
										}`}
									>
										<Rows3 className="w-3.5 h-3.5" />
										{t("board.board")}
									</button>
								</div>
								<div className="order-5 ml-auto flex items-center min-w-0">
									<button
										type="button"
										onClick={() => setShowSearch(!showSearch)}
										title={t("common.search")}
										className={`@3xl:hidden p-2 rounded-lg transition-colors ${
											showSearch
												? "text-th-text"
												: "text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06]"
										}`}
									>
										<Search className="w-[18px] h-[18px]" />
									</button>
									<div className="hidden @3xl:block w-60 mr-1">
										{renderSearchInput(false)}
									</div>
								</div>
							</>
						)}

						<div
							className={`order-2 @3xl:order-6 flex items-center gap-1 shrink-0 ${
								activeTab === "sessions" ? "ml-auto @3xl:ml-0" : "ml-auto"
							}`}
						>
							{onOpenSettings && (
								<button
									type="button"
									onClick={onOpenSettings}
									data-onboarding="settings"
									className="p-2 rounded-lg transition-colors text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06]"
									title={t("settings.title")}
									aria-label={t("settings.title")}
								>
									<Settings className="w-[18px] h-[18px]" />
								</button>
							)}
							{onToggleDashboard && (
								<button
									type="button"
									onClick={onToggleDashboard}
									className={`p-2 rounded-lg transition-colors ${
										dashboardOpen
											? "text-th-text"
											: "text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06]"
									}`}
									title={t("dashboard.title")}
									aria-pressed={dashboardOpen}
								>
									<BarChart3 className="w-[18px] h-[18px]" />
								</button>
							)}
							<button
								type="button"
								onClick={() => setShowCreateModal(true)}
								className="p-2 rounded-lg text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06] transition-colors"
								data-onboarding="new-session"
							>
								<Plus className="w-[18px] h-[18px]" />
							</button>
							{onClose && (
								<button
									type="button"
									onClick={onClose}
									className="p-2 rounded-lg text-th-text-muted hover:text-th-text-soft hover:bg-th-tint/[0.06] transition-colors"
								>
									<X className="w-[18px] h-[18px]" />
								</button>
							)}
						</div>
					</div>

					{showSearch && activeTab === "sessions" && (
						<div className="mb-2 max-w-sm @3xl:hidden">
							{renderSearchInput(true)}
						</div>
					)}
				</div>
			)}

			{error && activeTab === "sessions" && (
				<div className="px-3 pt-3 shrink-0">
					<ErrorBanner title={error} />
				</div>
			)}

			{/* ─── Content ─── */}
			<div className="flex-1 min-h-0 overflow-hidden">
				<div className="h-full">
					{activeTab === "sessions" && (
						<div className="h-full overflow-y-auto overscroll-contain">
							<div className={fullScreen ? "px-3 pt-3 scroll-bottom-room" : "px-3 py-3"}>
								{/* The list below is whatever last arrived. The server is not
								    answering now, so say so before any of it is acted on. */}
								{hubDown && (
									<ServerUnreachableBanner since={lastConfirmed(LOCAL_PEER_ID)} className="mb-3" />
								)}
								{downPeers.map((p) => (
									<ServerUnreachableBanner
										key={p.id}
										name={p.nickname}
										since={lastConfirmed(p.id, p.lastSeenAt)}
										className="mb-3"
									/>
								))}
								{openPaneFailed && (
									<ErrorBanner
										title={t("session.openPaneFailed")}
										onDismiss={() => setOpenPaneFailed(false)}
										className="mb-3"
									/>
								)}
								{/* The main sees every other session, so it sits above both views. */}
								{mainSession && (
									<div data-onboarding="main-card" className="mb-1 -mx-2">
										<SessionItem
											session={mainSession}
											others={others}
											selected={sessionCompositeKey(mainSession) === activeSessionKey}
											still={isStill(mainSession)}
											onSelect={onSelectSession}
											onOpenPane={(s, pane) => void openPane(s, pane)}
											onShowMenu={handleShowMenu}
											onResume={handleResume}
											onDelete={(s) => setLostToDeleteKey(sessionCompositeKey(s))}
										/>
									</div>
								)}


								{workSessions.length === 0 && listed.length === 0 ? (
									<div className="text-center text-th-text-faint py-12">
										<p className="text-[14px]">{t("session.noSessions")}</p>
										<p className="text-[12px] mt-1">
											{t("session.noSessionsHint")}
										</p>
									</div>
								) : workSessions.length === 0 && searchQuery ? (
									mainSession ? null : (
									<div className="text-center text-th-text-faint py-12">
										<p className="text-[13px]">No matching sessions</p>
									</div>
									)
								) : boardView ? (
									<WorkspaceBoard
										sessions={workSessions}
										selectedKey={activeSessionKey}
										isStill={isStill}
										onOpenPane={(s, pane) => void openPane(s, pane)}
									/>
								) : (
									<>
										<DndContext
											collisionDetection={closestCenter}
											onDragEnd={handleDragEnd}
										>
											<SortableContext
												items={workSessions.map(sessionCompositeKey)}
												strategy={verticalListSortingStrategy}
												disabled={!isDraggable}
											>
												{/* By the list's own width: a side panel can leave it half the screen. */}
												<div className="@container">
													<div className="grid grid-cols-1 @min-[600px]:grid-cols-2 [&>*]:border-b [&>*]:border-th-border-dim @min-[600px]:[&>*:nth-child(odd)]:border-r">
														{workSessions.map((session, index) => (
															<SortableSessionItem
																key={sessionCompositeKey(session)}
																session={session}
																index={index}
																isDraggable={isDraggable}
																selected={sessionCompositeKey(session) === activeSessionKey}
																still={isStill(session)}
																onSelect={onSelectSession}
																onOpenPane={(s, pane) => void openPane(s, pane)}
																onShowMenu={handleShowMenu}
																onResume={handleResume}
																onDelete={(s) => setLostToDeleteKey(sessionCompositeKey(s))}
																onePaneAtATime={onePaneAtATime}
																onPaneMenu={(s, pane, name) =>
																	setPaneMenuFor({
																		sessionKey: sessionCompositeKey(s),
																		blockId: pane.blockId,
																		name,
																	})
																}
																onCreateTab={(s) => handleTabAction(s, "create")}
															/>
														))}
													</div>
												</div>
											</SortableContext>
										</DndContext>

										{/* New session button at bottom */}
										<button
											type="button"
											onClick={() => setShowCreateModal(true)}
											className="mt-4 sm:mt-3 sm:w-auto inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-dashed border-th-tint/[0.08] text-th-text-muted hover:text-th-text-secondary hover:border-th-tint/[0.12] hover:bg-th-tint/[0.02] transition-all max-sm:w-full max-sm:justify-center"
										>
											<Plus className="w-4 h-4" />
											<span className="text-[13px]">
												{t("session.newSession")}
											</span>
										</button>
									</>
								)}
							</div>
						</div>
					)}

					{activeTab === "history" && (
						// The history view owns its own internal scroll container, so
						// the host wrapper must not add a second one.
						<div className="h-full overflow-hidden">
							<SessionHistoryV2
								onSelectSession={onSelectSession}
								onSessionResumed={() => {
									setActiveTab("sessions");
								}}
								activeSessions={sessions}
								hostBar={
									fullScreen
										? {
												query: historyQuery,
												filtersOpen: historyFiltersOpen,
												onFiltersOpenChange: setHistoryFiltersOpen,
												onState: setHistoryBar,
											}
										: undefined
								}
							/>
						</div>
					)}
				</div>
			</div>

			{paneMenu && (
				<PaneMenuDialog
					name={paneMenu.name}
					sessionName={[sessionTitle(paneMenu.session, t), paneMenu.window?.name].filter(Boolean).join(" · ")}
					paneRef={fullPaneId(paneMenu.session.id, paneMenu.blockId)}
					last={paneMenu.session.blocks?.length === 1}
					window={paneMenu.window}
					error={closePaneError}
					onMove={
						paneMenu.session.main || paneMenu.session.state === "lost"
							? undefined
							: () => {
									closePaneMenu();
									openMoveSheet({ sessionKey: sessionKeyOf(paneMenu.session), blockId: paneMenu.blockId });
								}
					}
					onClosePane={handleClosePane}
					onCloseWindow={async () => {
						if (!paneMenu.window) return;
						const closed = await handleTabAction(paneMenu.session, "close", paneMenu.window.id);
						if (closed) closePaneMenu();
						else setClosePaneError(t("session.closeWindowFailed"));
					}}
					onCancel={closePaneMenu}
				/>
			)}

			{lostToDelete && (
				<DeleteSessionDialog
					name={sessionTitle(lostToDelete, t)}
					onDelete={async () => {
						await deleteSession(lostToDelete.id, lostToDelete.peerId ?? LOCAL_PEER_ID);
						setLostToDeleteKey(null);
					}}
					onCancel={() => setLostToDeleteKey(null)}
				/>
			)}

			{/* Session menu dialog */}
			{sessionForMenu && (
				<SessionMenuDialog
					session={sessionForMenu}
					onChangeTheme={handleMenuChangeTheme}
					onChangeTitle={handleMenuChangeTitle}
					onChangeSttPrompt={handleMenuChangeSttPrompt}
					onCreateTab={() => {
						handleTabAction(sessionForMenu, "create");
						handleMenuClose();
					}}
					onDelete={handleMenuDelete}
					onCancel={handleMenuClose}
				/>
			)}

			{/* Create session modal */}
			{showCreateModal && (
				<CreateSessionModal
					peers={peers}
					onConfirm={handleCreateSession}
					onCancel={() => {
						createAttemptRef.current++;
						setShowCreateModal(false);
						setCreateError(null);
						setAgentFailure(null);
					}}
					existingNames={new Set(sessions.map((s) => s.name))}
					openSessions={sessions.map((s) => ({
						name: sessionTitle(s, t),
						path: s.currentPath,
						peerId: s.peerId ?? LOCAL_PEER_ID,
					}))}
					externalError={createError}
					agentFailure={
						agentFailure && {
							name: agentFailure.session.name,
							agent: agentFailure.agent,
							message: agentFailure.message,
						}
					}
					onOpenCreated={() => {
						if (!agentFailure) return;
						setShowCreateModal(false);
						setAgentFailure(null);
						onSelectSession(agentFailure.session);
					}}
				/>
			)}

		</div>
	);
}
