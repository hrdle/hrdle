import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { BoardGroup } from "../../../../shared/board-groups";
import {
	AGENT_PROVIDERS,
	type BlockInfo,
	type ExtendedSessionResponse,
	type SessionMetrics,
} from "../../../../shared/types";
import { LONG_PRESS_STYLE, useLongPress } from "../../hooks/useLongPress";
import { Lamp } from "../Lamp";
import { openClaudeAppSession } from "../../utils/claude-app";
import { formatModelName, formatRelativeTime } from "../../utils/format";
import {
	isNearlyFull,
	type PaneState,
	type PaneStatement,
	paneState,
	paneStatement,
	stateNameKey,
} from "../../utils/session-card";

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
	if (bytes < 1024 * 1024 * 1024)
		return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatTokenCount(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

function agentLabel(pane: BlockInfo, t: TFunction): string | undefined {
	return pane.agent ? t(AGENT_PROVIDERS[pane.agent]?.labelKey ?? pane.agent) : pane.program;
}

/** A name the person typed outranks one we derived. */
export function paneName(pane: BlockInfo, t: TFunction): string {
	return pane.label || agentLabel(pane, t) || t("session.shell");
}

/** What runs in the pane, beside its name: the model, or a shell's command. */
function paneDetail(pane: BlockInfo, name: string, t: TFunction): string[] {
	const agent = agentLabel(pane, t);
	const runs = agent ?? pane.currentCommand;
	return [
		runs !== name ? runs : undefined,
		pane.metrics?.model && formatModelName(pane.metrics.model),
	].filter((part): part is string => !!part);
}

/**
 * Context-window gauge. Neutral until the context is nearly full: colour on a
 * card is kept for what needs a person. `bar` is dropped where there is no
 * width for it.
 */
export function ContextMeter({ metrics, bar = true }: { metrics: SessionMetrics; bar?: boolean }) {
	if (typeof metrics.contextPercent !== "number") return null;
	const percent = metrics.contextPercent;
	const fill = isNearlyFull(percent) ? "bg-danger" : "bg-th-text-muted";
	const title = `${formatTokenCount(metrics.contextTokens ?? 0)} / ${formatTokenCount(metrics.contextMaxTokens ?? 0)}`;
	return (
		<span className="inline-flex items-center gap-2.5 whitespace-nowrap" title={title}>
			{bar && (
				// In a row, the link beside the figures needs the width first.
				<span className="hidden @min-[20rem]:block w-14 h-1 bg-th-tint/10 rounded-full overflow-hidden">
					<span
						className={`block h-full transition-all ${fill}`}
						style={{ width: `${Math.min(100, Math.max(2, percent))}%` }}
					/>
				</span>
			)}
			<ContextPercent percent={percent} />
		</span>
	);
}

/** Rounded down, so a number is not shown at 80 before it is drawn as full. */
export function ContextPercent({ percent }: { percent: number }) {
	return (
		<span
			className={`whitespace-nowrap tabular-nums ${
				isNearlyFull(percent) ? "font-semibold text-danger" : ""
			}`}
		>
			ctx {Math.floor(percent)}%
		</span>
	);
}

export function MemoryLabel({ bytes }: { bytes?: number }) {
	if (typeof bytes !== "number" || bytes <= 0) return null;
	return <span className="whitespace-nowrap tabular-nums">{formatBytes(bytes)}</span>;
}

/** The words of a card or a row; the person's own prompt is told by its tone. */
export function StatementText({
	statement,
	lines,
	reason,
	showTime = false,
}: {
	statement: PaneStatement;
	lines: 1 | 2;
	/** What the pane waits for, leading the question it asks. */
	reason?: PaneState["reason"];
	showTime?: boolean;
}) {
	const { t, i18n } = useTranslation();
	return (
		<span className="mt-0.5 flex items-end gap-2 leading-[22.5px]">
			<span
				className={`min-w-0 text-[14.5px] [overflow-wrap:anywhere] ${lines === 2 ? "line-clamp-2" : "line-clamp-1"} ${
					statement.fromPrompt ? "text-th-text-muted" : "text-th-text-soft"
				}`}
			>
				{reason && <ReasonChip reason={reason} className="mr-1.5 align-[1px]" />}
				{statement.text}
			</span>
			{/* Beside the clamped words, not among them: a long statement would cut
			    it off with its own end. */}
			{showTime && statement.at && (
				<span className="shrink-0 text-[13px] text-th-text-muted whitespace-nowrap">
					{formatRelativeTime(statement.at, t, i18n.language)}
				</span>
			)}
		</span>
	);
}

/**
 * A state as a lamp with its name beside it, and what it waits for. The name is
 * never left out: in Mono every lamp is one white, and a lone lamp has no
 * position to light, so the words are what tell Needs you from Working.
 */
export function StateLabel({
	state,
	band = false,
	still = false,
	showReason = true,
	className = "",
}: {
	state: PaneState;
	/** Off where the reason leads the question instead, which has the width. */
	showReason?: boolean;
	/** The icon's eleven segments, for the one row that is selected. */
	band?: boolean;
	still?: boolean;
	className?: string;
}) {
	const { t } = useTranslation();
	return (
		<span className={`flex items-center gap-1.5 whitespace-nowrap text-[13px] ${className}`}>
			<Lamp variant={band ? "band" : "single"} size="sm" state={state.group} still={still} />
			<span className={stateTextClass(state.group)}>{t(stateNameKey(state.group))}</span>
			{showReason && state.reason && <ReasonChip reason={state.reason} />}
		</span>
	);
}

/** What a waiting pane waits for, kept under the one name all of them share. */
export function ReasonChip({
	reason,
	className = "",
}: {
	reason: NonNullable<PaneState["reason"]>;
	className?: string;
}) {
	const { t } = useTranslation();
	return (
		<span
			className={`inline-block shrink-0 whitespace-nowrap rounded-chip border border-th-border px-1.5 text-caption font-semibold leading-[17px] text-th-text ${className}`}
		>
			{t(`board.reason.${reason}`)}
		</span>
	);
}

/**
 * States by count, as words: the panes a single lamp does not show. Wraps
 * rather than overflows, since no count may be cut.
 */
export function StateCounts({
	counts,
	className = "",
}: {
	counts: { group: BoardGroup; count: number }[];
	className?: string;
}) {
	const { t } = useTranslation();
	if (counts.length === 0) return null;
	return (
		<span className={`flex flex-wrap items-center gap-x-2.5 ${className}`}>
			{counts.map(({ group, count }) => (
				<span
					key={group}
					className={`whitespace-nowrap ${group === "needsYou" ? "font-semibold text-th-text" : ""}`}
				>
					{t(stateNameKey(group))} <span className="tabular-nums">{count}</span>
				</span>
			))}
		</span>
	);
}

/**
 * The folder a row's session works in. Short of room, the parent is cut before
 * the folder's own name, which is the part that tells rows apart.
 */
export function WorkFolder({ folder, className = "" }: { folder: string; className?: string }) {
	if (!folder) return null;
	const at = folder.lastIndexOf("/") + 1;
	// What else is on the line gives way next, up to a folder too long to keep.
	const minWidth = `min(60%, ${folder.length - at}ch)`;
	return (
		<span
			data-work-folder
			className={`flex shrink-[999] font-mono text-[12px] ${className}`}
			style={{ minWidth }}
		>
			{at > 0 && <span className="min-w-0 truncate">{folder.slice(0, at)}</span>}
			<span className="max-w-full shrink-0 truncate">{folder.slice(at)}</span>
		</span>
	);
}

const MAP_WIDTH = 34;
const MAP_HEIGHT = 24;
const MAP_GAP = 1.5;
const WHOLE_WINDOW = { x: 0, y: 0, w: 1, h: 1 };

/** Where a pane sits among those on screen with it. */
function SplitMap({ pane, panes }: { pane: BlockInfo; panes: BlockInfo[] }) {
	const alone = panes.length === 1;
	// A floating pane is over the split, not in it; its row keeps the column.
	if (!alone && !pane.area) return <span className="shrink-0 w-[34px]" />;
	const placed = panes.flatMap((p) => {
		const area = p.area ?? (alone ? WHOLE_WINDOW : undefined);
		return area ? [{ id: p.blockId, area }] : [];
	});
	return (
		<svg
			aria-hidden="true"
			width={MAP_WIDTH}
			height={MAP_HEIGHT}
			viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
			className="shrink-0 mt-[3px]"
		>
			{placed.map(({ id, area }) => (
				<rect
					key={id}
					className={id === pane.blockId ? "fill-th-text-secondary" : "fill-th-border"}
					x={area.x * MAP_WIDTH + MAP_GAP / 2}
					y={area.y * MAP_HEIGHT + MAP_GAP / 2}
					width={Math.max(1, area.w * MAP_WIDTH - MAP_GAP)}
					height={Math.max(1, area.h * MAP_HEIGHT - MAP_GAP)}
					rx={2}
				/>
			))}
		</svg>
	);
}

/** One pane of an open card. The whole row opens it; its link does not. */
export function PaneRow({
	session,
	pane,
	panes,
	primary,
	windowName,
	mapOf,
	onePaneAtATime,
	divided,
	still = false,
	onOpen,
	onMenu,
}: {
	session: ExtendedSessionResponse;
	pane: BlockInfo;
	/** Every pane of the session. */
	panes: BlockInfo[];
	primary: boolean;
	windowName?: string;
	/** The panes of the row's window, when the card draws where each one sits. */
	mapOf?: BlockInfo[];
	onePaneAtATime: boolean;
	/** Whether a line separates this row from what is above it. */
	divided: boolean;
	/** The server stopped answering: the state is as last reported. */
	still?: boolean;
	onOpen: (pane: BlockInfo) => void;
	onMenu?: (pane: BlockInfo, name: string) => void;
}) {
	const { t } = useTranslation();
	const name = paneName(pane, t);
	const detail = [...paneDetail(pane, name, t), windowName].filter(Boolean).join(" · ");
	const reports = !!(pane.agent || pane.program);
	const statement = reports ? paneStatement(session, pane, panes) : undefined;
	const { consumeLongPress, handlers } = useLongPress(
		onMenu && pane.blockId ? () => onMenu(pane, name) : undefined,
	);
	const { bridgeSessionId, metrics } = pane;
	const hasUsage =
		typeof metrics?.contextPercent === "number" || (metrics?.memoryRssBytes ?? 0) > 0;

	return (
		<div
			className={`relative flex gap-3 px-3 py-[11px] border-l-[3px] transition-colors hover:bg-th-surface ${
				pane.isActive ? "border-l-key" : "border-l-transparent"
			} ${divided ? "border-t border-t-th-border" : ""}`}
		>
			{mapOf && <SplitMap pane={pane} panes={mapOf} />}
			<div className="min-w-0 flex-1">
				{/* Stretched over the row, so the link below stays a button of its own
				    rather than one nested in this. */}
				<button
					type="button"
					aria-current={pane.isActive || undefined}
					onClick={(e) => {
						if (!consumeLongPress(e)) onOpen(pane);
					}}
					{...handlers}
					style={LONG_PRESS_STYLE}
					className="block w-full text-left select-none after:absolute after:inset-0 focus:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-th-text"
				>
					<span className="flex items-baseline gap-2.5 min-w-0">
						<span className="text-[15px] font-semibold text-th-text truncate max-w-[60%] shrink-0">
							{name}
						</span>
						<span className="text-[13px] text-th-text-muted truncate min-w-0">{detail}</span>
						{reports && (
							<StateLabel
								state={paneState(session, pane, primary)}
								still={still}
								className="ml-auto shrink-0 self-center"
							/>
						)}
					</span>
					{statement && <StatementText statement={statement} lines={2} showTime />}
				</button>
				{(hasUsage || bridgeSessionId) && (
					<div
						className={`@container flex flex-wrap items-center gap-x-2.5 text-[13px] text-th-text-muted ${
							bridgeSessionId ? "min-h-[44px] -mb-[11px]" : "mt-1"
						}`}
					>
						{metrics && <ContextMeter metrics={metrics} bar={!onePaneAtATime} />}
						<MemoryLabel bytes={metrics?.memoryRssBytes} />
						{bridgeSessionId && (
							<button
								type="button"
								onClick={() => openClaudeAppSession(bridgeSessionId)}
								className="relative z-10 ml-auto -mr-3 min-h-[44px] px-3 rounded-md whitespace-nowrap hover:text-th-text focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text"
							>
								{t("session.openInClaudeApp")} <span aria-hidden="true">↗</span>
							</button>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/**
 * The words stay in the text's colour; the colour of a state is the lamp's.
 * Needs you is the heaviest, so it leads without having to move.
 */
export function stateTextClass(group: BoardGroup): string {
	switch (group) {
		case "needsYou":
			return "font-semibold text-th-text";
		case "idle":
			return "text-th-text-muted";
		default:
			return "text-th-text-soft";
	}
}
