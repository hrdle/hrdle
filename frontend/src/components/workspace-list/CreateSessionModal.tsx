import { Check, Copy, ExternalLink, Pencil } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	AGENT_PROVIDERS,
	type AgentAvailabilityResponse,
	type AgentProvider,
	DEFAULT_AGENT_PROVIDER,
	LOCAL_PEER_ID,
	type PeerClientView,
	type PeerHistoryProjectsResponse,
	PLAIN_SHELL,
	type SessionLaunch,
} from "../../../../shared/types";
import { API_BASE, authFetch } from "../../services/api";
import { copyText } from "../../utils/clipboard";
import { isPhone } from "../../utils/device-type";
import { getBookmarks } from "../../utils/file-places";
import {
	autoName,
	baseName,
	buildPlaces,
	type Choice,
	choiceOn,
	nextChoice,
	rememberedLaunch,
	rememberLaunch,
	startingLaunch,
} from "../../utils/new-session-places";
import { toHomeShortPath } from "../../utils/path";
import { Button } from "../ui/Button";
import { ErrorBanner } from "../ui/ErrorBanner";
import { Sheet } from "../ui/Sheet";
import { AgentPicker } from "./AgentPicker";
import { MachinePicker } from "./MachinePicker";
import { FIELD_CLASS, PickerField } from "./PickerField";
import { browseFolder, makeFolder, PlacePicker } from "./PlacePicker";

/**
 * Which agents the chosen server can start. Unknown (an older server, or one
 * that could not be reached) comes back empty, and every agent stays offered.
 */
async function fetchAgentAvailability(
	peerId: string,
): Promise<AgentAvailabilityResponse["agents"]> {
	const url =
		peerId === LOCAL_PEER_ID
			? `${API_BASE}/api/agents/availability`
			: `${API_BASE}/api/peers/${encodeURIComponent(peerId)}/agents/availability`;
	try {
		const response = await authFetch(url);
		if (!response.ok) return {};
		return ((await response.json()) as AgentAvailabilityResponse).agents ?? {};
	} catch {
		return {};
	}
}

function InstallHint({ agent }: { agent: AgentProvider }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	const { command, url } = AGENT_PROVIDERS[agent].install;
	const label = t(AGENT_PROVIDERS[agent].labelKey);
	return (
		<div
			className="mt-2 rounded border border-th-warning/40 bg-th-warning/10 p-2 text-xs text-th-text"
			data-testid="agent-install-hint"
		>
			<p className="mb-1.5">{t("session.agentNotInstalled", { agent: label })}</p>
			<div className="flex items-center gap-1.5">
				<code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-th-bg px-2 py-1 font-mono text-[11px]">
					{command}
				</code>
				<button
					type="button"
					onClick={async () => {
						if (await copyText(command)) {
							setCopied(true);
							setTimeout(() => setCopied(false), 1500);
						}
					}}
					className="shrink-0 rounded p-1.5 hover:bg-th-surface-active"
					aria-label={t("session.copyInstallCommand")}
					title={t("session.copyInstallCommand")}
				>
					{copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
				</button>
			</div>
			<a
				href={url}
				target="_blank"
				rel="noreferrer"
				className="mt-1.5 inline-flex items-center gap-1 text-th-text hover:underline"
			>
				{t("session.agentInstallGuide", { agent: label })}
				<ExternalLink className="h-3 w-3" />
			</a>
		</div>
	);
}

/** Every machine's folders with a conversation; null when the history cannot be read. */
async function fetchProjects(): Promise<PeerHistoryProjectsResponse | null> {
	try {
		const response = await authFetch(`${API_BASE}/api/peers/projects`, {}, 8000);
		return response.ok ? ((await response.json()) as PeerHistoryProjectsResponse) : null;
	} catch {
		return null;
	}
}

/**
 * The width the sheet gives its content and the height its layer has for it.
 * Measured, not asked of the screen: the keyboard takes its room from the
 * layer, beside the sheet or under it, and the screen's size does not change.
 */
function useRoom(content: React.RefObject<HTMLElement | null>): { width: number; height: number } {
	const [room, setRoom] = useState({ width: window.innerWidth, height: window.innerHeight });
	useLayoutEffect(() => {
		const el = content.current;
		const layer = el?.closest('[role="dialog"]')?.parentElement;
		if (!el || !layer) return;
		const measure = () => {
			const style = getComputedStyle(layer);
			const next = {
				width: el.clientWidth,
				height: layer.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom),
			};
			setRoom((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		observer.observe(layer);
		return () => observer.disconnect();
	}, [content]);
	return room;
}

/** The settings go beside the folders when the content is this wide and the layer this tall; under them otherwise. */
const COLUMNS_FROM = { width: 620, height: 440 };
/** A footer of one row: where height is short and the width holds the settings and the action side by side. */
const ONE_ROW = { below: 500, from: 560 };
/** Below this height the footer gives its room to the rows while the field is typed into. */
const ROWS_ONLY_BELOW = 400;

export interface OpenSessionPlace {
	name: string;
	path?: string;
	peerId: string;
}

/**
 * A new session: choose a folder, then start. The folder leads because it is
 * the one thing that differs each time; the name follows from it, and the
 * agent and the machine are the ones used last.
 */
export function CreateSessionModal({
	onConfirm,
	onCancel,
	existingNames,
	openSessions,
	externalError,
	agentFailure,
	onOpenCreated,
	peers,
}: {
	onConfirm: (
		name: string,
		workingDir?: string,
		agent?: SessionLaunch,
		peerId?: string,
	) => Promise<void>;
	onCancel: () => void;
	existingNames: Set<string>;
	/** Every machine's open sessions, for the folders they are in. */
	openSessions: OpenSessionPlace[];
	externalError?: string | null;
	/** The workspace was created but its agent did not start. */
	agentFailure?: { name: string; agent: AgentProvider; message: string } | null;
	onOpenCreated?: () => void;
	peers: PeerClientView[];
}) {
	const { t } = useTranslation();
	const [phone] = useState(isPhone);
	const content = useRef<HTMLDivElement>(null);
	const room = useRoom(content);
	const columns = !phone && room.width >= COLUMNS_FROM.width && room.height >= COLUMNS_FROM.height;
	const short = room.height < ONE_ROW.below && room.width >= ONE_ROW.from;
	// A press on a row blurs the field first; the footer coming back at once
	// would move the row from under the finger.
	const [searching, setSearching] = useState(false);
	const searchEnd = useRef(0);
	const onSearching = (on: boolean) => {
		window.clearTimeout(searchEnd.current);
		if (on) setSearching(true);
		else searchEnd.current = window.setTimeout(() => setSearching(false), 300);
	};
	useEffect(() => () => window.clearTimeout(searchEnd.current), []);

	// What was used last, unless it cannot be used now; `notice` says which.
	const [start] = useState(() => startingLaunch(rememberedLaunch(), peers));
	const [agent, setAgent] = useState<SessionLaunch>(start.agent);
	const [agentFrom, setAgentFrom] = useState<"last" | "default" | "chosen" | "fallback">(start.same.agent ? "last" : "default");
	const [lostAgent, setLostAgent] = useState<AgentProvider | null>(null);
	const [peerId, setPeerId] = useState(start.peerId);
	const [peerChosen, setPeerChosen] = useState(false);
	// Kept with the machine it was chosen on: only that machine's own is used, shown or started in.
	const [choice, setChoice] = useState<Choice | null>(null);
	const here = choiceOn(choice, peerId);
	const chosen = here?.path ?? null;
	const onChoose = useMemo(() => {
		const from = peerId;
		return (picked: { path: string; create?: boolean } | null) => setChoice((prev) => nextChoice(prev, from, picked));
	}, [peerId]);
	const [folderError, setFolderError] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [editingName, setEditingName] = useState(false);
	const [creating, setCreating] = useState(false);
	const nameInput = useRef<HTMLInputElement>(null);
	const nameLabelId = useId();
	const nameValueId = useId();

	const isRemote = peerId !== LOCAL_PEER_ID;
	const [availability, setAvailability] = useState<{
		peerId: string;
		agents: AgentAvailabilityResponse["agents"];
	} | null>(null);
	useEffect(() => {
		let cancelled = false;
		fetchAgentAvailability(peerId).then((agents) => {
			if (!cancelled) setAvailability({ peerId, agents });
		});
		return () => {
			cancelled = true;
		};
	}, [peerId]);
	const availableOnPeer = availability?.peerId === peerId ? availability.agents : {};
	const isMissing = (id: AgentProvider) => availableOnPeer[id]?.installed === false;
	const missingAgent = agent !== PLAIN_SHELL && isMissing(agent) ? agent : null;

	// The agent used last is not on this machine: back to the default, and say
	// so. One the person picked here stays, with how to install it.
	useEffect(() => {
		if (agentFrom !== "last" || !missingAgent || missingAgent === DEFAULT_AGENT_PROVIDER) return;
		setLostAgent(missingAgent);
		setAgent(DEFAULT_AGENT_PROVIDER);
		setAgentFrom("fallback");
	}, [agentFrom, missingAgent]);

	const [home, setHome] = useState<{ peerId: string; path: string | null } | null>(null);
	useEffect(() => {
		let cancelled = false;
		void browseFolder(peerId).then((listing) => {
			if (!cancelled) setHome({ peerId, path: listing?.path ?? null });
		});
		return () => {
			cancelled = true;
		};
	}, [peerId]);
	const homeHere = home?.peerId === peerId ? home : null;

	const [projects, setProjects] = useState<PeerHistoryProjectsResponse | null | undefined>(undefined);
	useEffect(() => {
		let cancelled = false;
		void fetchProjects().then((answer) => {
			if (!cancelled) setProjects(answer);
		});
		return () => {
			cancelled = true;
		};
	}, []);
	const recent =
		projects === undefined
			? "loading"
			: projects === null || projects.errors?.some((e) => e.peerId === peerId)
				? "failed"
				: "ready";
	const [bookmarks] = useState(getBookmarks);
	const places = useMemo(
		() =>
			buildPlaces({
				projects: (projects?.projects ?? []).filter((p) => p.peerId === peerId),
				sessions: openSessions.filter((s) => s.peerId === peerId),
				// Starred in this browser's file viewer, which does not say on which machine.
				bookmarks: peerId === LOCAL_PEER_ID ? bookmarks : [],
			}),
		[projects, openSessions, bookmarks, peerId],
	);

	const auto = chosen ? autoName(chosen, existingNames) : "";
	const sessionName = name.trim() || auto;
	useEffect(() => {
		if (editingName) nameInput.current?.focus();
	}, [editingName]);

	const submit = async () => {
		if (missingAgent || !here || creating) return;
		setCreating(true);
		setFolderError(null);
		// What a fallback put here was not chosen: the next sheet tries last time's again.
		const last = rememberedLaunch();
		rememberLaunch(agentFrom === "fallback" ? last.agent : agent, start.lostMachine && !peerChosen ? last.peerId : here.peerId);
		try {
			if (here.create) {
				const failed = await makeFolder(here.peerId, here.path).catch((e) => (e instanceof Error ? e.message : String(e)));
				if (failed) {
					setFolderError(t("session.folderNotMade", { path: toHomeShortPath(here.path), message: failed }));
					return;
				}
				// Made now: a second press after a failed start must not make it again.
				setChoice((prev) => (prev === choice ? { peerId: here.peerId, path: here.path } : prev));
			}
			await onConfirm(sessionName, here.path, agent, here.peerId === LOCAL_PEER_ID ? undefined : here.peerId);
		} finally {
			setCreating(false);
		}
	};

	const compact = !columns;
	const nameField = editingName ? (
		<label className="block min-w-0 flex-1">
			<span className={compact ? "sr-only" : "mb-1 block text-caption text-th-text-secondary"}>
				{t("session.sessionName")}
			</span>
			<input
				ref={nameInput}
				type="text"
				value={name}
				placeholder={auto || t("session.sessionNamePlaceholder")}
				onChange={(e) => setName(e.target.value)}
				onKeyDown={(e) => e.key === "Enter" && void submit()}
				onBlur={() => setEditingName(false)}
				data-testid="session-name"
					data-kb-beside
				className={`${FIELD_CLASS} w-full border-th-text-muted placeholder-th-text-muted`}
			/>
			{!compact && <span className="mt-1 block text-caption text-th-text-muted">{t("session.nameEmptyHint")}</span>}
		</label>
	) : (
		<PickerField
			label={t("session.sessionName")}
			labelId={nameLabelId}
			valueId={nameValueId}
			value={sessionName || (compact ? t("session.nameAuto") : "—")}
			hint={name.trim() ? undefined : t("session.nameFromFolder")}
			compact={compact}
			onOpen={() => setEditingName(true)}
			testId="session-name-field"
			icon={<Pencil aria-hidden="true" className="h-4 w-4 shrink-0 text-th-text-muted" />}
		/>
	);
	const agentField = (
		<AgentPicker
			label={t("session.agent")}
			value={agent}
			onChange={(next) => {
				setAgent(next);
				setAgentFrom("chosen");
			}}
			isMissing={isMissing}
			compact={compact}
			hint={agentFrom === "last" ? t("session.sameAsLast") : undefined}
		/>
	);
	const machineField = peers.length > 1 && (
		<MachinePicker
			peers={peers}
			value={peerId}
			onChange={(next) => {
				if (next === peerId) return;
				setPeerId(next);
				setPeerChosen(true);
				setChoice(null);
				setFolderError(null);
			}}
			compact={compact}
			hint={!peerChosen && start.same.machine ? t("session.sameAsLast") : undefined}
		/>
	);
	const notes = (
		<>
			{start.lostMachine && !peerChosen && (
				<p className="text-caption text-th-text-muted" data-testid="machine-fallback">
					{t("session.machineFallback", { name: start.lostMachine })}
				</p>
			)}
			{lostAgent && agentFrom === "fallback" && (
				<p className="text-caption text-th-text-muted" data-testid="agent-fallback">
					{t("session.agentFallback", {
						agent: t(AGENT_PROVIDERS[lostAgent].labelKey),
						fallback: t(AGENT_PROVIDERS[DEFAULT_AGENT_PROVIDER].labelKey),
					})}
				</p>
			)}
			{missingAgent && <InstallHint agent={missingAgent} />}
			{agent === PLAIN_SHELL && (
				<p className="text-caption text-th-text-muted" data-testid="plain-shell-hint">
					{t("session.plainShellHint")}
				</p>
			)}
			{folderError && <ErrorBanner title={folderError} />}
			{externalError && <ErrorBanner title={externalError} />}
			{agentFailure && (
				<div role="alert" className="break-words text-caption text-th-warning">
					{t("session.agentStartFailed", {
						name: agentFailure.name,
						agent: t(AGENT_PROVIDERS[agentFailure.agent].labelKey),
						message: agentFailure.message,
					})}
				</div>
			)}
		</>
	);
	const action = agentFailure ? (
		// Creating again would make a second workspace beside the one that
		// already exists.
		<Button variant="primary" block onClick={onOpenCreated}>
			{t("session.openWorkspace")}
		</Button>
	) : (
		<Button variant="primary" block disabled={!chosen || creating || !!missingAgent} onClick={() => void submit()} data-testid="start-session">
			{creating && agent !== PLAIN_SHELL
				? t("session.startingAgent")
				: chosen
					? t(here?.create ? "session.createAndStartIn" : "session.startIn", { path: toHomeShortPath(chosen) })
					: t("session.chooseFolderFirst")}
		</Button>
	);
	const picker = (
		<PlacePicker
			key={peerId}
			peerId={peerId}
			home={homeHere?.path ?? null}
			places={places}
			recent={recent}
			chosen={chosen}
			chosenIsNew={!!here?.create}
			onChoose={onChoose}
			onSearching={onSearching}
		/>
	);
	const homeFailed = homeHere && homeHere.path === null && (
		<ErrorBanner title={t("session.machineNoAnswer")} className="mb-3" />
	);

	const rowsOnly = !columns && room.height < ROWS_ONLY_BELOW && searching;
	// The footer's height while it shows, kept as empty rows once it gives way:
	// a sheet that shrank on the press that focused the field would move the
	// field from under the finger, and the press would land on the backdrop.
	const footerHeight = useRef(0);
	useLayoutEffect(() => {
		const sheet = content.current?.closest('[role="dialog"]');
		if (!columns && !rowsOnly && sheet?.lastElementChild) footerHeight.current = (sheet.lastElementChild as HTMLElement).offsetHeight;
	});
	const footer = (
		<div className="flex flex-col gap-2">
			{notes}
			{/* One row where there is no height to spare, the action taking what the settings leave. */}
			<div className={short ? "flex items-center gap-2" : "flex flex-col gap-2"}>
				<div className="flex min-w-0 gap-2">
					{nameField}
					{!editingName && agentField}
					{!editingName && machineField}
				</div>
				<div className={short ? "min-w-0 flex-1" : ""}>{action}</div>
			</div>
		</div>
	);
	return (
		<Sheet
			label={t("session.newSession")}
			title
			width="lg"
			phone={phone}
			onClose={onCancel}
			// A press on a row blurs the field and brings the footer back, by
			// which time the row has been pressed.
			footer={columns || rowsOnly ? undefined : footer}
		>
			{homeFailed}
			{/* The picker stays the first child in both layouts, or it would start over when the keyboard narrows the sheet. */}
			<div ref={content} className={columns ? "flex gap-5" : ""} data-testid="new-session-fields">
				{picker}
				{columns && (
					<div className="sticky top-0 flex w-[264px] shrink-0 flex-col gap-3 self-start border-l border-th-border pl-5">
						<div>
							<div className="mb-1 text-caption text-th-text-secondary">{t("session.folder")}</div>
							{chosen ? (
								<div className="rounded-control bg-th-surface-active px-3 py-2" data-testid="chosen-folder">
									<div className="truncate text-title font-semibold">{baseName(chosen)}</div>
									<div className="truncate font-mono text-caption text-th-text-muted">{toHomeShortPath(chosen)}</div>
								</div>
							) : (
								<div className="rounded-control border border-dashed border-th-border px-3 py-2 text-body text-th-text-muted">
									{t("session.chooseFromLeft")}
								</div>
							)}
						</div>
						{nameField}
						<div>{agentField}</div>
						{machineField && <div>{machineField}</div>}
						{notes}
						<div className="mt-1">{action}</div>
					</div>
				)}
			</div>
			{rowsOnly && <div aria-hidden="true" style={{ height: footerHeight.current }} />}
		</Sheet>
	);
}
