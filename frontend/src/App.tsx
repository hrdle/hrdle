/** biome-ignore-all lint/correctness/useExhaustiveDependencies: depends on refs and setters that React guarantees stable; adding them would cause unintended re-runs */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type AgentProvider,
	type AgentLaunchReport,
	type ExtendedSessionResponse,
	type IndicatorState,
	type BlockInfo,
	PLAIN_SHELL,
	type SessionState,
	type SessionTheme,
	threadAgentOf,
} from "../../shared/types";
import { MobileDashboard } from "./components/dashboard/MobileDashboard";
import { SettingsScreen } from "./components/settings/SettingsScreen";
import { SpacesOverlay } from "./components/spaces/SpacesOverlay";
import { DesktopLayout } from "./components/DesktopLayout";
import { LoginForm } from "./components/LoginForm";
import { Onboarding, useOnboarding } from "./components/Onboarding";
import { WorkspaceList } from "./components/WorkspaceList";
import {
	makeSessionKey,
	parseSessionKey,
	sessionKeyOf,
} from "./utils/sessionKey";
import { useAuth } from "./hooks/useAuth";
import { useWorkspaces } from "./hooks/useWorkspaces";
import { LinkMenu } from "./components/LinkMenu";
import { ServerUnreachableHint } from "./components/ServerUnreachable";
import { authFetch, isTransientNetworkError } from "./services/api";
import {
	findNotificationSession,
	isSameNotificationPeer,
	NOTIFICATION_NAVIGATION_EVENT,
	parseNotificationTarget,
	type NotificationTarget,
} from "./utils/notificationNavigation";
import { storageKey } from "./utils/app-storage";
import { markMainOpened, mainOpenPending, OPEN_MAIN_EVENT, type OpenMainDetail } from "./utils/main-open";
import { OPEN_WORKSPACE_EVENT, type OpenWorkspaceDetail, WORKSPACE_PARAM, workspaceIdFromUrl } from "./utils/workspace-link";
import { fetchMainSettings, useSpacesAvailable } from "./hooks/useMainSettings";
import { useMainChatOnScreen } from "./utils/main-chat-presence";

// Loading screen with phase display and timeout detection
function LoadingScreen({
	phase,
	error,
	onRetry,
}: {
	phase: "auth" | "sessions";
	error: string | null;
	onRetry: () => void;
}) {
	const { t } = useTranslation();
	const [elapsed, setElapsed] = useState(0);

	useEffect(() => {
		setElapsed(0);
		const start = Date.now();
		const timer = setInterval(() => {
			setElapsed(Math.floor((Date.now() - start) / 1000));
		}, 1000);
		return () => clearInterval(timer);
	}, [phase]);

	const phaseText =
		phase === "auth"
			? t("loading.checkingAuth")
			: t("loading.fetchingSessions");

	return (
		<div className="flex flex-col items-center justify-center h-full bg-th-bg gap-3">
			{error ? (
				<>
					<div className="text-red-400 text-sm">{error}</div>
					{/* The error alone says the connection failed; this says what to do
					    about it, which from a phone is almost always the VPN. */}
					<ServerUnreachableHint />
					<button
						type="button"
						onClick={onRetry}
						className="px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-md text-white text-sm font-medium transition-colors"
					>
						{t("loading.retry")}
					</button>
				</>
			) : (
				<>
					<div className="w-5 h-5 border-2 border-th-surface-active border-t-blue-500 rounded-full animate-spin" />
					<div className="text-th-text-secondary text-sm">{phaseText}</div>
					{elapsed >= 5 && (
						<div className="text-th-text-muted text-xs">
							{t("loading.slow", { seconds: elapsed })}
						</div>
					)}
				</>
			)}
		</div>
	);
}

// Session info type (simplified from SessionTabs)
interface OpenSession {
	id: string;
	name: string;
	instanceId?: string;
	state: SessionState;
	currentPath?: string;
	ccSessionId?: string;
	// Remote Control deep-link target (`session_…`). Present only while Remote
	// Control is active; drives the "Open in Claude app" button.
	bridgeSessionId?: string;
	agent?: AgentProvider;
	agentSessionId?: string;
	currentCommand?: string;
	theme?: SessionTheme;
	blocks?: BlockInfo[];
	indicatorState?: IndicatorState;
	/** The tool call the agent is on, while it is on one. */
	activity?: { tool: string; target?: string };
	// Multi-server: the peer this session lives on. Unset = local Hub.
	peerId?: string;
	main?: boolean;
}

function apiToOpenSession(s: ExtendedSessionResponse): OpenSession {
	return {
		id: s.id,
		name: s.name,
		instanceId: s.instanceId,
		state: s.state,
		currentPath: s.currentPath,
		ccSessionId: s.ccSessionId,
		bridgeSessionId: s.bridgeSessionId,
		agent: s.agent,
		agentSessionId: s.agentSessionId,
		currentCommand: s.currentCommand,
		theme: s.theme,
		blocks: s.blocks,
		indicatorState: s.indicatorState,
		activity: s.activity,
		peerId: s.peerId,
		main: s.main,
	};
}

const API_BASE = import.meta.env.VITE_API_URL || "";

// localStorage keys for session persistence. Values are composite
// `peerId:id` keys (utils/sessionKey.ts).
const STORAGE_KEY_LAST_SESSION = storageKey("last-session-id");
const STORAGE_KEY_OPEN_SESSIONS = storageKey("open-sessions");

function saveLastSessionKey(sessionKey: string | null) {
	if (sessionKey) {
		localStorage.setItem(STORAGE_KEY_LAST_SESSION, sessionKey);
	} else {
		localStorage.removeItem(STORAGE_KEY_LAST_SESSION);
	}
}

function getLastSessionKey(): string | null {
	return localStorage.getItem(STORAGE_KEY_LAST_SESSION);
}

function saveOpenSessions(sessions: OpenSession[]) {
	localStorage.setItem(
		STORAGE_KEY_OPEN_SESSIONS,
		JSON.stringify(sessions.map((s) => sessionKeyOf(s))),
	);
}

function getSavedOpenSessionKeys(): string[] {
	try {
		const saved = localStorage.getItem(STORAGE_KEY_OPEN_SESSIONS);
		const parsed: unknown = saved ? JSON.parse(saved) : [];
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((v): v is string => typeof v === "string");
	} catch {
		return [];
	}
}

// Device type detection. A PC gets the tablet layout: there is no desktop one.
// - tablet: a touch device with width >= 640px && height >= 500px, or a
//   non-touch window at least 640px wide
// - mobile: anything smaller
type DeviceType = "mobile" | "tablet";

function checkIsTouchDevice(): boolean {
	const hasTouch = "ontouchstart" in window || navigator.maxTouchPoints > 0;
	const hasCoarsePointer = window.matchMedia("(pointer: coarse)").matches;
	return hasTouch && hasCoarsePointer;
}

function checkDeviceType(): DeviceType {
	// Real touch device: decided by the shorter side of the physical resolution (orientation-independent)
	if (checkIsTouchDevice()) {
		const shortSide = Math.min(screen.width, screen.height);
		const longSide = Math.max(screen.width, screen.height);
		if (shortSide >= 500 && longSide >= 640) return "tablet";
		return "mobile";
	}
	// Non-touch device (a PC, including DevTools emulation): decided by viewport width
	return window.innerWidth < 640 ? "mobile" : "tablet";
}

export function App() {
	const { t } = useTranslation();
	const tRef = useRef(t);
	tRef.current = t;
	// Auth state
	const auth = useAuth();
	// Onboarding state
	const {
		showOnboarding,
		completeOnboarding,
		showSessionListOnboarding,
		completeSessionListOnboarding,
		showMainCardOnboarding,
		completeMainCardOnboarding,
		showMainChatOnboarding,
		completeMainChatOnboarding,
	} = useOnboarding();
	const mainOn = useSpacesAvailable();
	const mainChatOnScreen = useMainChatOnScreen();
	// A first visit opens onto the main's chat, which gets a tour of its own.
	// The terminal's tour waits for a terminal: over a chat it points at
	// buttons that are not there. It also waits for the first screen to
	// settle, since the main's chat mounts a moment after the layout.
	const [firstScreenSettled, setFirstScreenSettled] = useState(false);
	const mainChatTour = showMainChatOnboarding && mainOn && mainChatOnScreen;
	// After the rest of the tour, never over it: two spotlights at once fight
	// for the same touches.
	const mainCardTour =
		showMainCardOnboarding &&
		mainOn &&
		!showOnboarding &&
		!showSessionListOnboarding &&
		!mainChatTour;
	const [sessionModalRequest, setSessionModalRequest] = useState(0);
	const [sessionModalOpen, setSessionModalOpen] = useState(false);

	// Keyboard control for onboarding. The layout registers it - a tablet's is
	// FloatingKeyboard, a phone's is the InputBar inside the pane - so which one
	// gets opened is not a question the app has to answer.
	const keyboardControlRef = useRef<{
		open: () => void;
		close: () => void;
	} | null>(null);
	const keyboardOpenedByOnboarding = useRef(false);

	const handleKeyboardStepAction = useCallback((action: string) => {
		if (action === "open-keyboard") {
			keyboardControlRef.current?.open();
			keyboardOpenedByOnboarding.current = true;
		} else if (action === "close-keyboard") {
			keyboardControlRef.current?.close();
			keyboardOpenedByOnboarding.current = false;
		} else if (action === "cleanup") {
			if (keyboardOpenedByOnboarding.current) {
				keyboardControlRef.current?.close();
				keyboardOpenedByOnboarding.current = false;
			}
		}
	}, []);

	const [openSessions, setOpenSessions] = useState<OpenSession[]>([]);
	// Composite `peerId:id` key of the active session (utils/sessionKey.ts) —
	// session ids alone collide across peers.
	const [activeSessionKey, setActiveSessionKey] = useState<string | null>(null);
	// The main in front is a chat that has not appeared yet: a new main's agent
	// takes some seconds to start, and until then its pane is a bare terminal.
	const mainInFront = openSessions.some(
		(s) => s.main && sessionKeyOf(s) === activeSessionKey,
	);
	const terminalTour =
		showOnboarding && firstScreenSettled && !mainChatOnScreen && !mainInFront;
	const [pendingNotificationTarget, setPendingNotificationTarget] =
		useState<NotificationTarget | null>(null);
	const notificationRequestIdRef = useRef(0);
	const notificationNavigationHandledRef = useRef(false);
	const [desktopSessionSwitchRequest, setDesktopSessionSwitchRequest] = useState<{
		sessionKey: string;
		requestId: number;
	} | null>(null);

	const [isLoading, setIsLoading] = useState(true);
	useEffect(() => {
		if (isLoading || firstScreenSettled) return;
		const timer = setTimeout(() => setFirstScreenSettled(true), 1500);
		return () => clearTimeout(timer);
	}, [isLoading, firstScreenSettled]);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [retryCount, setRetryCount] = useState(0);
	const [showSessionList, setShowSessionList] = useState(false);
	// The dashboard reached from the session list's own header. The one the
	// session bar opens belongs to the layout.
	const [listDashboardOpen, setListDashboardOpen] = useState(false);
	const [listSettingsOpen, setListSettingsOpen] = useState(false);

	// The session list can name a pane, not just a workspace. The layout owns
	// which pane is in front, so this is a request rather than a value.
	const [paneFocusRequest, setPaneFocusRequest] = useState<{
		blockId: string;
		requestId: number;
	} | null>(null);
	const paneFocusRequestIdRef = useRef(0);

	// Session API state (for theme updates in mobile view)
	const { sessions: apiSessions, createSession } = useWorkspaces();

	const [deviceType, setDeviceType] = useState<DeviceType>(checkDeviceType);


	const mainChatStepAction = useCallback(
		(action: string) => {
			if (action !== "open-session-list") return;
			if (deviceType === "mobile") setShowSessionList(true);
			else setSessionModalRequest((n) => n + 1);
		},
		[deviceType],
	);

	// Update device type on resize. checkDeviceType is a stable module-level
	// function, so the listener is registered once for the component's life.
	useEffect(() => {
		const handleResize = () => setDeviceType(checkDeviceType());
		window.addEventListener("resize", handleResize);
		return () => window.removeEventListener("resize", handleResize);
	}, []);

	// Sessions are now delivered via WS push (no HTTP polling needed)

	// Update openSessions live fields from API (for mobile view)
	useEffect(() => {
		if (deviceType !== "mobile" || apiSessions.length === 0) return;
		setOpenSessions((prev) =>
			prev.map((session) => {
				// ids can collide across peers, so update from a session on the same peer
				const apiSession = apiSessions.find(
					(s) =>
						s.id === session.id &&
						isSameNotificationPeer(s.peerId, session.peerId),
				);
				if (!apiSession) return session;
				const next = {
					...session,
					instanceId: apiSession.instanceId,
					theme: apiSession.theme,
					currentCommand: apiSession.currentCommand,
					ccSessionId: apiSession.ccSessionId,
					bridgeSessionId: apiSession.bridgeSessionId,
					agent: apiSession.agent,
					agentSessionId: apiSession.agentSessionId,
					blocks: apiSession.blocks,
					state: apiSession.state,
					indicatorState: apiSession.indicatorState,
					activity: apiSession.activity,
					main: apiSession.main,
				};
				// Skip update if nothing actually changed (avoid extra renders)
				if (
					next.instanceId === session.instanceId &&
					next.theme === session.theme &&
					next.currentCommand === session.currentCommand &&
					next.ccSessionId === session.ccSessionId &&
					next.agent === session.agent &&
					next.agentSessionId === session.agentSessionId &&
					next.blocks === session.blocks &&
					next.state === session.state &&
					next.indicatorState === session.indicatorState &&
					next.main === session.main
				) {
					return session;
				}
				return next;
			}),
		);
	}, [deviceType, apiSessions]);

	// Create initial session for first-time users
	// A fresh instance on every render would re-run fetchAndOpenSession's useEffect
	// forever and keep rewinding activeSessionId from localStorage. useCallback
	// stabilizes it, and t is reached through a ref.
	const createInitialSession = useCallback(async (): Promise<OpenSession | null> => {
		try {
			const response = await authFetch(`${API_BASE}/api/sessions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Welcome",
					workingDir: "~",
					initialPrompt: tRef.current("onboarding.welcomePrompt"),
				}),
			});
			if (response.ok) {
				const session: ExtendedSessionResponse & AgentLaunchReport =
					await response.json();
				// Not waited for: this runs behind the loading screen of a first
				// visit. The workspace still opens - on a shell, if the agent did
				// not start.
				if (session.agentError) {
					console.warn(
						`Welcome agent did not start: ${session.agentError.code}: ${session.agentError.message}`,
					);
				}
				return apiToOpenSession(session);
			}
		} catch (err) {
			console.error("Failed to create initial session:", err);
		}
		return null;
	}, []);

	// Retry handler for loading screen
	const handleRetry = useCallback(() => {
		setLoadError(null);
		setIsLoading(true);
		setRetryCount((c) => c + 1);
	}, []);

	// On mount (and retry), fetch sessions and restore from localStorage
	useEffect(() => {
		const fetchAndOpenSession = async () => {
			setLoadError(null);
			try {
				// Fetch all sessions (including external)
				const sessionsRes = await authFetch(`${API_BASE}/api/sessions`);
				const allSessions: ExtendedSessionResponse[] = sessionsRes.ok
					? (await sessionsRes.json()).sessions
					: [];

				// Try to restore previously open sessions. The initial fetch only
				// covers the local Hub, so remote-peer keys stay unresolved here —
				// same as before, they reappear once their peer's watcher hydrates.
				const savedSessionKeys = getSavedOpenSessionKeys();
				const lastSessionKey = getLastSessionKey();

				const sessionsToOpen = savedSessionKeys
					.map((key) => {
						const target = parseSessionKey(key);
						return allSessions.find(
							(s) =>
								s.id === target.id &&
								isSameNotificationPeer(s.peerId, target.peerId),
						);
					})
					.filter((s): s is ExtendedSessionResponse => !!s)
					.map(apiToOpenSession);

				// The first load after the main was switched on opens it, once per
				// device; every other load restores what was open, as before.
				const main = await fetchMainSettings();
				const mainSession =
					main?.available && main.enabled && mainOpenPending(main.enabledAt)
						? allSessions.find((s) => s.main)
						: undefined;
				if (mainSession && !notificationNavigationHandledRef.current) {
					markMainOpened(main?.available ? main.enabledAt : undefined);
					const opened = apiToOpenSession(mainSession);
					const key = sessionKeyOf(opened);
					setOpenSessions([
						opened,
						...sessionsToOpen.filter((s) => sessionKeyOf(s) !== key),
					]);
					setActiveSessionKey(key);
					setDesktopSessionSwitchRequest({
						sessionKey: key,
						requestId: ++notificationRequestIdRef.current,
					});
				} else if (sessionsToOpen.length > 0) {
					if (!notificationNavigationHandledRef.current) {
						setOpenSessions(sessionsToOpen);
					}
					const validKeys = sessionsToOpen.map((s) => sessionKeyOf(s));
					const activeKey =
						lastSessionKey && validKeys.includes(lastSessionKey)
							? lastSessionKey
							: validKeys[0];
					if (!notificationNavigationHandledRef.current) {
						setActiveSessionKey(activeKey);
					}
				} else if (allSessions.length > 0) {
					const mostRecent = apiToOpenSession(allSessions[0]);
					if (!notificationNavigationHandledRef.current) {
						setOpenSessions([mostRecent]);
						setActiveSessionKey(sessionKeyOf(mostRecent));
					}
				} else {
					if (notificationNavigationHandledRef.current) return;
					const initialSession = await createInitialSession();
					if (initialSession) {
						if (!notificationNavigationHandledRef.current) {
							setOpenSessions([initialSession]);
							setActiveSessionKey(sessionKeyOf(initialSession));
						}
					} else {
						setShowSessionList(true);
					}
				}
			} catch (err) {
				if (isTransientNetworkError(err)) {
					setLoadError(tRef.current("loading.connectionFailed"));
				} else {
					setShowSessionList(true);
				}
			} finally {
				setIsLoading(false);
			}
		};

		fetchAndOpenSession();
		// `t` (useTranslation) can change identity while i18n hydrates. If that
		// re-runs fetchAndOpenSession it reads localStorage from before
		// saveLastSession() and activeSessionId rewinds. So t is reached through a
		// ref and kept out of these deps.
	}, [createInitialSession, retryCount]);

	// Save to localStorage when sessions change
	useEffect(() => {
		if (openSessions.length > 0) {
			saveOpenSessions(openSessions);
		}
	}, [openSessions]);

	// Save active session to localStorage (only when not loading)
	useEffect(() => {
		// Don't save null during initial load - it would overwrite the saved session
		if (!isLoading && activeSessionKey !== null) {
			saveLastSessionKey(activeSessionKey);
		}
	}, [activeSessionKey, isLoading]);

	const handleSelectSession = useCallback(
		async (session: ExtendedSessionResponse) => {
			// Lost session: resume with the original agent's resume command when we have
			// a conversation id (Claude → ccSessionId, thread agents → agentSessionId),
			// otherwise recreate a fresh session preserving the original agent.
			if (session.state === "lost") {
				try {
					let newSessionId: string;
					let newSessionName: string;
					const conversationId = threadAgentOf(session.agent)
						? session.agentSessionId
						: session.ccSessionId;
					if (conversationId && session.currentPath) {
						const response = await authFetch(
							`${API_BASE}/api/conversations/${encodeURIComponent(conversationId)}/resume`,
							{
								method: "POST",
								headers: { "Content-Type": "application/json" },
								body: JSON.stringify({
									projectPath: session.currentPath,
									agent: session.agent,
								}),
							},
						);
						if (!response.ok) {
							throw new Error("Failed to resume session");
						}
						const data = await response.json();
						newSessionId = data.sessionId;
						newSessionName = data.name ?? data.sessionId;
					} else {
						// No conversation id: fall back to a fresh session in the same agent.
						const newSession = await createSession(
							session.name,
							session.currentPath,
							session.agent ?? PLAIN_SHELL,
						);
						if (!newSession) return;
						newSessionId = newSession.id;
						newSessionName = newSession.name;
					}
					// The server hands the same workspace to every resume of one
					// conversation, so this can be one that is already open.
					setOpenSessions((prev) =>
						prev.some((s) => sessionKeyOf(s) === makeSessionKey(newSessionId))
							? prev
							: [
									...prev,
									{
										id: newSessionId,
										name: newSessionName,
										state: "working" as const,
										currentPath: session.currentPath,
										ccSessionId: session.ccSessionId,
										agent: session.agent,
										agentSessionId: session.agentSessionId,
										theme: session.theme,
									},
								],
					);
					// Resume always lands on the local Hub.
					setActiveSessionKey(makeSessionKey(newSessionId));
						setShowSessionList(false);
				} catch (err) {
					console.error("Failed to resume lost session:", err);
				}
				return;
			}

			// Check if already open. Everything is keyed by (peerId, id), so a
			// same-name session on another peer is a distinct entry and both can
			// stay open at once.
			const key = sessionKeyOf(session);
			// Checked against `prev`, not the render's list: selections made in
			// one tick all see the same render and would each add the session.
			setOpenSessions((prev) =>
				prev.some((s) => sessionKeyOf(s) === key)
					? prev
					: [...prev, apiToOpenSession(session)],
			);
			setActiveSessionKey(key);
			setShowSessionList(false);
		},
		[createSession],
	);

	// Select a specific pane within a session
	const handleSelectPane = useCallback(
		(session: ExtendedSessionResponse, blockId: string) => {
			const key = sessionKeyOf(session);
			setOpenSessions((prev) =>
				prev.some((s) => sessionKeyOf(s) === key)
					? prev
					: [...prev, apiToOpenSession(session)],
			);
			setActiveSessionKey(key);
			setShowSessionList(false);
			setPaneFocusRequest({
				blockId,
				requestId: ++paneFocusRequestIdRef.current,
			});
		},
		[],
	);

	const handleShowSessionList = useCallback(() => {
		setShowSessionList(true);
	}, []);

	const handleBackFromList = useCallback(() => {
		if (openSessions.length > 0) {
			setShowSessionList(false);
		}
	}, [openSessions.length]);

	// Update session state (called from terminal, keyed by composite key)
	const updateSessionState = useCallback(
		(sessionKey: string, state: SessionState) => {
			setOpenSessions((prev) =>
				prev.map((s) => (sessionKeyOf(s) === sessionKey ? { ...s, state } : s)),
			);
		},
		[],
	);

	// Receive notification navigation from either a deep link (new window) or
	// Service Worker / Notification click event (existing window, no reload).
	useEffect(() => {
		const handleNotificationNavigation = (event: Event) => {
			const detail = (event as CustomEvent<NotificationTarget>).detail;
			if (detail && typeof detail.sessionId === "string") {
				setPendingNotificationTarget(detail);
			}
		};
		window.addEventListener(
			NOTIFICATION_NAVIGATION_EVENT,
			handleNotificationNavigation,
		);

		const deepLinkTarget = parseNotificationTarget(window.location.search);
		if (deepLinkTarget) {
			setPendingNotificationTarget(deepLinkTarget);
			const url = new URL(window.location.href);
			url.searchParams.delete("notify-session");
			url.searchParams.delete("notify-peer");
			window.history.replaceState(
				{},
				"",
				`${url.pathname}${url.search}${url.hash}`,
			);
		}

		return () => {
			window.removeEventListener(
				NOTIFICATION_NAVIGATION_EVENT,
				handleNotificationNavigation,
			);
		};
	}, []);

	// Give session watchers time to deliver a newly-created target, but do not
	// retain an unresolved click indefinitely.
	useEffect(() => {
		if (!pendingNotificationTarget) return;
		const target = pendingNotificationTarget;
		const timer = window.setTimeout(() => {
			setPendingNotificationTarget((current) =>
				current === target ? null : current,
			);
		}, 15_000);
		return () => window.clearTimeout(timer);
	}, [pendingNotificationTarget]);

	// Resolve against the full live API list first so notifications can open a
	// session that this device has never opened before. openSessions remains a
	// fallback while the watcher is still hydrating.
	useEffect(() => {
		if (!pendingNotificationTarget) return;
		const match = findNotificationSession(
			[...apiSessions, ...openSessions],
			pendingNotificationTarget,
		);
		if (!match) return;

		const apiMatch = apiSessions.find(
			(session) =>
				session.id === match.id &&
				isSameNotificationPeer(session.peerId, match.peerId),
		);
		const openMatch = apiMatch ? apiToOpenSession(apiMatch) : (match as OpenSession);
		const openMatchKey = sessionKeyOf(openMatch);
		notificationNavigationHandledRef.current = true;
		setOpenSessions((previous) =>
			previous.some((session) => sessionKeyOf(session) === openMatchKey)
				? previous
				: [...previous, openMatch],
		);
		setPendingNotificationTarget(null);
		setActiveSessionKey(openMatchKey);
		setDesktopSessionSwitchRequest({
			sessionKey: openMatchKey,
			requestId: ++notificationRequestIdRef.current,
		});
		setShowSessionList(false);
	}, [apiSessions, openSessions, pendingNotificationTarget]);

	// Switching the main on from the settings screen opens it on this device
	// right away. The list push that carries it may not have arrived yet, so
	// an entry is made up from the id until it does.
	useEffect(() => {
		const onOpenMain = (event: Event) => {
			const { workspaceId, peerId } = (event as CustomEvent<OpenMainDetail>).detail;
			const listed = apiSessions.find(
				(s) => s.main && s.id === workspaceId && isSameNotificationPeer(s.peerId, peerId),
			);
			const opened: OpenSession = listed
				? apiToOpenSession(listed)
				: { id: workspaceId, name: "main", state: "idle", main: true, peerId };
			const key = sessionKeyOf(opened);
			setOpenSessions((previous) =>
				previous.some((session) => sessionKeyOf(session) === key)
					? previous
					: [...previous, opened],
			);
			setActiveSessionKey(key);
			setDesktopSessionSwitchRequest({
				sessionKey: key,
				requestId: ++notificationRequestIdRef.current,
			});
			setListSettingsOpen(false);
			setShowSessionList(false);
		};
		window.addEventListener(OPEN_MAIN_EVENT, onOpenMain);
		return () => window.removeEventListener(OPEN_MAIN_EVENT, onOpenMain);
	}, [apiSessions]);

	// A workspace link from the main's report, or the same URL opened from
	// outside the app. The list may not have arrived yet on a fresh load, so
	// the id waits for it, and is dropped if it never shows up.
	const [pendingWorkspace, setPendingWorkspace] = useState<OpenWorkspaceDetail | null>(() => {
		const id = workspaceIdFromUrl(window.location.href, window.location.origin);
		if (id) {
			const url = new URL(window.location.href);
			url.searchParams.delete(WORKSPACE_PARAM);
			window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
		}
		return id ? { workspaceId: id } : null;
	});
	useEffect(() => {
		const onOpen = (event: Event) => setPendingWorkspace((event as CustomEvent<OpenWorkspaceDetail>).detail);
		window.addEventListener(OPEN_WORKSPACE_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_WORKSPACE_EVENT, onOpen);
	}, []);
	useEffect(() => {
		if (!pendingWorkspace) return;
		const timer = window.setTimeout(() => setPendingWorkspace(null), 15_000);
		return () => window.clearTimeout(timer);
	}, [pendingWorkspace]);
	useEffect(() => {
		if (!pendingWorkspace) return;
		const listed = apiSessions.find(
			(s) =>
				s.id === pendingWorkspace.workspaceId && isSameNotificationPeer(s.peerId, pendingWorkspace.peerId),
		);
		if (!listed) return;
		const opened = apiToOpenSession(listed);
		const key = sessionKeyOf(opened);
		setOpenSessions((previous) =>
			previous.some((session) => sessionKeyOf(session) === key) ? previous : [...previous, opened],
		);
		setActiveSessionKey(key);
		setDesktopSessionSwitchRequest({
			sessionKey: key,
			requestId: ++notificationRequestIdRef.current,
		});
		setShowSessionList(false);
		setPendingWorkspace(null);
	}, [apiSessions, pendingWorkspace]);

	// Diagnostic: log render state for debugging black screen issues
	useEffect(() => {
		console.log(
			`[App] Render state: device=${deviceType} authLoading=${auth.isLoading} loading=${isLoading} authRequired=${auth.authRequired} authenticated=${auth.isAuthenticated} sessions=${openSessions.length} active=${activeSessionKey} showList=${showSessionList}`,
		);
	}, [
		deviceType,
		auth.isLoading,
		isLoading,
		auth.authRequired,
		auth.isAuthenticated,
		openSessions.length,
		activeSessionKey,
		showSessionList,
	]);

	// Show loading (including auth check)
	if (auth.isLoading || isLoading) {
		return (
			<LoadingScreen
				phase={auth.isLoading ? "auth" : "sessions"}
				error={loadError}
				onRetry={handleRetry}
			/>
		);
	}

	// Show login form if auth required but not authenticated
	if (auth.authRequired && !auth.isAuthenticated) {
		return (
			<LoginForm
				onLogin={auth.login}
				isLoading={auth.isLoading}
				error={auth.error}
			/>
		);
	}

	// Show session list (a screen of its own on a phone - no early return, so the
	// file browser underneath stays mounted)
	const sessionListOverlay =
		deviceType === "mobile" && showSessionList ? (
			<div className="fixed inset-0 z-[60]">
				<WorkspaceList
					fullScreen
					onSelectSession={handleSelectSession}
					onSelectPane={handleSelectPane}
					onBack={openSessions.length > 0 ? handleBackFromList : undefined}
					isOnboarding={showSessionListOnboarding}
					onToggleDashboard={() => setListDashboardOpen((v) => !v)}
					dashboardOpen={listDashboardOpen}
					onOpenSettings={() => setListSettingsOpen(true)}
					settingsOpen={listSettingsOpen}
				/>
				{listDashboardOpen && (
					<MobileDashboard onClose={() => setListDashboardOpen(false)} />
				)}
				{listSettingsOpen && (
					<SettingsScreen variant="full" onClose={() => setListSettingsOpen(false)} />
				)}
				{showSessionListOnboarding && (
					<Onboarding
						type="sessionList"
						onComplete={completeSessionListOnboarding}
					/>
				)}
				{mainCardTour && <Onboarding type="mainCard" onComplete={completeMainCardOnboarding} />}
			</div>
		) : null;

	// One layout for all three screens. What differs between a phone, a tablet
	// and a PC is `variant`; the app above it only says which sessions are open
	// and which one is in front.
	return (
		<>
			<DesktopLayout
				sessions={openSessions}
				activeSessionKey={activeSessionKey}
				sessionSwitchRequest={desktopSessionSwitchRequest}
				onSessionStateChange={updateSessionState}
				variant={deviceType}
				keyboardControlRef={keyboardControlRef}
				onShowSessionList={handleShowSessionList}
				onCloseSessionList={handleBackFromList}
				sessionListOpen={showSessionList}
				paneFocusRequest={paneFocusRequest}
				sessionModalRequest={sessionModalRequest}
				onSessionModalChange={setSessionModalOpen}
			/>

			{sessionListOverlay}

			<LinkMenu />

			<SpacesOverlay />

			{terminalTour && !sessionModalOpen && (
				<Onboarding
					onComplete={completeOnboarding}
					onStepAction={handleKeyboardStepAction}
				/>
			)}
			{mainChatTour && !(deviceType === "mobile" ? showSessionList : sessionModalOpen) && (
				<Onboarding
					type="mainChat"
					onComplete={completeMainChatOnboarding}
					onStepAction={mainChatStepAction}
				/>
			)}
			{showSessionListOnboarding && deviceType !== "mobile" && sessionModalOpen && (
				<Onboarding type="sessionList" onComplete={completeSessionListOnboarding} />
			)}
			{mainCardTour && deviceType !== "mobile" && (
				<Onboarding type="mainCard" onComplete={completeMainCardOnboarding} />
			)}
		</>
	);
}
