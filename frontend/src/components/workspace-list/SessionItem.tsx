import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronDown, GripVertical, Play, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	AGENT_PROVIDERS,
	type BlockInfo,
	type ExtendedSessionResponse,
	isAgentProvider,
	LOCAL_PEER_ID,
} from "../../../../shared/types";
import { LONG_PRESS_STYLE, useLongPress } from "../../hooks/useLongPress";
import { storageKey } from "../../utils/app-storage";
import { formatRelativeTime } from "../../utils/format";
import { sessionTitle } from "../../utils/main-session";
import { toHomeShortPath } from "../../utils/path";
import {
	cardPanes,
	isPrimaryPane,
	namedPanes,
	nearlyFullContext,
	paneGroups,
	paneStateKey,
	paneStatement,
	pickLeadPane,
	windowName,
} from "../../utils/session-card";
import { sessionAccent } from "../../utils/session-colors";
import { MainCard } from "./MainCard";
import {
	ContextPercent,
	PaneRow,
	paneName,
	StateLamp,
	StatementText,
	stateTextClass,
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
	const { t } = useTranslation();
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
						aria-label={t("session.reorder")}
						className="flex w-[30px] shrink-0 items-center justify-center text-th-text-faint hover:text-th-text-secondary touch-none cursor-grab active:cursor-grabbing"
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


interface SessionItemProps {
	session: ExtendedSessionResponse;
	/** The other workspaces' standing, counted on the main's card. */
	mainTally?: { waiting: number; working: number };
	/**
	 * Whether the screen this list opens onto shows one pane at a time. Windows
	 * and splits are then the same thing to the person, so panes are listed flat.
	 */
	onePaneAtATime?: boolean;
	onSelect: (session: ExtendedSessionResponse) => void;
	onSelectPane?: (session: ExtendedSessionResponse, blockId: string) => void;
	onShowMenu: (session: ExtendedSessionResponse) => void;
	onResume?: (session: ExtendedSessionResponse) => void;
	onDelete?: (session: ExtendedSessionResponse) => void;
	onPaneMenu?: (session: ExtendedSessionResponse, pane: BlockInfo, name: string) => void;
	/** Switch the session to a window; false when it did not, and then nothing opens. */
	onSelectTab?: (
		session: ExtendedSessionResponse,
		windowId: string,
	) => Promise<boolean>;
	onCreateTab?: (session: ExtendedSessionResponse) => void;
}

const PILL =
	"inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-lg border border-th-border text-[14px] whitespace-nowrap text-th-text hover:bg-th-surface transition-colors";

function SessionItem(props: SessionItemProps) {
	const { session } = props;
	// The peer color ranks below the theme: a peer color only says which server a
	// session lives on, so an explicit theme from the user wins.
	const remote = !!session.peerId && session.peerId !== LOCAL_PEER_ID;
	const accentColor =
		sessionAccent(session.theme) ?? (remote ? session.peerColor : undefined);

	if (session.state === "lost") {
		return <LostCard {...props} accentColor={accentColor} />;
	}
	if (session.main) {
		return (
			<MainCard
				session={session}
				accentColor={accentColor}
				mainTally={props.mainTally}
				onSelect={props.onSelect}
				onShowMenu={props.onShowMenu}
			/>
		);
	}
	return <SessionCard {...props} accentColor={accentColor} />;
}

function AccentBand({ color }: { color?: string }) {
	if (!color) return null;
	return (
		<div
			className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full"
			style={{ backgroundColor: color }}
		/>
	);
}

function PeerName({ session }: { session: ExtendedSessionResponse }) {
	if (!session.peerNickname || !session.peerId || session.peerId === LOCAL_PEER_ID) {
		return null;
	}
	return (
		<span
			className="max-w-[8rem] shrink-0 truncate rounded-full border border-current px-2"
			style={{ color: session.peerColor ?? "#64748b" }}
		>
			{session.peerNickname}
		</span>
	);
}

/** A session from before a restart: nothing runs in it until it is resumed. */
function LostCard({
	session,
	accentColor,
	onResume,
	onDelete,
}: SessionItemProps & { accentColor?: string }) {
	const { t } = useTranslation();
	const path = toHomeShortPath(session.currentPath);
	const agent =
		session.agent && isAgentProvider(session.agent)
			? t(AGENT_PROVIDERS[session.agent].labelKey)
			: undefined;
	return (
		<div className="relative h-full px-3.5 py-3 select-none">
			<AccentBand color={accentColor} />
			<div className="flex items-baseline gap-2.5">
				<h3 className="text-[16px] font-semibold text-th-text-muted truncate min-w-0">
					{sessionTitle(session, t)}
				</h3>
				<span className="ml-auto shrink-0 text-[13px] text-th-text-muted">
					{t("session.lost")}
				</span>
			</div>
			<div className="mt-0.5 flex items-center gap-x-3 text-[13px] text-th-text-muted">
				<PeerName session={session} />
				{agent && <span className="shrink-0">{agent}</span>}
				<span className="font-mono truncate min-w-0">{path}</span>
			</div>
			<div className="mt-2.5 flex gap-2">
				<button
					type="button"
					onClick={() => onResume?.(session)}
					className={PILL}
				>
					<Play className="w-3.5 h-3.5" aria-hidden="true" />
					{t("session.resume")}
				</button>
				<button type="button" onClick={() => onDelete?.(session)} className={PILL}>
					<X className="w-3.5 h-3.5" aria-hidden="true" />
					{t("common.delete")}
				</button>
			</div>
		</div>
	);
}

/** The cards left open, kept past the list: opening a pane unmounts it, and
 *  the person comes back for the next one. */
const openCards = new Set<string>();

/**
 * A session's card. Closed, it says whether the person is needed, in three
 * lines at most, and its body opens the pane that says so. Open, it lists every
 * pane, each a way in; only the arrow opens and closes it.
 */
function SessionCard({
	session,
	accentColor,
	onePaneAtATime = false,
	onSelect,
	onSelectPane,
	onShowMenu,
	onResume,
	onPaneMenu,
	onSelectTab,
	onCreateTab,
}: SessionItemProps & { accentColor?: string }) {
	const { t } = useTranslation();
	const cardKey = sessionCompositeKey(session);
	const [open, setOpen] = useState(() => openCards.has(cardKey));
	const toggle = () => {
		if (open) openCards.delete(cardKey);
		else openCards.add(cardKey);
		setOpen(!open);
	};
	const bodyId = useId();
	const { consumeLongPress, handlers } = useLongPress(() => onShowMenu(session));

	const panes = cardPanes(session);
	const lead = pickLeadPane(panes);
	const title = sessionTitle(session, t);
	const path = toHomeShortPath(session.currentPath);

	const openPane = async (pane: BlockInfo | undefined) => {
		if (!pane || panes.length === 1 || !onSelectPane) {
			onSelect(session);
			return;
		}
		// The terminal shows one window at a time. Switch before opening the pane,
		// or the tap lands on some other window's.
		const activeWindowId =
			session.activeWindowId ?? session.windows?.find((w) => w.active)?.id;
		if (pane.windowId && activeWindowId && pane.windowId !== activeWindowId) {
			if (!(await onSelectTab?.(session, pane.windowId))) return;
		}
		onSelectPane(session, pane.blockId);
	};

	// An agent that is no longer running, with a conversation to pick up.
	const canResume =
		!session.agent && !!(session.ccSessionId || session.agentSessionId);

	// Shown only for the first few visits.
	const hintKey = storageKey("longpress-hint-seen");
	const hintSeen =
		typeof localStorage !== "undefined" && localStorage.getItem(hintKey);
	if (!hintSeen && typeof localStorage !== "undefined") {
		localStorage.setItem(hintKey, "1");
	}

	return (
		<div className="relative h-full">
			<AccentBand color={accentColor} />
			<div className="flex items-stretch">
				<button
					type="button"
					onClick={(e) => {
						if (!consumeLongPress(e)) void openPane(lead);
					}}
					{...handlers}
					style={LONG_PRESS_STYLE}
					className="flex-1 min-w-0 pl-3.5 pr-1 py-3 text-left select-none transition-colors hover:bg-th-surface active:bg-th-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
				>
					{open ? (
						<>
							<span className="block text-[16px] font-semibold text-th-text [overflow-wrap:anywhere]">
								{title}
							</span>
							<span className="mt-0.5 flex items-center gap-x-3 text-[13px] text-th-text-muted">
								<PeerName session={session} />
								<span className="font-mono truncate min-w-0">{path}</span>
							</span>
						</>
					) : (
						<ClosedSummary
							session={session}
							panes={panes}
							lead={lead}
							title={title}
							path={path}
							onePaneAtATime={onePaneAtATime}
						/>
					)}
					{!hintSeen && (
						<span className="block text-[12px] text-th-text-faint mt-1">
							{t("session.longPressHint")}
						</span>
					)}
				</button>
				{canResume && (
					<button
						type="button"
						onClick={() => onResume?.(session)}
						className={`${PILL} self-center ml-2`}
					>
						{t("session.resume")}
					</button>
				)}
				<button
					type="button"
					onClick={toggle}
					aria-expanded={open}
					aria-controls={open ? bodyId : undefined}
					aria-label={t(open ? "session.collapse" : "session.expand", { name: title })}
					className="w-[52px] min-h-[44px] shrink-0 flex items-center justify-center text-th-text-muted hover:bg-th-surface transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
				>
					<ChevronDown
						aria-hidden="true"
						className={`w-[18px] h-[18px] transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
					/>
				</button>
			</div>
			{open && (
				<div id={bodyId} className="px-3 pb-2">
					<PaneList
						session={session}
						panes={panes}
						onePaneAtATime={onePaneAtATime}
						onOpen={(pane) => void openPane(pane)}
						onMenu={onPaneMenu && ((pane, name) => onPaneMenu(session, pane, name))}
					/>
					{onCreateTab && (
						<button
							type="button"
							onClick={() => onCreateTab(session)}
							className="w-full min-h-[44px] flex items-center gap-2 px-3 rounded-md text-[14px] text-th-text-muted hover:text-th-text hover:bg-th-surface transition-colors"
						>
							<Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
							{t("session.newTab")}
						</button>
					)}
				</div>
			)}
		</div>
	);
}

/** How many panes the third line names before it counts the rest. */
const NAMED_PANES = { one: 3, many: 4 } as const;

function ClosedSummary({
	session,
	panes,
	lead,
	title,
	path,
	onePaneAtATime,
}: {
	session: ExtendedSessionResponse;
	panes: BlockInfo[];
	lead: BlockInfo | undefined;
	title: string;
	path: string;
	onePaneAtATime: boolean;
}) {
	const { t, i18n } = useTranslation();
	const stateOf = (pane: BlockInfo) =>
		t(paneStateKey(session, pane, isPrimaryPane(session, pane, panes)));
	const reports = (pane: BlockInfo) => !!(pane.agent || pane.program);
	const statement = lead && paneStatement(session, lead, panes);
	const waiting = lead?.indicatorState === "waiting_input";
	const quiet = !lead || !reports(lead) || stateOf(lead) === t("session.state.idle");
	const context = nearlyFullContext(panes);
	const remote = !!session.peerId && session.peerId !== LOCAL_PEER_ID;
	const room = onePaneAtATime ? NAMED_PANES.one : NAMED_PANES.many;
	const { shown, hidden } = namedPanes(
		panes,
		Math.max(1, room - (context === undefined ? 0 : 1) - (remote ? 1 : 0)),
		lead,
	);

	return (
		<>
			<span className="flex items-baseline gap-2.5">
				<span className="text-[16px] font-semibold text-th-text truncate min-w-0">
					{title}
				</span>
				{!quiet && (
					<span
						className={`ml-auto shrink-0 text-[13px] whitespace-nowrap ${stateTextClass(lead)}`}
					>
						{stateOf(lead)}
					</span>
				)}
			</span>
			{statement && <StatementText statement={statement} lines={waiting ? 2 : 1} />}
			<span className="mt-1 flex items-center gap-x-3 text-[13px] text-th-text-muted">
				<PeerName session={session} />
				<span className="flex min-w-0 items-center gap-x-3">
					{shown.map((pane) => (
						// The pane the card speaks for is the last whose name is cut.
						<span
							key={pane.blockId}
							className={`flex min-w-0 items-center gap-1.5 ${pane === lead ? "shrink" : "shrink-[8]"}`}
						>
							<StateLamp pane={pane} label={reports(pane) ? stateOf(pane) : undefined} />
							<span className="truncate">{paneName(pane, t)}</span>
						</span>
					))}
					{hidden > 0 && (
						<span className="shrink-0">
							<span aria-hidden="true">+{hidden}</span>
							<span className="sr-only">{t("session.morePanes", { count: hidden })}</span>
						</span>
					)}
				</span>
				{context !== undefined && (
					<span className="shrink-0">
						<ContextPercent percent={context} />
					</span>
				)}
				{statement?.at && (
					<span className={`shrink-0 whitespace-nowrap ${onePaneAtATime ? "ml-auto" : ""}`}>
						{formatRelativeTime(statement.at, t, i18n.language)}
					</span>
				)}
				{!onePaneAtATime && path && (
					<span className="flex-1 basis-0 min-w-0 truncate text-right font-mono">{path}</span>
				)}
			</span>
		</>
	);
}

function PaneList({
	session,
	panes,
	onePaneAtATime,
	onOpen,
	onMenu,
}: {
	session: ExtendedSessionResponse;
	panes: BlockInfo[];
	onePaneAtATime: boolean;
	onOpen: (pane: BlockInfo) => void;
	onMenu?: (pane: BlockInfo, name: string) => void;
}) {
	const groups = paneGroups(session, panes);
	// Once one window is split, what is on screen together has to be told from
	// what is not, so every window gets a frame and every row its place in it.
	const framed = !onePaneAtATime && groups.some((g) => g.split);
	return groups.map((group) => (
		<div
			key={group.window?.id ?? "only"}
			className={framed ? "border border-th-border rounded-xl overflow-hidden mb-2.5" : undefined}
		>
			{group.panes.map((pane, i) => (
				<PaneRow
					key={pane.blockId}
					session={session}
					pane={pane}
					panes={panes}
					primary={isPrimaryPane(session, pane, panes)}
					windowName={windowName(session.windows, group.window?.id)}
					mapOf={framed ? group.panes : undefined}
					onePaneAtATime={onePaneAtATime}
					divided={!framed || i > 0}
					onOpen={onOpen}
					onMenu={onMenu}
				/>
			))}
		</div>
	));
}
