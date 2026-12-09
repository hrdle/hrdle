import { AlertTriangle, Check, Copy } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
	AgentIntegrationIssue,
	HrdleUpdateStatus,
	RexVersionStatus,
	SystemMetrics,
	SystemMetricsSnapshot,
} from "../../../../shared/types";
import { IDENTITY } from "../../../../shared/identity";
import { useIsLightMode } from "../../hooks/useIsLightMode";
import { authFetch } from "../../services/api";
import { storageKey } from "../../utils/app-storage";
import { copyText } from "../../utils/clipboard";

const API_BASE = import.meta.env.VITE_API_URL || "";
/** Shared by every server card: the choice is about the reading, not the host. */
const CHART_PREF_KEY = storageKey("server-charts-expanded");

// ─── Mini SVG chart ───
const CHART_WIDTH = 300;
const CHART_HEIGHT = 50;
const PADDING = { top: 4, right: 8, bottom: 12, left: 28 };
const INNER_W = CHART_WIDTH - PADDING.left - PADDING.right;
const INNER_H = CHART_HEIGHT - PADDING.top - PADDING.bottom;

function valueToY(value: number): number {
	return PADDING.top + INNER_H - (Math.min(value, 100) / 100) * INNER_H;
}

function buildPath(
	snapshots: SystemMetricsSnapshot[],
	getValue: (s: SystemMetricsSnapshot) => number,
) {
	if (snapshots.length === 0) return { linePath: "", areaPath: "" };
	const minTs = snapshots[0].timestamp;
	const maxTs = snapshots[snapshots.length - 1].timestamp;
	const range = maxTs - minTs || 1;
	const points = snapshots.map((s) => ({
		x: PADDING.left + ((s.timestamp - minTs) / range) * INNER_W,
		y: valueToY(getValue(s)),
	}));
	const linePath = points
		.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
		.join(" ");
	const baseline = valueToY(0);
	const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)},${baseline.toFixed(1)} L${points[0].x.toFixed(1)},${baseline.toFixed(1)} Z`;
	return { linePath, areaPath };
}

// ─── Inline sparkline ───
//
// The same series as MiniChart with everything explanatory removed: no axis,
// no gridlines, no fill. It sits on the metric's own row beside the number,
// where its job is the shape of the last few minutes and the number carries
// the value. Three of those rows replace three 50px charts that were mostly
// axis - and on a panel this narrow the axis was the part that did not fit.
const SPARK_W = 72;
const SPARK_H = 16;

function Sparkline({
	snapshots,
	getValue,
	lineColor,
}: {
	snapshots: SystemMetricsSnapshot[];
	getValue: (s: SystemMetricsSnapshot) => number;
	lineColor: string;
}) {
	const path = useMemo(() => {
		if (snapshots.length < 2) return "";
		const minTs = snapshots[0].timestamp;
		const range = snapshots[snapshots.length - 1].timestamp - minTs || 1;
		return snapshots
			.map((s, i) => {
				const x = ((s.timestamp - minTs) / range) * SPARK_W;
				const y = SPARK_H - (Math.min(getValue(s), 100) / 100) * (SPARK_H - 2) - 1;
				return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
			})
			.join(" ");
	}, [snapshots, getValue]);

	if (!path) return <div style={{ width: SPARK_W, height: SPARK_H }} />;
	return (
		<svg
			aria-hidden="true"
			viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
			width={SPARK_W}
			height={SPARK_H}
			className="shrink-0 overflow-visible"
			preserveAspectRatio="none"
		>
			<path
				d={path}
				fill="none"
				stroke={lineColor}
				strokeWidth="1.25"
				strokeLinejoin="round"
				vectorEffect="non-scaling-stroke"
			/>
		</svg>
	);
}

/** One compact metric line: name, value, and the shape of its recent history. */
function MetricRow({
	label,
	value,
	valueClass,
	children,
}: {
	label: string;
	value: string;
	valueClass: string;
	children?: React.ReactNode;
}) {
	return (
		<div className="flex items-center gap-2">
			<span className="text-[11px] text-th-text-muted w-[4.5rem] shrink-0">
				{label}
			</span>
			<span className={`text-[11px] tabular-nums shrink-0 ${valueClass}`}>
				{value}
			</span>
			<div className="flex-1 min-w-0 flex justify-end">{children}</div>
		</div>
	);
}

function MiniChart({
	snapshots,
	getValue,
	lineColor,
	gradientId,
	isLight,
}: {
	snapshots: SystemMetricsSnapshot[];
	getValue: (s: SystemMetricsSnapshot) => number;
	lineColor: string;
	gradientId: string;
	isLight: boolean;
}) {
	const { linePath, areaPath } = useMemo(
		() => buildPath(snapshots, getValue),
		[snapshots, getValue],
	);
	return (
		<svg
			aria-hidden="true"
			viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
			className="w-full"
			preserveAspectRatio="xMidYMid meet"
		>
			<defs>
				<linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor={lineColor} stopOpacity="0.25" />
					<stop offset="100%" stopColor={lineColor} stopOpacity="0.02" />
				</linearGradient>
			</defs>
			<rect
				x={PADDING.left}
				y={PADDING.top}
				width={INNER_W}
				height={INNER_H}
				fill={isLight ? "#ffffff" : "#1f2937"}
				rx="2"
			/>
			{[0, 50, 100].map((val) => (
				<g key={val}>
					<line
						x1={PADDING.left}
						y1={valueToY(val)}
						x2={PADDING.left + INNER_W}
						y2={valueToY(val)}
						stroke={isLight ? "#d1d5db" : "#374151"}
						strokeWidth="0.5"
					/>
					<text
						x={PADDING.left - 3}
						y={valueToY(val) + 3}
						textAnchor="end"
						fill="#6b7280"
						fontSize="7"
					>
						{val}%
					</text>
				</g>
			))}
			{areaPath && <path d={areaPath} fill={`url(#${gradientId})`} />}
			{linePath && (
				<path
					d={linePath}
					fill="none"
					stroke={lineColor}
					strokeWidth="1.5"
					strokeLinejoin="round"
				/>
			)}
			{snapshots.length > 0 &&
				(() => {
					const last = snapshots[snapshots.length - 1];
					const minTs = snapshots[0].timestamp;
					const range = last.timestamp - minTs || 1;
					const cx =
						PADDING.left + ((last.timestamp - minTs) / range) * INNER_W;
					return (
						<circle
							cx={cx}
							cy={valueToY(getValue(last))}
							r="2.5"
							fill={lineColor}
							stroke={isLight ? "#fff" : "#111827"}
							strokeWidth="1"
						/>
					);
				})()}
			{snapshots.length >= 2 &&
				(() => {
					const fmt = (d: Date) =>
						`${d.getHours()}:${d.getMinutes().toString().padStart(2, "0")}`;
					return (
						<>
							<text
								x={PADDING.left}
								y={CHART_HEIGHT - 1}
								textAnchor="start"
								fill="#6b7280"
								fontSize="6"
							>
								{fmt(new Date(snapshots[0].timestamp))}
							</text>
							<text
								x={PADDING.left + INNER_W}
								y={CHART_HEIGHT - 1}
								textAnchor="end"
								fill="#6b7280"
								fontSize="6"
							>
								{fmt(new Date(snapshots[snapshots.length - 1].timestamp))}
							</text>
						</>
					);
				})()}
		</svg>
	);
}

// ─── Progress bar ───
function ProgressBar({ percent, color }: { percent: number; color: string }) {
	return (
		<div className="h-1.5 bg-th-tint/[0.06] rounded-full overflow-hidden">
			<div
				className={`h-full rounded-full ${color}`}
				style={{ width: `${Math.min(percent, 100)}%` }}
			/>
		</div>
	);
}

// ─── Helpers ───
function formatBytes(bytes: number): string {
	if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(1)} TB`;
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
	if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
	return `${(bytes / 1e3).toFixed(0)} KB`;
}

function formatSpeed(bps: number): string {
	if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} MB/s`;
	if (bps >= 1e3) return `${(bps / 1e3).toFixed(1)} KB/s`;
	return `${bps.toFixed(0)} B/s`;
}

/**
 * herdr's agent integrations that are behind or missing. Each one is what
 * tells herdr an agent's session id, so this is the warning that comes before
 * a chat or a resume that cannot find its conversation.
 */
function IntegrationNotice({
	issues,
	allowApply,
	onApplied,
}: {
	issues: AgentIntegrationIssue[];
	allowApply: boolean;
	onApplied?: () => void;
}) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	const [applying, setApplying] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const apply = useCallback(async () => {
		setApplying(true);
		setError(null);
		try {
			const res = await authFetch(`${API_BASE}/api/integrations/install`, {
				method: "POST",
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const body = (await res.json()) as {
				failed: { target: string; error: string }[];
			};
			if (body.failed.length > 0) {
				throw new Error(
					body.failed.map((f) => `${f.target}: ${f.error}`).join(" / "),
				);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setApplying(false);
			onApplied?.();
		}
	}, [onApplied]);
	const command = [
		...new Set(issues.map((issue) => issue.command).filter(Boolean)),
	].join(" && ");
	return (
		<div
			className="rounded-md border border-amber-500/30 bg-amber-500/[0.08] p-2 space-y-1.5"
			data-testid="integration-notice"
		>
			<div className="flex items-start gap-1.5">
				<AlertTriangle className="w-3 h-3 text-amber-400 light:text-amber-700 mt-0.5 shrink-0" />
				<div className="min-w-0 space-y-0.5">
					<p className="text-[11px] font-medium text-amber-300 light:text-amber-700">
						{t("dashboard.integrationTitle")}
					</p>
					<ul className="text-[10px] text-amber-200/70 light:text-amber-800 font-mono tabular-nums">
						{issues.map((issue) => (
							<li key={issue.target}>
								{t("dashboard.integrationMissing", { agent: issue.target })}
							</li>
						))}
					</ul>
					<p className="text-[10px] text-amber-200/70 light:text-amber-800 leading-snug">
						{t(
							allowApply
								? "dashboard.integrationWhyApply"
								: "dashboard.integrationWhy",
						)}
					</p>
				</div>
			</div>
			{allowApply ? (
				<button
					type="button"
					onClick={apply}
					disabled={applying}
					className="w-full text-[11px] font-medium px-2 py-1 rounded bg-amber-500/20 text-amber-200 light:text-amber-800 border border-amber-500/30 hover:bg-amber-500/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
				>
					{applying
						? t("dashboard.integrationApplying")
						: t("dashboard.integrationApply")}
				</button>
			) : (
			<div className="flex items-center gap-1">
				<code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-th-bg/20 px-1.5 py-1 font-mono text-[10px] text-amber-100/80 light:text-amber-800">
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
					className="shrink-0 rounded p-1 text-amber-200 light:text-amber-800 hover:bg-amber-500/20"
					aria-label={t("dashboard.integrationCopy")}
					title={t("dashboard.integrationCopy")}
				>
					{copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
				</button>
			</div>
			)}
			{error && (
				<p className="text-[10px] text-red-400 light:text-red-700 leading-snug break-words">
					{t("dashboard.integrationFailed", { error })}
				</p>
			)}
		</div>
	);
}

/**
 * Moving this machine off herdr: first its workspaces onto Rex, then what the
 * herdr setup left behind. Both stop or start servers, so each is offered as a
 * command to run on the machine rather than a button pressed from a phone.
 */
function HerdrNotice({
	testId,
	title,
	items,
	why,
	command,
}: { testId: string; title: string; items: string[]; why: string; command: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	return (
		<div
			className="rounded-md border border-th-border bg-th-bg/40 p-2 space-y-1.5"
			data-testid={testId}
		>
			<p className="text-[11px] font-medium text-th-text">{title}</p>
			<ul className="text-[10px] text-th-text-muted font-mono">
				{items.map((item) => (
					<li key={item}>{item}</li>
				))}
			</ul>
			<p className="text-[10px] text-th-text-muted leading-snug">{why}</p>
			<div className="flex items-center gap-1">
				<code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-th-bg/20 px-1.5 py-1 font-mono text-[10px] text-th-text">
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
					className="shrink-0 rounded p-1 text-th-text-muted hover:bg-th-bg/40"
					aria-label={t("dashboard.integrationCopy")}
					title={t("dashboard.integrationCopy")}
				>
					{copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
				</button>
			</div>
		</div>
	);
}

// ─── Versions ───
/**
 * What this machine is running, and whether it is current — for both halves of
 * the stack. Shown always, not only when something is wrong: "am I on the
 * latest?" is a question people ask before anything is wrong, and the warning
 * above only ever appears once the answer is already no.
 */
function VersionRow({
	name,
	installed,
	latest,
	updateAvailable,
	detail,
}: {
	name: string;
	installed?: string;
	latest?: string;
	updateAvailable?: boolean;
	/** Extra qualifier shown after the version, e.g. a stale server behind a newer binary. */
	detail?: string;
}) {
	const { t } = useTranslation();
	if (!installed) return null;
	return (
		<div className="flex items-baseline gap-2 text-[11px]">
			<span className="text-th-text-muted shrink-0">{name}</span>
			<span className="font-mono tabular-nums text-th-text truncate">
				{installed}
				{detail && (
					<span className="text-th-text-muted"> {detail}</span>
				)}
			</span>
			<span className="ml-auto shrink-0 text-[10px]">
				{updateAvailable === true ? (
					<span className="text-amber-400 light:text-amber-700">
						{t("dashboard.versionOutdated", { latest })}
					</span>
				) : updateAvailable === false ? (
					<span className="text-emerald-500/80 light:text-emerald-700">
						{t("dashboard.versionCurrent")}
					</span>
				) : (
					<span className="text-th-text-muted/60">
						{t("dashboard.versionUnknown")}
					</span>
				)}
			</span>
		</div>
	);
}

/**
 * A release the update timer will not install: it starts a new release line,
 * so it is waiting for someone to run the update by hand on that machine.
 */
function ManualUpdateNotice({ latest }: { latest?: string }) {
	const { t } = useTranslation();
	const command = `${IDENTITY.binaryName} update`;
	return (
		<div
			className="rounded-md border border-amber-500/30 bg-amber-500/[0.08] p-2 space-y-1.5"
			data-testid="hrdle-manual-update-notice"
		>
			<div className="flex items-start gap-1.5">
				<AlertTriangle className="w-3 h-3 text-amber-400 light:text-amber-700 mt-0.5 shrink-0" />
				<div className="min-w-0 space-y-0.5">
					<p className="text-[11px] font-medium text-amber-300 light:text-amber-700">
						{t("dashboard.manualUpdateTitle", { latest })}
					</p>
					<p className="text-[10px] text-amber-200/70 light:text-amber-800 leading-snug">
						{t("dashboard.manualUpdateWhy")}
					</p>
				</div>
			</div>
			<CopyCommand command={command} />
		</div>
	);
}

function CopyCommand({ command }: { command: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	return (
		<div className="flex items-center gap-1">
			<code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-th-bg/20 px-1.5 py-1 font-mono text-[10px] text-amber-100/80 light:text-amber-800">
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
				className="shrink-0 rounded p-1 text-amber-200 light:text-amber-800 hover:bg-amber-500/20"
				aria-label={t("dashboard.manualUpdateCopy")}
			>
				{copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
			</button>
		</div>
	);
}

// ─── Main component ───
const REX_APPLY_POLL_MS = 2000;
/** Long enough for the installer on a slow link; short of forever. */
const REX_APPLY_POLL_LIMIT_MS = 15 * 60 * 1000;

/** Asked for rather than pushed, so a reload mid-update can still find out how it went. */
async function waitForRexApply(): Promise<string | null> {
	const deadline = Date.now() + REX_APPLY_POLL_LIMIT_MS;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, REX_APPLY_POLL_MS));
		try {
			const res = await authFetch(`${API_BASE}/api/rex/apply-status`);
			if (!res.ok) continue;
			const body = await res.json();
			if (!body.applying) return (body.error as string | null) ?? null;
		} catch {
			// The restart can drop the connection for a moment; keep asking.
		}
	}
	return null;
}

/**
 * A newer Rex, or one installed but not yet running. Applying restarts the Rex
 * server, which ends every pane's program, so it waits for the button.
 */
function RexUpdateNotice({
	status,
	allowApply,
	onApplied,
}: {
	status: RexVersionStatus;
	allowApply: boolean;
	onApplied?: () => void;
}) {
	const { t } = useTranslation();
	const [applying, setApplying] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const isNewRelease = status.updateAvailable === true;

	const apply = useCallback(async () => {
		setApplying(true);
		setError(null);
		try {
			const res = await authFetch(`${API_BASE}/api/rex/apply-update`, { method: "POST" });
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				throw new Error(body.error || `HTTP ${res.status}`);
			}
			const failure = await waitForRexApply();
			if (failure) throw new Error(failure);
			onApplied?.();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setApplying(false);
		}
	}, [onApplied]);

	const hint =
		status.install === "app"
			? t("dashboard.rexUpdateAppHint")
			: status.install === "package"
				? t("dashboard.rexUpdatePackageHint")
				: t("dashboard.rexUpdateManualHint");

	return (
		<div
			className="rounded-md border border-amber-500/30 bg-amber-500/[0.08] p-2 space-y-1.5"
			data-testid="rex-update-notice"
		>
			<div className="flex items-start gap-1.5">
				<AlertTriangle className="w-3 h-3 text-amber-400 light:text-amber-700 mt-0.5 shrink-0" />
				<div className="min-w-0 space-y-0.5">
					<p className="text-[11px] font-medium text-amber-300 light:text-amber-700">
						{isNewRelease
							? t("dashboard.rexReleaseTitle", { version: status.latestVersion })
							: t("dashboard.rexRestartTitle", { version: status.binaryVersion })}
					</p>
					<p className="text-[10px] text-amber-200/70 light:text-amber-800 leading-snug">
						{t("dashboard.rexUpdateCost")}
					</p>
				</div>
			</div>
			{allowApply && status.canApply ? (
				<button
					type="button"
					onClick={apply}
					disabled={applying}
					className="w-full text-[11px] font-medium px-2 py-1 rounded bg-amber-500/20 text-amber-200 light:text-amber-800 border border-amber-500/30 hover:bg-amber-500/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
				>
					{applying
						? t("dashboard.rexUpdateApplying")
						: isNewRelease
							? t("dashboard.rexUpdateApply")
							: t("dashboard.rexRestartApply")}
				</button>
			) : (
				<p className="text-[10px] text-amber-200/50 light:text-amber-800 leading-snug">{hint}</p>
			)}
			{error && (
				<p className="text-[10px] text-red-400 light:text-red-700 leading-snug break-words">
					{t("dashboard.rexUpdateFailed", { error })}
				</p>
			)}
		</div>
	);
}

interface ServerInfoProps {
	systemMetrics?: SystemMetrics;
	diskUsage?: {
		total: number;
		used: number;
		available: number;
		mountpoint: string;
	};
	/** Hide the throughput chart (it tracks this browser's WS bytes, not the peer's). */
	hideThroughput?: boolean;
	/** This server's own version and whether it is the published one. */
	hrdleUpdate?: HrdleUpdateStatus;
	/** The Rex server under this one, and the newest on its channel. */
	rexVersion?: RexVersionStatus;
	/** Agent integrations missing for an agent this machine can start. */
	integrations?: AgentIntegrationIssue[];
	/** What the herdr setup left behind on this machine. */
	herdrLeftovers?: string[];
	/** herdr's workspaces not yet on Rex, and how to stop herdr here. */
	herdrToMigrate?: { workspaces: string[]; stopCommand: string };
	/** Offer the apply button — local server only; the endpoint restarts this host's herdr. */
	allowIntegrationApply?: boolean;
	/** Re-poll after an apply so the warning clears once the server is current. */
	onIntegrationsApplied?: () => void;
}

// Throughput history (kept in module scope so it persists across re-renders)
const MAX_THROUGHPUT_HISTORY = 60;
const throughputHistory: { timestamp: number; value: number }[] = [];

function buildThroughputPath(
	data: { timestamp: number; value: number }[],
	maxVal: number,
) {
	if (data.length < 2) return { linePath: "", areaPath: "" };
	const minTs = data[0].timestamp;
	const maxTs = data[data.length - 1].timestamp;
	const range = maxTs - minTs || 1;
	const cap = maxVal || 1;
	const points = data.map((d) => ({
		x: PADDING.left + ((d.timestamp - minTs) / range) * INNER_W,
		y: PADDING.top + INNER_H - (Math.min(d.value, cap) / cap) * INNER_H,
	}));
	const linePath = points
		.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
		.join(" ");
	const baseline = PADDING.top + INNER_H;
	const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)},${baseline.toFixed(1)} L${points[0].x.toFixed(1)},${baseline.toFixed(1)} Z`;
	return { linePath, areaPath };
}

export function ServerInfo({
	systemMetrics,
	diskUsage,
	hideThroughput = false,
	hrdleUpdate,
	rexVersion,
	integrations,
	herdrLeftovers,
	herdrToMigrate,
	allowIntegrationApply = false,
	onIntegrationsApplied,
}: ServerInfoProps) {
	const { t } = useTranslation();
	const isLight = useIsLightMode();

	const [throughput, setThroughput] = useState(0);
	const [, forceUpdate] = useState(0);
	useEffect(() => {
		if (hideThroughput) return;
		const interval = setInterval(() => {
			const val = window.__hrdle_ws_bytes_per_sec || 0;
			setThroughput(val);
			throughputHistory.push({ timestamp: Date.now(), value: val });
			if (throughputHistory.length > MAX_THROUGHPUT_HISTORY) {
				throughputHistory.splice(
					0,
					throughputHistory.length - MAX_THROUGHPUT_HISTORY,
				);
			}
			forceUpdate((n) => n + 1);
		}, 1000);
		return () => clearInterval(interval);
	}, [hideThroughput]);

	// Compact by default. The full charts are still a tap away, and the choice
	// outlives the panel - it unmounts when closed, so component state alone
	// would put the charts away again every time it was reopened.
	const [expanded, setExpanded] = useState(
		() => localStorage.getItem(CHART_PREF_KEY) === "true",
	);
	const toggleExpanded = useCallback(() => {
		setExpanded((was) => {
			localStorage.setItem(CHART_PREF_KEY, String(!was));
			return !was;
		});
	}, []);

	const getCpu = useMemo(() => (s: SystemMetricsSnapshot) => s.cpuPercent, []);
	const getMem = useMemo(
		() => (s: SystemMetricsSnapshot) => s.memUsedPercent,
		[],
	);

	const cur = systemMetrics?.current;
	const history = systemMetrics?.history || [];
	const diskPercent = diskUsage
		? Math.round((diskUsage.used / diskUsage.total) * 100)
		: 0;
	const swapPercent =
		cur && cur.swapTotalMB > 0 ? (cur.swapUsedMB / cur.swapTotalMB) * 100 : 0;

	// The server's name and client count live on the card's own title row
	// (`PeerServerCard`) — drawing them again here printed "Local" twice, once
	// muted and once bold, directly above each other.
	return (
		<div className="space-y-3">
			{integrations && integrations.length > 0 && (
				<IntegrationNotice
					issues={integrations}
					allowApply={allowIntegrationApply}
					onApplied={onIntegrationsApplied}
				/>
			)}

			{herdrToMigrate && herdrToMigrate.workspaces.length > 0 ? (
				// The cleanup stops herdr, so it waits until nothing is left to move.
				<HerdrNotice
					testId="herdr-migrate-notice"
					title={t("dashboard.herdrMigrateTitle")}
					items={herdrToMigrate.workspaces}
					why={t("dashboard.herdrMigrateWhy")}
					command={`${herdrToMigrate.stopCommand}; ${IDENTITY.binaryName} migrate-rex --apply`}
				/>
			) : (
				herdrLeftovers &&
				herdrLeftovers.length > 0 && (
					<HerdrNotice
						testId="herdr-cleanup-notice"
						title={t("dashboard.herdrCleanupTitle")}
						items={herdrLeftovers}
						why={t("dashboard.herdrCleanupWhy")}
						command={`${IDENTITY.binaryName} cleanup-herdr --apply`}
					/>
				)
			)}

			{rexVersion && (rexVersion.updateAvailable || rexVersion.restartNeeded) && (
				<RexUpdateNotice
					status={rexVersion}
					allowApply={allowIntegrationApply}
					onApplied={onIntegrationsApplied}
				/>
			)}

			{hrdleUpdate?.manualUpdate && <ManualUpdateNotice latest={hrdleUpdate.latestVersion} />}

			{(hrdleUpdate || rexVersion) && (
				<div className="space-y-1">
					<VersionRow
						name={IDENTITY.productName}
						installed={hrdleUpdate?.currentVersion}
						latest={hrdleUpdate?.latestVersion}
						updateAvailable={hrdleUpdate?.updateAvailable}
					/>
					<VersionRow
						name="Rex"
						installed={rexVersion?.serverVersion}
						latest={rexVersion?.latestVersion}
						updateAvailable={rexVersion?.updateAvailable}
						detail={
							rexVersion?.restartNeeded && rexVersion.binaryVersion
								? t("dashboard.rexRestartNeeded", { version: rexVersion.binaryVersion })
								: undefined
						}
					/>
				</div>
			)}

			{/* One line per metric. The full charts are behind the toggle below. */}
			{cur && !expanded && (
				<div className="space-y-1.5">
					<MetricRow
						label="CPU"
						value={`${cur.cpuPercent.toFixed(1)}%`}
						valueClass="text-blue-400 light:text-blue-700"
					>
						<Sparkline
							snapshots={history}
							getValue={getCpu}
							lineColor="#3b82f6"
						/>
					</MetricRow>
					<MetricRow
						label="Memory"
						value={`${(cur.memUsedMB / 1024).toFixed(1)} / ${(cur.memTotalMB / 1024).toFixed(1)} GB`}
						valueClass="text-purple-400 light:text-purple-700"
					>
						<Sparkline
							snapshots={history}
							getValue={getMem}
							lineColor="#a855f7"
						/>
					</MetricRow>
					{!hideThroughput && (
						<MetricRow
							label="Throughput"
							value={formatSpeed(throughput)}
							valueClass="text-teal-400 light:text-teal-700"
						/>
					)}
				</div>
			)}

			{/* Charts: CPU, Memory, Throughput */}
			{cur && expanded && (
				<div className="space-y-2.5">
					{/* CPU */}
					<div>
						<div className="flex items-baseline justify-between mb-0.5">
							<span className="text-[11px] text-th-text-muted">CPU</span>
							<span className="text-[12px] font-medium text-blue-400 light:text-blue-700 tabular-nums">
								{cur.cpuPercent.toFixed(1)}%
							</span>
						</div>
						<MiniChart
							snapshots={history}
							getValue={getCpu}
							lineColor="#3b82f6"
							gradientId="srv-cpu"
							isLight={isLight}
						/>
					</div>

					{/* Memory */}
					<div>
						<div className="flex items-baseline justify-between mb-0.5">
							<span className="text-[11px] text-th-text-muted">Memory</span>
							<span className="text-[12px] font-medium text-purple-400 light:text-purple-700 tabular-nums">
								{(cur.memUsedMB / 1024).toFixed(1)} /{" "}
								{(cur.memTotalMB / 1024).toFixed(1)} GB
							</span>
						</div>
						<MiniChart
							snapshots={history}
							getValue={getMem}
							lineColor="#a855f7"
							gradientId="srv-mem"
							isLight={isLight}
						/>
					</div>

					{/* Throughput (local-only — tracks this browser's WS bytes) */}
					{!hideThroughput && (
					<div>
						<div className="flex items-baseline justify-between mb-0.5">
							<span className="text-[11px] text-th-text-muted">Throughput</span>
							<span className="text-[12px] font-medium text-teal-400 light:text-teal-700 tabular-nums">
								{formatSpeed(throughput)}
							</span>
						</div>
						{throughputHistory.length >= 2 ? (
							(() => {
								const maxVal = Math.max(
									...throughputHistory.map((d) => d.value),
									1024,
								);
								const { linePath, areaPath } = buildThroughputPath(
									throughputHistory,
									maxVal,
								);
								return (
									<svg
										aria-hidden="true"
										viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
										className="w-full"
										preserveAspectRatio="xMidYMid meet"
									>
										<defs>
											<linearGradient id="srv-tp" x1="0" y1="0" x2="0" y2="1">
												<stop
													offset="0%"
													stopColor="#14b8a6"
													stopOpacity="0.25"
												/>
												<stop
													offset="100%"
													stopColor="#14b8a6"
													stopOpacity="0.02"
												/>
											</linearGradient>
										</defs>
										<rect
											x={PADDING.left}
											y={PADDING.top}
											width={INNER_W}
											height={INNER_H}
											fill={isLight ? "#ffffff" : "#1f2937"}
											rx="2"
										/>
										{areaPath && <path d={areaPath} fill="url(#srv-tp)" />}
										{linePath && (
											<path
												d={linePath}
												fill="none"
												stroke="#14b8a6"
												strokeWidth="1.5"
												strokeLinejoin="round"
											/>
										)}
									</svg>
								);
							})()
						) : (
							<div className="h-[17px] flex items-center">
								<span className="text-[10px] text-th-text-faint">
									Collecting data...
								</span>
							</div>
						)}
					</div>
					)}
				</div>
			)}

			{/* Swap + Disk. The bar rides on the row rather than under it: these
			    are ratios of a fixed total, so the number carries the fact and the
			    bar only has to show how full it is. */}
			<div className="space-y-1.5 pt-2 border-t border-th-tint/[0.04]">
				{cur && cur.swapTotalMB > 0 && (
					<MetricRow
						label="Swap"
						value={`${(cur.swapUsedMB / 1024).toFixed(1)} / ${(cur.swapTotalMB / 1024).toFixed(1)} GB`}
						valueClass="text-amber-400 light:text-amber-700"
					>
						<div className="w-[72px] shrink-0">
							<ProgressBar percent={swapPercent} color="bg-amber-500" />
						</div>
					</MetricRow>
				)}
				{diskUsage && (
					<MetricRow
						label="Disk"
						value={`${formatBytes(diskUsage.used)} / ${formatBytes(diskUsage.total)}`}
						valueClass={
							diskPercent > 90
								? "text-red-400 light:text-red-700"
								: diskPercent > 75
									? "text-amber-400 light:text-amber-700"
									: "text-emerald-400 light:text-emerald-700"
						}
					>
						<div className="w-[72px] shrink-0">
							<ProgressBar
								percent={diskPercent}
								color={
									diskPercent > 90
										? "bg-red-500"
										: diskPercent > 75
											? "bg-amber-500"
											: "bg-emerald-500"
								}
							/>
						</div>
					</MetricRow>
				)}
			</div>

			{/* Footer: load average, and the way back to the full charts */}
			<div className="flex items-center justify-between gap-2 text-[10px] text-th-text-muted">
				<span className="truncate">
					{systemMetrics?.loadAvg
						? `Load: ${systemMetrics.loadAvg.map((v) => v.toFixed(2)).join(" / ")} (${systemMetrics.cpuCount} cores)`
						: ""}
				</span>
				{cur && (
					<button
						type="button"
						onClick={toggleExpanded}
						className="shrink-0 text-[10px] text-th-text-muted hover:text-th-text-secondary underline underline-offset-2 decoration-dotted"
						aria-expanded={expanded}
					>
						{expanded ? t("dashboard.chartsHide") : t("dashboard.chartsShow")}
					</button>
				)}
			</div>
		</div>
	);
}
