/** biome-ignore-all lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: legacy click-on-div UI; keyboard navigation provided via main shortcuts */
import type { TFunction } from "i18next";
import { ChevronRight, ExternalLink, X } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { type ExtendedSessionResponse, type IndicatorState, isAgentProvider, type BlockInfo, type SessionMetrics, type WindowInfo } from "../../../../shared/types";
import { openClaudeAppSession } from "../../utils/claude-app";
import { formatModelName, formatRelativeTime } from "../../utils/format";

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

const AGENT_NAME_COLORS: Record<string, string> = {
	red: "text-red-300 light:text-red-700",
	orange: "text-orange-300 light:text-orange-700",
	amber: "text-amber-300 light:text-amber-700",
	green: "text-green-300 light:text-green-700",
	teal: "text-teal-300 light:text-teal-700",
	blue: "text-blue-300 light:text-blue-700",
	cyan: "text-cyan-300 light:text-cyan-700",
	indigo: "text-indigo-300 light:text-indigo-700",
	purple: "text-purple-300 light:text-purple-700",
	pink: "text-pink-300 light:text-pink-700",
};

/**
 * Long-press (600ms) handlers shared by the tab / pane rows, which open the
 * row's menu; a right click does the same on a desktop. The timer lives in a
 * ref because the session list re-renders on every 5s server push: a render
 * mid-press would hand the DOM fresh handlers whose local timer is null, so the
 * pending menu would never be cancelled on release.
 */
function useRowLongPress(onLongPress: (() => void) | undefined) {
	const timerRef = useRef<number | null>(null);
	const firedRef = useRef(false);

	const cancel = () => {
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	};

	return {
		/** True when the press already fired as a long press — the click is a no-op. */
		consumeLongPress: () => {
			if (!firedRef.current) return false;
			firedRef.current = false;
			return true;
		},
		handlers: {
			onTouchStart: () => {
				firedRef.current = false;
				if (!onLongPress) return;
				timerRef.current = window.setTimeout(() => {
					timerRef.current = null;
					firedRef.current = true;
					onLongPress();
				}, 600);
			},
			onTouchEnd: cancel,
			onTouchMove: cancel,
			onContextMenu: (e: React.MouseEvent) => {
				e.preventDefault();
				// A touch long press fires contextmenu too; the timer owns that one.
				if (timerRef.current || firedRef.current) return;
				onLongPress?.();
			},
		},
	};
}

/**
 * A name the user typed outranks one we derived: `herdr pane rename` is them
 * saying what the pane is for, where `claude` only says what is running.
 */
function paneDisplayName(pane: BlockInfo): string {
	return (
		pane.label ||
		pane.agentName ||
		pane.program ||
		pane.currentCommand ||
		"shell"
	);
}

function paneNameColorClass(pane: BlockInfo): string {
	if (pane.agentColor && AGENT_NAME_COLORS[pane.agentColor]) {
		return AGENT_NAME_COLORS[pane.agentColor];
	}
	const isAgentPane =
		isAgentProvider(pane.currentCommand ?? "") || !!pane.agentName;
	return isAgentPane ? "text-green-300 light:text-green-700" : "text-th-text-soft";
}

function paneDotClass(state: IndicatorState | undefined): string {
	return state === "processing"
		? "bg-blue-400"
		: state === "waiting_input"
			? "bg-yellow-400 animate-pulse"
			: "bg-th-text-faint";
}

/**
 * herdr labels a tab with its number until it is renamed. "Tab 3" reads better
 * than a bare "3", but a renamed tab ("Recipes") wants no prefix.
 */
function tabDisplayLabel(label: string, t: TFunction): string {
	return /^\d+$/.test(label) ? `${t("session.tab")} ${label}` : label;
}

/**
 * The pane a collapsed card speaks for. Priority is what the user would have to
 * act on: a pane waiting on them, then one still working, then whichever spoke
 * most recently.
 */
export function pickLeadPane(blocks: BlockInfo[]): BlockInfo | undefined {
	const rank = (p: BlockInfo) =>
		p.indicatorState === "waiting_input"
			? 0
			: p.indicatorState === "processing"
				? 1
				: 2;
	const spokeAt = (p: BlockInfo) => (p.recapAt ? Date.parse(p.recapAt) : 0);
	// sort() is stable, so panes that tie on every key keep herdr's order.
	return [...blocks].sort(
		(a, b) =>
			rank(a) - rank(b) ||
			spokeAt(b) - spokeAt(a) ||
			Number(b.isActive) - Number(a.isActive),
	)[0];
}

/**
 * Context-window gauge. The card header, the pane rows and the collapsed
 * summary all draw the same one — the color thresholds are what make it
 * readable at a glance, so they live in a single place.
 */
export function ContextMeter({ metrics }: { metrics: SessionMetrics }) {
	if (typeof metrics.contextPercent !== "number") return null;
	const percent = metrics.contextPercent;
	return (
		<div
			className="inline-flex items-center gap-1.5"
			title={`${formatTokenCount(metrics.contextTokens ?? 0)} / ${formatTokenCount(metrics.contextMaxTokens ?? 0)}`}
		>
			<span className="text-th-text-faint">ctx</span>
			<div className="w-14 h-1 bg-th-tint/10 rounded-full overflow-hidden">
				<div
					className={`h-full transition-all ${
						percent >= 80
							? "bg-red-500"
							: percent >= 60
								? "bg-amber-500"
								: "bg-emerald-500"
					}`}
					style={{ width: `${Math.max(2, percent)}%` }}
				/>
			</div>
			<span className="font-mono tabular-nums">{percent.toFixed(1)}%</span>
		</div>
	);
}

export function MemoryLabel({ bytes }: { bytes?: number }) {
	if (typeof bytes !== "number" || bytes <= 0) return null;
	return (
		<span className="font-mono tabular-nums" title={`${bytes} bytes`}>
			<span className="text-th-text-faint">mem</span> {formatBytes(bytes)}
		</span>
	);
}

/**
 * What a multi-pane / multi-tab workspace says while collapsed.
 *
 * Model, ctx and recap live on the pane rows because one card-level number
 * cannot say which pane it describes — but that left the busiest workspaces as
 * the least informative rows in the list: a title, a "3 panes" badge, nothing
 * else. So the pane that most wants attention speaks for the card, and the
 * others shrink to a chip carrying only their state and context use.
 */
export function CollapsedWorkspaceSummary({
	lead,
	blocks,
	windows,
}: {
	lead: BlockInfo;
	blocks: BlockInfo[];
	windows?: WindowInfo[];
}) {
	const { t, i18n } = useTranslation();
	const rest = blocks.filter((p) => p.blockId !== lead.blockId);
	const leadTab =
		windows && windows.length > 1
			? windows.find((tab) => tab.id === lead.windowId)
			: undefined;

	return (
		<div className="mt-1.5">
			<div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px] text-th-text-muted">
				<span className="inline-flex items-center gap-1.5 min-w-0">
					<span
						className={`w-1.5 h-1.5 rounded-full shrink-0 ${paneDotClass(lead.indicatorState)}`}
					/>
					<span
						className={`text-[12px] font-medium truncate ${paneNameColorClass(lead)}`}
					>
						{paneDisplayName(lead)}
					</span>
				</span>
				{leadTab && (
					<span className="text-th-text-faint shrink-0">
						{tabDisplayLabel(leadTab.label, t)}
					</span>
				)}
				{lead.metrics?.model && (
					<span title={lead.metrics.model}>
						{formatModelName(lead.metrics.model)}
					</span>
				)}
				{lead.metrics && <ContextMeter metrics={lead.metrics} />}
				<MemoryLabel bytes={lead.metrics?.memoryRssBytes} />
			</div>
			{lead.recap && (
				<p className="mt-1 text-[12px] text-amber-200 light:text-amber-800 leading-relaxed line-clamp-2">
					{lead.recap}
					{lead.recapAt && (
						<span className="ml-2 text-[10px] text-th-text-muted">
							{formatRelativeTime(lead.recapAt, t, i18n.language)}
						</span>
					)}
				</p>
			)}
			{rest.length > 0 && (
				<div className="mt-1 flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px]">
					{rest.map((pane) => (
						<span
							key={pane.blockId}
							className="inline-flex items-center gap-1.5 min-w-0"
						>
							<span
								className={`w-1.5 h-1.5 rounded-full shrink-0 ${paneDotClass(pane.indicatorState)}`}
							/>
							<span className="truncate max-w-[9rem] text-th-text-secondary">
								{paneDisplayName(pane)}
							</span>
							{typeof pane.metrics?.contextPercent === "number" && (
								<span className="font-mono tabular-nums text-th-text-faint shrink-0">
									{pane.metrics.contextPercent.toFixed(1)}%
								</span>
							)}
						</span>
					))}
				</div>
			)}
		</div>
	);
}

/** One pane of a tab: status dot, agent name, then its metrics and recap. */
export function PaneRow({
	session,
	pane,
	onSelect,
	onSelectPane,
	onPaneMenu,
	activateTab,
}: {
	session: ExtendedSessionResponse;
	pane: BlockInfo;
	onSelect: (session: ExtendedSessionResponse) => void;
	onSelectPane?: (session: ExtendedSessionResponse, blockId: string) => void;
	/** Long press: the pane's menu (its herdr id, close). */
	onPaneMenu?: (session: ExtendedSessionResponse, pane: BlockInfo, name: string) => void;
	/**
	 * Set only when this pane sits in a tab the workspace is not rendering.
	 * Awaited before opening the pane so the terminal is already on the right
	 * tab by the time it subscribes.
	 */
	activateTab?: () => void | Promise<void>;
}) {
	const { t, i18n } = useTranslation();
	const displayName = paneDisplayName(pane);
	const nameColor = paneNameColorClass(pane);
	const paneIndicator = pane.indicatorState;
	const dotClass = paneDotClass(paneIndicator);

	const { consumeLongPress, handlers } = useRowLongPress(
		onPaneMenu ? () => onPaneMenu(session, pane, displayName) : undefined,
	);

	return (
		<div>
			<button
				type="button"
				onClick={async () => {
					if (consumeLongPress()) return;
					// A pane in another tab is only readable from here; the terminal
					// shows one tab at a time. Switch before opening it, or the tap
					// lands on some other tab's pane.
					if (activateTab) await activateTab();
					if (onSelectPane) {
						onSelectPane(session, pane.blockId);
					} else {
						onSelect(session);
					}
				}}
				{...handlers}
				className="w-full min-h-11 flex items-center gap-2 px-3 py-1.5 rounded-md text-left transition-colors hover:bg-th-tint/[0.04]"
			>
				<span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
				<span className={`text-[13px] font-medium truncate ${nameColor}`}>
					{displayName}
				</span>
				{!pane.agentName && <span className="flex-1" />}
				{paneIndicator === "processing" && (
					<span className="text-[10px] text-blue-400 light:text-blue-700 bg-blue-500/15 px-1.5 py-0.5 rounded-full shrink-0">
						{t("session.processing")}
					</span>
				)}
				{pane.isActive && (
					<span className="text-[10px] text-cyan-400 light:text-cyan-700 bg-cyan-500/15 px-1.5 py-0.5 rounded-full shrink-0">
						{t("session.paneFocused")}
					</span>
				)}
				<ChevronRight className="w-3.5 h-3.5 text-th-text-muted shrink-0" />
			</button>
			{pane.metrics && (
				<div className="ml-6 flex items-center gap-3 flex-wrap text-[11px] text-th-text-muted">
					{pane.metrics.model && (
						<span className="text-th-text-muted" title={pane.metrics.model}>
							{formatModelName(pane.metrics.model)}
						</span>
					)}
					<ContextMeter metrics={pane.metrics} />
					<MemoryLabel bytes={pane.metrics.memoryRssBytes} />
				</div>
			)}
			{pane.recap && (
				<p className="ml-6 mt-0.5 mb-1 text-[12px] text-th-text-secondary leading-relaxed line-clamp-2">
					{pane.recap}
					{pane.recapAt && (
						<span className="ml-2 text-[10px] text-th-text-faint">
							{formatRelativeTime(pane.recapAt, t, i18n.language)}
						</span>
					)}
				</p>
			)}
			{pane.bridgeSessionId && (
				<button
					type="button"
					onClick={() => {
						const bridgeId = pane.bridgeSessionId;
						if (!bridgeId) return;
						openClaudeAppSession(bridgeId);
					}}
					className="ml-6 mt-1 mb-1 inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-[12px] text-violet-200 light:text-violet-800 bg-violet-500/15 hover:bg-violet-500/25 transition-colors"
				>
					<ExternalLink className="w-3.5 h-3.5" />
					{t("session.openInClaudeApp")}
				</button>
			)}
		</div>
	);
}

/**
 * The heading a tab's panes sit under. Every tab lists its panes, so there is
 * nothing here to open or expand — tapping a pane is what switches the
 * workspace to the tab that owns it. The highlight marks the tab the terminal
 * is currently rendering; the row itself only opens its menu (long press or
 * right click, or the ✕ on hover for desktop).
 */
export function TabRow({
	session,
	tab,
	isActive,
	canClose,
	onTabMenu,
}: {
	session: ExtendedSessionResponse;
	tab: WindowInfo;
	isActive: boolean;
	canClose: boolean;
	/** The tab's menu: its herdr id, and close when `canClose`. */
	onTabMenu?: (
		session: ExtendedSessionResponse,
		tab: WindowInfo,
		canClose: boolean,
	) => void;
}) {
	const { t } = useTranslation();
	const label = tabDisplayLabel(tab.label, t);

	const openMenu = onTabMenu
		? () => onTabMenu(session, tab, canClose)
		: undefined;
	const closeTab = canClose ? openMenu : undefined;
	const { handlers } = useRowLongPress(openMenu);

	return (
		<div className="group/tab flex items-center gap-1">
			<div
				{...handlers}
				className={`flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 rounded-md ${
					isActive ? "bg-cyan-500/10" : ""
				}`}
			>
				<span
					className={`text-[13px] font-medium truncate ${
						isActive ? "text-cyan-200 light:text-cyan-800" : "text-th-text-secondary"
					}`}
				>
					{label}
				</span>
				<span className="flex-1" />
				<span className="text-[11px] text-th-text-faint shrink-0">
					{t("session.blocks", { count: tab.blockCount })}
				</span>
			</div>
			{/* Desktop only. opacity-0 still takes hit tests, so on a phone — where
			    the hover that reveals it never happens — this left an invisible
			    26px "close tab" target at the row's edge. Touch closes by long
			    press instead. */}
			{closeTab && (
				<button
					type="button"
					onClick={closeTab}
					title={t("session.closeTabTitle")}
					aria-label={t("session.closeTabTitle")}
					className="hidden [@media(hover:hover)]:flex shrink-0 min-h-11 px-2.5 items-center justify-center rounded-md text-th-text-faint opacity-0 transition-opacity hover:text-red-400 light:hover:text-red-700 hover:bg-red-500/10 group-hover/tab:opacity-100 focus-visible:opacity-100"
				>
					<X className="w-3.5 h-3.5" />
				</button>
			)}
		</div>
	);
}
