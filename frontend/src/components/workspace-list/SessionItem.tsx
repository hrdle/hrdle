import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronDown, GripVertical, Play, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardGroup } from "../../../../shared/board-groups";
import {
	AGENT_PROVIDERS,
	type BlockInfo,
	type ExtendedSessionResponse,
	isAgentProvider,
	LOCAL_PEER_ID,
} from "../../../../shared/types";
import { LONG_PRESS_STYLE, useLongPress } from "../../hooks/useLongPress";
import { useMarkColor } from "../../hooks/useMarkColor";
import { storageKey } from "../../utils/app-storage";
import { formatRelativeTime } from "../../utils/format";
import { sessionTitle } from "../../utils/main-session";
import { toHomeShortPath, workFolder } from "../../utils/path";
import {
	cardLead,
	isPrimaryPane,
	namedPanes,
	nearlyFullContext,
	paneCounts,
	paneGroups,
	windowName,
} from "../../utils/session-card";
import { Button } from "../ui/Button";
import { sessionAccent } from "../../utils/session-colors";
import { MainCard } from "./MainCard";
import {
	ContextPercent,
	PaneRow,
	paneName,
	StateCounts,
	StateLabel,
	StatementText,
	WorkFolder,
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
			data-onboarding={index <= 1 ? "session-item" : undefined}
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
	/** The other workspaces' states, drawn on the main's card. */
	others?: BoardGroup[];
	/** The session open behind the list: its lamp is the icon's eleven. */
	selected?: boolean;
	/** Its server stopped answering: the card shows the state as last reported. */
	still?: boolean;
	/**
	 * Whether the screen this list opens onto shows one pane at a time. Windows
	 * and splits are then the same thing to the person, so panes are listed flat.
	 */
	onePaneAtATime?: boolean;
	onSelect: (session: ExtendedSessionResponse) => void;
	/** Open a pane of the session, switching to its window first. */
	onOpenPane: (session: ExtendedSessionResponse, pane: BlockInfo | undefined) => void;
	onShowMenu: (session: ExtendedSessionResponse) => void;
	onResume?: (session: ExtendedSessionResponse) => void;
	onDelete?: (session: ExtendedSessionResponse) => void;
	onPaneMenu?: (session: ExtendedSessionResponse, pane: BlockInfo, name: string) => void;
	onCreateTab?: (session: ExtendedSessionResponse) => void;
}

export function SessionItem(props: SessionItemProps) {
	const { session } = props;
	const markColor = useMarkColor();
	// The peer color ranks below the theme: a peer color only says which server a
	// session lives on, so an explicit theme from the user wins.
	const remote = !!session.peerId && session.peerId !== LOCAL_PEER_ID;
	const accentColor = markColor(
		sessionAccent(session.theme) ?? (remote ? session.peerColor : undefined),
	);

	if (session.state === "lost") {
		return <LostCard {...props} accentColor={accentColor} />;
	}
	if (session.main) {
		return (
			<MainCard
				session={session}
				accentColor={accentColor}
				others={props.others}
				still={props.still}
				band={props.selected}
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
	const markColor = useMarkColor();
	if (!session.peerNickname || !session.peerId || session.peerId === LOCAL_PEER_ID) {
		return null;
	}
	return (
		<span
			className="max-w-[8rem] shrink-0 truncate rounded-full border border-current px-2"
			style={{ color: markColor(session.peerColor) ?? "var(--color-text-muted)" }}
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
				<WorkFolder folder={workFolder(session.currentPath, sessionTitle(session, t))} />
			</div>
			<div className="mt-2.5 flex gap-2">
				<Button
					onClick={() => onResume?.(session)}
					icon={<Play className="w-3.5 h-3.5" aria-hidden="true" />}
				>
					{t("session.resume")}
				</Button>
				<Button
					onClick={() => onDelete?.(session)}
					icon={<X className="w-3.5 h-3.5" aria-hidden="true" />}
				>
					{t("common.delete")}
				</Button>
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
	selected = false,
	still = false,
	onePaneAtATime = false,
	onOpenPane,
	onShowMenu,
	onResume,
	onPaneMenu,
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

	const lead = cardLead(session);
	const { panes } = lead;
	const title = sessionTitle(session, t);
	const path = toHomeShortPath(session.currentPath);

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
						if (!consumeLongPress(e)) onOpenPane(session, lead.pane);
					}}
					{...handlers}
					aria-current={selected || undefined}
					style={LONG_PRESS_STYLE}
					className="flex-1 min-w-0 pl-3.5 pr-1 py-3 text-left select-none transition-colors hover:bg-th-surface active:bg-th-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text"
				>
					{open ? (
						<>
							<span className="flex items-start gap-2.5">
								<span className="min-w-0 text-[16px] font-semibold text-th-text [overflow-wrap:anywhere]">
									{title}
								</span>
								<StateLabel
									state={lead.state}
									band={selected}
									still={still}
									className="ml-auto shrink-0 mt-[3px]"
								/>
							</span>
							<span className="mt-0.5 flex items-center gap-x-3 text-[13px] text-th-text-muted">
								<PeerName session={session} />
								<span className="font-mono truncate min-w-0">{path}</span>
							</span>
						</>
					) : (
						<ClosedSummary
							session={session}
							lead={lead}
							title={title}
							folder={workFolder(session.currentPath, title)}
							selected={selected}
							still={still}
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
					<Button onClick={() => onResume?.(session)} className="self-center ml-2">
						{t("session.resume")}
					</Button>
				)}
				<button
					type="button"
					onClick={toggle}
					aria-expanded={open}
					aria-controls={open ? bodyId : undefined}
					aria-label={t(open ? "session.collapse" : "session.expand", { name: title })}
					className="w-[52px] min-h-[44px] shrink-0 flex items-center justify-center text-th-text-muted hover:bg-th-surface transition-colors focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text"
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
						still={still}
						onePaneAtATime={onePaneAtATime}
						onOpen={(pane) => onOpenPane(session, pane)}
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
	lead,
	title,
	folder,
	selected,
	still,
	onePaneAtATime,
}: {
	session: ExtendedSessionResponse;
	lead: ReturnType<typeof cardLead>;
	title: string;
	folder: string;
	selected: boolean;
	still: boolean;
	onePaneAtATime: boolean;
}) {
	const { t, i18n } = useTranslation();
	const { panes, pane, state, statement } = lead;
	const context = nearlyFullContext(panes);
	const counts = paneCounts(panes, pane);
	const remote = !!session.peerId && session.peerId !== LOCAL_PEER_ID;
	const room = onePaneAtATime ? NAMED_PANES.one : NAMED_PANES.many;
	// On a phone the folder takes the width of two names.
	const folderCost = onePaneAtATime && folder ? 2 : 0;
	const { shown, hidden } = namedPanes(
		panes,
		Math.max(
			1,
			room - (context === undefined ? 0 : 1) - (remote ? 1 : 0) - folderCost,
		),
		pane,
	);
	// The reason leads the question, where the width is; the top line keeps it
	// for the title.
	const reasonInText = !!statement && !!state.reason;

	return (
		<>
			<span className="flex items-center gap-2.5">
				<span className="text-[16px] font-semibold text-th-text truncate min-w-0">
					{title}
				</span>
				<StateLabel
					state={state}
					band={selected}
					still={still}
					showReason={!reasonInText}
					className="ml-auto shrink-0"
				/>
			</span>
			{/* The question, when there is one, gets the card's whole width. */}
			{statement && (
				<StatementText
					statement={statement}
					reason={reasonInText ? state.reason : undefined}
					lines={state.group === "needsYou" ? 2 : 1}
				/>
			)}
			{/* One lamp speaks for the card; every pane is counted here. */}
			<StateCounts counts={counts} className="mt-1 text-[13px] text-th-text-muted" />
			<span className="mt-1 flex items-center gap-x-3 text-[13px] text-th-text-muted">
				<PeerName session={session} />
				<span className="flex min-w-0 items-center gap-x-3">
					{shown.map((p) => (
						// The pane the card speaks for is the last whose name is cut.
						<span key={p.blockId} className={`truncate ${p === pane ? "shrink" : "shrink-[8]"}`}>
							{paneName(p, t)}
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
					<span className="shrink-0 whitespace-nowrap">
						{formatRelativeTime(statement.at, t, i18n.language)}
					</span>
				)}
				<WorkFolder folder={folder} className="ml-auto" />
			</span>
		</>
	);
}

function PaneList({
	session,
	panes,
	still,
	onePaneAtATime,
	onOpen,
	onMenu,
}: {
	session: ExtendedSessionResponse;
	panes: BlockInfo[];
	still: boolean;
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
					still={still}
					onOpen={onOpen}
					onMenu={onMenu}
				/>
			))}
		</div>
	));
}
