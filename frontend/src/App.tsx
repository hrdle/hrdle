/** biome-ignore-all lint/correctness/useExhaustiveDependencies: depends on refs and setters that React guarantees stable; adding them would cause unintended re-runs */
import { Activity, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type AgentLaunchReport,
	type ExtendedSessionResponse,
	PLAIN_SHELL,
	type SessionState,
	threadAgentOf,
} from "../../shared/types";
import { MobileDashboard } from "./components/dashboard/MobileDashboard";
import { SettingsScreen } from "./components/settings/SettingsScreen";
import { OPEN_SETTINGS_EVENT, type OpenSettingsDetail, requestOpenSettings } from "./utils/settings-open";
import { MoveUi } from "./components/move/MoveUi";
import { SpacesOverlay } from "./components/spaces/SpacesOverlay";
import { DesktopLayout } from "./components/DesktopLayout";
import { LoginForm } from "./components/LoginForm";
import { Onboarding, useOnboarding } from "./components/Onboarding";
import { WorkspaceList } from "./components/WorkspaceList";
import {
	parseSessionKey,
	sessionKeyOf,
} from "./utils/sessionKey";
import { useAuth } from "./hooks/useAuth";
import { usePeers } from "./hooks/usePeers";
import { useWorkspaces } from "./hooks/useWorkspaces";
import { ModelPreload } from "./keyboard/ModelDownload";
import { LinkMenu } from "./components/LinkMenu";
import { ServerUnreachableHint } from "./components/ServerUnreachable";
import { FieldKeyboard } from "./keyboard/FieldKeyboard";
import { authFetch, getAuthToken, isTransientNetworkError } from "./services/api";
import { fetchWhileAnswering } from "./services/patient-fetch";
import { sessionFetch } from "./services/peer-fetch";
import {
	findNotificationSession,
	isSameNotificationPeer,
	NOTIFICATION_NAVIGATION_EVENT,
	parseNotificationTarget,
	type NotificationTarget,
} from "./utils/notificationNavigation";
import { storageKey } from "./utils/app-storage";
import { chooseSession, isLatestChoice } from "./utils/session-choice";
import { showToast } from "./utils/toast";
import { apiToOpenSession, type OpenSession, refreshOpenSession, withSession } from "./utils/open-session";
import { markMainOpened, mainOpenPending, OPEN_MAIN_EVENT, type OpenMainDetail } from "./utils/main-open";
import { OPEN_WORKSPACE_EVENT, type OpenWorkspaceDetail, WORKSPACE_PARAM, workspaceIdFromUrl } from "./utils/workspace-link";
import { fetchMainSettings, useSpacesAvailable } from "./hooks/useMainSettings";
import { useMainChatOnScreen } from "./utils/main-chat-presence";
import { type DeviceType, checkDeviceType } from "./utils/device-type";
import { Button } from "./components/ui/Button";
import { ErrorBanner } from "./components/ui/ErrorBanner";
import { Spinner } from "./components/ui/Spinner";

// Loading screen with phase display and timeout detection
function LoadingScreen({
	phase,
	answering,
	error,
	onRetry,
}: {
	phase: "auth" | "sessions";
	/** The server answers other requests, so only the list is slow. */
	answering: boolean;
	error: LoadError | null;
	onRetry: () => void;
}) {
	const { t } = useTranslation();
	const [elapsed, setElapsed] = useState(0);
	const failed = error !== null;

	useEffect(() => {
		setElapsed(0);
		const start = Date.now();
		const timer = setInterval(() => {
			setElapsed(Math.floor((Date.now() - start) / 1000));
		}, 1000);
		return () => clearInterval(timer);
	}, [phase, failed]);

	const phaseText =
		phase === "auth"
			? t("loading.checkingAuth")
			: t("loading.fetchingSessions");

	return (
		<div className="flex flex-col items-center justify-center h-full bg-th-bg gap-3 px-4">
			{error ? (
				<>
					<ErrorBanner
						title={t(error === "unreachable" ? "loading.connectionFailed" : "loading.listFailed")}
						className="w-full max-w-sm"
					/>
					{/* The error alone says the connection failed; this says what to do
					    about it, which from a phone is almost always the VPN. */}
					{error === "unreachable" && <ServerUnreachableHint />}
					<Button variant="primary" onClick={onRetry}>
						{t("loading.retry")}
					</Button>
				</>
			) : (
				<>
					<div role="status">
						<Spinner label={phaseText} size="md" />
					</div>
					{elapsed >= 5 && (
						<div className="text-th-text-muted text-caption">
							{t(answering ? "loading.slowList" : "loading.slow", { seconds: elapsed })}
						</div>
					)}
					{elapsed >= 30 && (
						<div className="text-th-text-secondary text-caption">{t("loading.long")}</div>
					)}
				</>
			)}
		</div>
	);
}

const API_BASE = import.meta.env.VITE_API_URL || "";
const AUTO_RETRY_MS = 5000;

/** Why the sessions could not be read: no answer, or one without a list in it. */
type LoadError = "unreachable" | "no-list";

class ListRefused extends Error {
	constructor(readonly token: string | null) {
		super("The sessions list was refused");
	}
}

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
		showLampsOnboarding,
		completeLampsOnboarding,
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
	const lampsTour =
		showLampsOnboarding &&
		!showOnboarding &&
		!showSessionListOnboarding &&
		!mainChatTour &&
		!mainCardTour;
	const [sessionModalRequest, setSessionModalRequest] = useState(0);
	const [sessionModalOpen, setSessionModalOpen] = useState(false);

	// Keyboard control for onboarding. The layout registers it - a tablet's is
	// TabletKeyboard, a phone's is the InputBar inside the pane - so which one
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
	/** Those the first load found lost, for the layout, which remembers its panes apart. */
	const [lostAtStart, setLostAtStart] = useState<string[]>([]);
	const sessionSwitchRequestIdRef = useRef(0);
	/** A session has been opened by name, which what the first load restores
	 *  joins instead of replacing. */
	const openedByNameRef = useRef(false);
	const [desktopSessionSwitchRequest, setDesktopSessionSwitchRequest] = useState<{
		sessionKey: string;
		requestId: number;
	} | null>(null);

	const [isLoading, setIsLoading] = useState(true);
	const [loadError, setLoadError] = useState<LoadError | null>(null);
	/** The token the list was refused to, until it can be asked for with another. */
	const [refused, setRefused] = useState<{ token: string | null } | null>(null);
	const recheckAuth = auth.recheck;
	const loginNeeded = auth.authRequired === true && !auth.isAuthenticated;
	useEffect(() => {
		if (isLoading || loadError || firstScreenSettled) return;
		const timer = setTimeout(() => setFirstScreenSettled(true), 1500);
		return () => clearTimeout(timer);
	}, [isLoading, loadError, firstScreenSettled]);
	const [serverAnswering, setServerAnswering] = useState(false);
	const loadErrorRef = useRef(loadError);
	loadErrorRef.current = loadError;
	const [retryCount, setRetryCount] = useState(0);
	const fetchingSessionsRef = useRef(false);
	const [showSessionList, setShowSessionList] = useState(false);
	// The dashboard reached from the session list's own header. The one the
	// session bar opens belongs to the layout.
	const [listDashboardOpen, setListDashboardOpen] = useState(false);
	// Settings, over everything, opened from wherever requestOpenSettings() is
	// called: the list's gear, the tablet header's menu, a pane's menu.
	const [settingsRequest, setSettingsRequest] = useState<
		(OpenSettingsDetail & { seq: number; putAway?: boolean }) | null
	>(null);
	const settingsRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const open = (e: Event) => {
			const detail = (e as CustomEvent<OpenSettingsDetail>).detail ?? {};
			// Not even a page asked for by name takes the place of a form nobody
			// can see is still open.
			const formLeftOpen = !!settingsRef.current?.querySelector("form");
			setSettingsRequest((previous) =>
				previous?.putAway && (formLeftOpen || !detail.page)
					? { ...previous, putAway: false }
					: // A new seq remounts the screen, so asking for a page while it is
						// already open goes to that page.
						{ ...detail, seq: (previous?.seq ?? 0) + 1 },
			);
		};
		window.addEventListener(OPEN_SETTINGS_EVENT, open);
		return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
	}, []);
	/** Out of the way of a session, which may be opened while something is being
	 *  typed or a Rex update runs: hidden rather than closed, to go back to as it was. */
	const putSettingsAway = useCallback(() => {
		const focused = document.activeElement;
		// A field that is hidden may leave no blur, and its keyboard would stay.
		if (focused instanceof HTMLElement && settingsRef.current?.contains(focused)) focused.blur();
		setSettingsRequest((previous) => previous && { ...previous, putAway: true });
	}, []);

	// The session list can name a pane, not just a workspace. The layout owns
	// which pane is in front, so this is a request rather than a value.
	const [paneFocusRequest, setPaneFocusRequest] = useState<{
		blockId: string;
		requestId: number;
	} | null>(null);
	const paneFocusRequestIdRef = useRef(0);

	// Session API state (for theme updates in mobile view)
	const { sessions: apiSessions, createSession } = useWorkspaces();
	const { peers } = usePeers();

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
				return apiSession ? refreshOpenSession(session, apiSession) : session;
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

	// Decided from the token rather than the login alone: where even a login the
	// server takes is refused the list, asking at once would go round for ever.
	useEffect(() => {
		if (!refused) return;
		if (!auth.isAuthenticated) {
			setLoadError(null);
			setIsLoading(true);
			return;
		}
		if (getAuthToken() !== refused.token) {
			setRefused(null);
			handleRetry();
		} else {
			// Left refused, to go to the login if the token turns out to have run out.
			setLoadError("no-list");
			setIsLoading(false);
			recheckAuth();
		}
	}, [refused, auth.isAuthenticated, recheckAuth, handleRetry]);

	// While the server cannot be reached, keep trying without a Retry, as the
	// socket and the peer list do: on a phone the usual cause is a VPN that is
	// still connecting. The error stays on screen until a fetch gets through.
	useEffect(() => {
		if (!loadError) return;
		const retry = () => {
			if (!fetchingSessionsRef.current) setRetryCount((c) => c + 1);
		};
		const onVisible = () => {
			if (document.visibilityState === "visible") retry();
		};
		const timer = window.setInterval(retry, AUTO_RETRY_MS);
		window.addEventListener("online", retry);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener("online", retry);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [loadError]);

	// On mount (and retry), fetch sessions and restore from localStorage
	useEffect(() => {
		// A later fetch (Retry pressed while an automatic one hangs) supersedes
		// this one, which then writes nothing: answering late, it would put the
		// error back over what the later one opened.
		let superseded = false;
		const given = new AbortController();
		// A list that takes long is still loading while the server answers other
		// requests; only one that answers none is said to be unreachable.
		const fetchSessions = async (query: string): Promise<ExtendedSessionResponse[]> => {
			const token = getAuthToken();
			const res = await fetchWhileAnswering(`${API_BASE}/api/sessions${query}`, given.signal, {
				// A retry made with the error up takes it down as soon as anything answers.
				firstProbeMs: loadErrorRef.current ? 0 : undefined,
				onAnswering: () => {
					if (superseded) return;
					setServerAnswering(true);
					if (loadErrorRef.current !== "unreachable") return;
					setLoadError(null);
					setIsLoading(true);
				},
			});
			if (res.status === 401) throw new ListRefused(token);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return (await res.json()).sessions;
		};
		const fetchAndOpenSession = async () => {
			fetchingSessionsRef.current = true;
			setServerAnswering(false);
			let waitsForLogin = false;
			try {
				// This server's own first: with the peers' merged in, the answer waits
				// for a peer that is down.
				let allSessions = await fetchSessions("?local=1");
				if (superseded) return;
				// The server answered. An automatic retry got here with the error
				// still up; the spinner covers the restore below, which would
				// otherwise show as an empty list until it is done.
				setRefused(null);
				setLoadError(null);
				setIsLoading(true);
				if (allSessions.length === 0) {
					allSessions = await fetchSessions("");
					if (superseded) return;
				}

				// Try to restore previously open sessions. The initial fetch only
				// covers the local Hub, so remote-peer keys stay unresolved here —
				// same as before, they reappear once their peer's watcher hydrates.
				const savedSessionKeys = getSavedOpenSessionKeys();
				const lastSessionKey = getLastSessionKey();

				// A lost one is left for the person to start again: one they closed
				// is in the list as lost too, and would come back at every start.
				const isRunning = (s: ExtendedSessionResponse) => s.state !== "lost";
				setLostAtStart(allSessions.filter((s) => !isRunning(s)).map(sessionKeyOf));
				const wasOpen = savedSessionKeys
					.map((key) => {
						const target = parseSessionKey(key);
						return allSessions.find(
							(s) =>
								s.id === target.id &&
								isSameNotificationPeer(s.peerId, target.peerId),
						);
					})
					.filter((s): s is ExtendedSessionResponse => !!s);
				const sessionsToOpen = wasOpen.filter(isRunning).map(apiToOpenSession);

				// The first load after the main was switched on opens it, once per
				// device; every other load restores what was open, as before.
				const main = await fetchMainSettings();
				if (superseded) return;
				const mainSession =
					main?.available && main.enabled && mainOpenPending(main.enabledAt)
						? allSessions.find((s) => s.main && isRunning(s))
						: undefined;
				// A lost session opened by name is not open until it is back. Neither
				// the main nor a first session is opened in its place, but what was
				// open before is shown meanwhile.
				const openingByName = openedByNameRef.current || resumingRef.current.size > 0;
				if (mainSession && !openingByName) {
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
						requestId: ++sessionSwitchRequestIdRef.current,
					});
				} else if (sessionsToOpen.length > 0) {
					setOpenSessions((prev) => prev.reduce(withSession, sessionsToOpen));
					const validKeys = sessionsToOpen.map((s) => sessionKeyOf(s));
					const activeKey =
						lastSessionKey && validKeys.includes(lastSessionKey)
							? lastSessionKey
							: validKeys[0];
					if (!openedByNameRef.current) {
						setActiveSessionKey(activeKey);
					}
				} else if (allSessions.length > 0) {
					if (openedByNameRef.current) return;
					const first = wasOpen.length > 0 ? undefined : allSessions.find(isRunning);
					if (first) {
						const opened = apiToOpenSession(first);
						setOpenSessions([opened]);
						setActiveSessionKey(sessionKeyOf(opened));
					} else {
						setShowSessionList(true);
					}
				} else {
					if (openedByNameRef.current) return;
					if (openingByName) {
						setShowSessionList(true);
						return;
					}
					const initialSession = await createInitialSession();
					if (superseded) return;
					if (initialSession) {
						if (!openedByNameRef.current) {
							setOpenSessions([initialSession]);
							setActiveSessionKey(sessionKeyOf(initialSession));
						}
					} else {
						setShowSessionList(true);
					}
				}
			} catch (err) {
				if (superseded) return;
				if (err instanceof ListRefused) {
					waitsForLogin = true;
					setRefused({ token: err.token });
				} else {
					// Not a server without sessions: taken as one, it would be given
					// a first session, and what was open here would be forgotten.
					setLoadError(isTransientNetworkError(err) ? "unreachable" : "no-list");
				}
			} finally {
				if (!superseded) {
					fetchingSessionsRef.current = false;
					// Still loading while the login is on screen, which is what
					// keeps the saved list from being written over.
					if (!waitsForLogin) setIsLoading(false);
				}
			}
		};

		fetchAndOpenSession();
		return () => {
			superseded = true;
			given.abort();
		};
		// `t` (useTranslation) can change identity while i18n hydrates. If that
		// re-runs fetchAndOpenSession it reads localStorage from before
		// saveLastSession() and activeSessionId rewinds. So t is reached through a
		// ref and kept out of these deps.
	}, [createInitialSession, retryCount]);

	// Save to localStorage when sessions change. A session opened by name can
	// come before the first load, which still has to read what was open.
	useEffect(() => {
		if (!isLoading && !loadError && openSessions.length > 0) {
			saveOpenSessions(openSessions);
		}
	}, [openSessions, isLoading, loadError]);

	// Save active session to localStorage (only when not loading)
	useEffect(() => {
		// Don't save null during initial load - it would overwrite the saved session
		if (!isLoading && !loadError && activeSessionKey !== null) {
			saveLastSessionKey(activeSessionKey);
		}
	}, [activeSessionKey, isLoading, loadError]);

	/** All a phone needs to show a session: its layout follows `activeSessionKey`. */
	const openAndSelect = useCallback((session: OpenSession) => {
		// Added to `prev`, not the render's list: selections made in one tick
		// all see the same render and would each add the session.
		setOpenSessions((prev) => withSession(prev, session));
		setActiveSessionKey(sessionKeyOf(session));
		setShowSessionList(false);
	}, []);

	const focusBlock = useCallback((blockId: string) => {
		setPaneFocusRequest({ blockId, requestId: ++paneFocusRequestIdRef.current });
	}, []);

	/** For what arrives from outside the session list on any screen: a tablet's
	 *  layout keeps the panes it has when `activeSessionKey` changes, and has to
	 *  be asked to switch them. */
	const openAndShow = useCallback(
		(session: OpenSession, { blockId, unasked }: { blockId?: string; unasked?: boolean } = {}) => {
			openedByNameRef.current = true;
			openAndSelect(session);
			if (!unasked) {
				chooseSession();
				putSettingsAway();
			}
			setDesktopSessionSwitchRequest({
				sessionKey: sessionKeyOf(session),
				requestId: ++sessionSwitchRequestIdRef.current,
			});
			if (blockId) focusBlock(blockId);
		},
		[openAndSelect, focusBlock, putSettingsAway],
	);

	const startLostSession = useCallback(
		async (session: ExtendedSessionResponse): Promise<OpenSession | null> => {
			// Resume with the original agent's resume command when we have a
			// conversation id (Claude → ccSessionId, thread agents → agentSessionId),
			// otherwise recreate a fresh session preserving the original agent.
			let newSessionId: string;
			let newSessionName: string;
			const conversationId = threadAgentOf(session.agent)
				? session.agentSessionId
				: session.ccSessionId;
			if (conversationId && session.currentPath) {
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
					session.peerId,
				);
				if (!newSession) return null;
				newSessionId = newSession.id;
				newSessionName = newSession.name;
			}
			return {
				id: newSessionId,
				name: newSessionName,
				state: "working",
				currentPath: session.currentPath,
				ccSessionId: session.ccSessionId,
				agent: session.agent,
				agentSessionId: session.agentSessionId,
				theme: session.theme,
				peerId: session.peerId,
			};
		},
		[createSession, peers],
	);

	// A lost session with no conversation to go by is made anew by every
	// request, so asking for it again waits for the one under way.
	const resumingRef = useRef(new Map<string, Promise<OpenSession | null>>());
	/** Starts a lost session again on its own server, for every way there is to
	 *  ask for one. Says so on screen when that fails, and answers null. */
	const resumeLostSession = useCallback(
		(session: ExtendedSessionResponse): Promise<OpenSession | null> => {
			const key = sessionKeyOf(session);
			const underWay = resumingRef.current.get(key);
			if (underWay) return underWay;
			const resuming = startLostSession(session)
				.catch((err) => {
					console.error("Failed to resume lost session:", err);
					showToast({ text: t("session.resumeFailed"), error: true });
					return null;
				})
				.finally(() => resumingRef.current.delete(key));
			resumingRef.current.set(key, resuming);
			return resuming;
		},
		[startLostSession, t],
	);

	/** `openAndShow` for one from the list, which may be lost. */
	const openListed = useCallback(
		async (session: ExtendedSessionResponse) => {
			if (session.state !== "lost") {
				openAndShow(apiToOpenSession(session));
				return;
			}
			const choice = chooseSession();
			const resumed = await resumeLostSession(session);
			if (resumed && isLatestChoice(choice)) openAndShow(resumed);
		},
		[openAndShow, resumeLostSession],
	);

	const handleSelectSession = useCallback(
		async (session: ExtendedSessionResponse) => {
			const choice = chooseSession();
			if (session.state === "lost") {
				// The server hands the same workspace to every resume of one
				// conversation, so this can be one that is already open.
				const resumed = await resumeLostSession(session);
				if (resumed && isLatestChoice(choice)) openAndSelect(resumed);
				return;
			}

			openAndSelect(apiToOpenSession(session));
		},
		[openAndSelect, resumeLostSession],
	);

	// Select a specific pane within a session
	const handleSelectPane = useCallback(
		(session: ExtendedSessionResponse, blockId: string) => {
			chooseSession();
			openAndSelect(apiToOpenSession(session));
			focusBlock(blockId);
		},
		[openAndSelect, focusBlock],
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
		// No list comes before the login, however long the password takes, nor
		// from a server that cannot be reached or answers with an error.
		if (!pendingNotificationTarget || loginNeeded || loadError) return;
		const target = pendingNotificationTarget;
		const timer = window.setTimeout(() => {
			setPendingNotificationTarget((current) =>
				current === target ? null : current,
			);
		}, 15_000);
		return () => window.clearTimeout(timer);
	}, [pendingNotificationTarget, loginNeeded, loadError]);

	// Resolve against the full live API list first so notifications can open a
	// session that this device has never opened before. openSessions remains a
	// fallback while the watcher is still hydrating.
	useEffect(() => {
		if (!pendingNotificationTarget) return;
		// One conversation can be in a lost session and in the one it was resumed
		// in: the running one is what the notification came from.
		const match = findNotificationSession(
			[
				...apiSessions.filter((s) => s.state !== "lost"),
				...apiSessions.filter((s) => s.state === "lost"),
				...openSessions,
			],
			pendingNotificationTarget,
		);
		if (!match) return;

		const apiMatch = apiSessions.find(
			(session) =>
				session.id === match.id &&
				isSameNotificationPeer(session.peerId, match.peerId),
		);
		// What was open can have been resumed since, so only the list says that a
		// session is lost.
		if (!apiMatch && match.state === "lost") return;
		// Before the resume it may start, which a later list must not start again.
		setPendingNotificationTarget(null);
		if (apiMatch) void openListed(apiMatch);
		else openAndShow(match as OpenSession);
	}, [apiSessions, openSessions, pendingNotificationTarget, openAndShow, openListed]);

	// Switching the main on from the settings screen opens it on this device
	// right away. The list push that carries it may not have arrived yet, so
	// an entry is made up from the id until it does.
	useEffect(() => {
		const onOpenMain = (event: Event) => {
			const { workspaceId, peerId } = (event as CustomEvent<OpenMainDetail>).detail;
			const listed = apiSessions.find(
				(s) => s.main && s.id === workspaceId && isSameNotificationPeer(s.peerId, peerId),
			);
			// Done with once it has switched the main on, but one already out of
			// the way may hold something typed.
			setSettingsRequest((previous) => (previous?.putAway ? previous : null));
			openAndShow(
				listed
					? apiToOpenSession(listed)
					: { id: workspaceId, name: "main", state: "idle", main: true, peerId },
			);
		};
		window.addEventListener(OPEN_MAIN_EVENT, onOpenMain);
		return () => window.removeEventListener(OPEN_MAIN_EVENT, onOpenMain);
	}, [apiSessions, openAndShow]);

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
	// Not counted while the startup screen shows its error or the login: the list
	// cannot arrive until the server is reached and gives it.
	useEffect(() => {
		if (!pendingWorkspace || loadError || loginNeeded) return;
		const timer = window.setTimeout(() => setPendingWorkspace(null), 15_000);
		return () => window.clearTimeout(timer);
	}, [pendingWorkspace, loadError, loginNeeded]);
	useEffect(() => {
		if (!pendingWorkspace) return;
		const listed = apiSessions.find(
			(s) =>
				s.id === pendingWorkspace.workspaceId && isSameNotificationPeer(s.peerId, pendingWorkspace.peerId),
		);
		if (!listed) return;
		setPendingWorkspace(null);
		// One that names a block follows it there, so the session is running even
		// where the list still has it as lost.
		if (pendingWorkspace.blockId)
			openAndShow(apiToOpenSession(listed), { blockId: pendingWorkspace.blockId, unasked: pendingWorkspace.unasked });
		else void openListed(listed);
	}, [apiSessions, pendingWorkspace, openAndShow, openListed]);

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

	// Show loading (including auth check). A failed fetch ends the loading
	// but keeps this screen, which is where its error and Retry are drawn.
	if (auth.isLoading || loadError || (isLoading && !(refused && loginNeeded))) {
		return (
			<LoadingScreen
				phase={auth.isLoading ? "auth" : "sessions"}
				answering={!auth.isLoading && serverAnswering}
				error={loadError}
				onRetry={handleRetry}
			/>
		);
	}

	// Show login form if auth required but not authenticated
	if (loginNeeded) {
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
					onePaneAtATime
					activeSessionKey={activeSessionKey}
					onSelectSession={handleSelectSession}
					onSelectPane={handleSelectPane}
					onBack={openSessions.length > 0 ? handleBackFromList : undefined}
					isOnboarding={showSessionListOnboarding}
					onToggleDashboard={() => setListDashboardOpen((v) => !v)}
					dashboardOpen={listDashboardOpen}
					onOpenSettings={() => requestOpenSettings()}
				/>
				{listDashboardOpen && (
					<MobileDashboard onClose={() => setListDashboardOpen(false)} />
				)}
				{showSessionListOnboarding && (
					<Onboarding
						type="sessionList"
						onComplete={completeSessionListOnboarding}
					/>
				)}
				{mainCardTour && <Onboarding type="mainCard" onComplete={completeMainCardOnboarding} />}
				{lampsTour && <Onboarding type="lamps" onComplete={completeLampsOnboarding} />}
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
				lostAtStart={lostAtStart}
				onResumeLostSession={resumeLostSession}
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

			<ModelPreload />

			<LinkMenu />

			<SpacesOverlay />

			<MoveUi phone={deviceType === "mobile"} />

			<FieldKeyboard phone={deviceType === "mobile"} />

			{settingsRequest && (
				// Outside the Activity, which takes the refs in it while it hides.
				<div key={settingsRequest.seq} ref={settingsRef}>
					<Activity mode={settingsRequest.putAway ? "hidden" : "visible"}>
						<SettingsScreen
							phone={deviceType === "mobile"}
							initialPage={settingsRequest.page}
							onClose={() => setSettingsRequest(null)}
							canLogOut={!!auth.token}
						/>
					</Activity>
				</div>
			)}

			{terminalTour && !(deviceType === "mobile" ? showSessionList : sessionModalOpen) && (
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
			{/* Its steps are on the session list, which a tablet shows in the modal. */}
			{lampsTour && deviceType !== "mobile" && sessionModalOpen && (
				<Onboarding type="lamps" onComplete={completeLampsOnboarding} />
			)}
		</>
	);
}
