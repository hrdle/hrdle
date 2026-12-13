import { BatteryCharging, BatteryFull, BatteryLow, BatteryMedium } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { GlassesBatterySample, GlassesBatteryStatus } from "../../../../shared/types";
import { formatRelativeTime } from "../../utils/format";
import { type BatteryFreshness, batteryTrace, batteryView } from "../../utils/glasses-battery";
import { Card } from "./Card";

interface GlassesBatteryCardProps {
	battery: GlassesBatteryStatus;
	className?: string;
}

const LOW = 20;

/** An older reading is drawn fainter, so a number nobody is measuring any more
 *  does not read with the weight of a live one. */
const FRESHNESS_TEXT: Record<BatteryFreshness, string> = {
	live: "text-th-text",
	recent: "text-th-text-secondary",
	stale: "text-th-text-muted",
	old: "text-th-text-faint",
};

function BatteryIcon({
	level,
	charging,
	className,
}: {
	level: number;
	charging?: boolean;
	className?: string;
}) {
	const cls = "w-5 h-5 shrink-0";
	if (charging) return <BatteryCharging className={`${cls} text-emerald-500`} aria-hidden />;
	if (className) {
		const Icon = level <= LOW ? BatteryLow : level < 70 ? BatteryMedium : BatteryFull;
		return <Icon className={`${cls} ${className}`} aria-hidden />;
	}
	if (level <= LOW) return <BatteryLow className={`${cls} text-red-500`} aria-hidden />;
	if (level < 70) return <BatteryMedium className={`${cls} text-th-text-secondary`} aria-hidden />;
	return <BatteryFull className={`${cls} text-th-text-secondary`} aria-hidden />;
}

type Range = "24h" | "7d";
const RANGE_MS: Record<Range, number> = { "24h": 24 * 60 * 60 * 1000, "7d": 7 * 24 * 60 * 60 * 1000 };

/**
 * The G2 glasses' battery, as the glasses app last reported it.
 *
 * "Unknown" is its own state, never 0%: the level exists only while the app is
 * connected and the glasses are linked to the phone, and an empty bar would
 * read as glasses about to die when they may be full and in a drawer.
 */
export function GlassesBatteryCard({ battery, className = "" }: GlassesBatteryCardProps) {
	const { t, i18n } = useTranslation();
	const [range, setRange] = useState<Range>("24h");
	const view = batteryView(battery);
	const history = battery.history ?? [];

	const reason =
		view.kind === "live"
			? ""
			: t(view.absence === "appClosed" ? "dashboard.glassesBatteryAppClosed" : "dashboard.glassesBatteryGlassesUnlinked");

	return (
		<Card
			title={t("dashboard.glassesBattery")}
			aside={history.length > 0 && <RangeToggle value={range} onChange={setRange} />}
			className={className}
		>
			{view.kind === "live" && (
				<div className="flex items-center gap-2.5">
					<BatteryIcon level={view.level} charging={view.charging} />
					<span
						className={`text-2xl font-semibold tabular-nums ${view.level <= LOW && !view.charging ? "text-red-500" : "text-th-text"}`}
					>
						{view.level}%
					</span>
					{view.charging && (
						<span className="text-[11px] text-emerald-500">{t("dashboard.glassesBatteryCharging")}</span>
					)}
				</div>
			)}
			{view.kind === "lastKnown" && (
				<div>
					<div className="flex items-center gap-2.5">
						<BatteryIcon level={view.level} className={FRESHNESS_TEXT[view.freshness]} />
						<span className={`text-2xl font-semibold tabular-nums ${FRESHNESS_TEXT[view.freshness]}`}>
							{view.level}%
						</span>
					</div>
					<p className="mt-1 text-[11px] text-th-text-muted">
						{t("dashboard.glassesBatteryAsOf", {
							when: formatRelativeTime(view.at, t, i18n.language),
							reason,
						})}
					</p>
				</div>
			)}
			{view.kind === "unknown" && (
				<div>
					<span className="text-2xl font-semibold text-th-text-muted">
						{t("dashboard.glassesBatteryUnknown")}
					</span>
					<p className="mt-1 text-[11px] text-th-text-muted">
						{t(
							view.absence === "appClosed"
								? "dashboard.glassesBatteryHintAppClosed"
								: "dashboard.glassesBatteryHintUnlinked",
						)}
					</p>
				</div>
			)}
			{view.kind === "live" && (
				<div
					className="mt-2.5 h-1.5 rounded-full bg-th-tint/[0.08] overflow-hidden"
					role="meter"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={view.level}
					aria-label={t("dashboard.glassesBattery")}
				>
					<div
						className={`h-full rounded-full ${view.charging ? "bg-emerald-500" : view.level <= LOW ? "bg-red-500" : "bg-th-text-secondary"}`}
						style={{ width: `${view.level}%` }}
					/>
				</div>
			)}
			{history.length > 0 && <BatteryGraph history={history} range={range} live={view.kind === "live"} />}
		</Card>
	);
}

function RangeToggle({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
	const { t } = useTranslation();
	return (
		<div role="group" aria-label={t("dashboard.glassesBatteryRange")} className="flex shrink-0 rounded border border-th-border overflow-hidden">
			{(["24h", "7d"] as const).map((r) => (
				<button
					key={r}
					type="button"
					aria-pressed={value === r}
					onClick={() => onChange(r)}
					className={`px-1.5 py-0.5 text-[11px] ${value === r ? "bg-th-tint/[0.10] text-th-text" : "text-th-text-muted"}`}
				>
					{t(r === "24h" ? "dashboard.glassesBatteryRange24h" : "dashboard.glassesBatteryRange7d")}
				</button>
			))}
		</div>
	);
}

const W = 300;
const H = 48;

/**
 * The level over the chosen period, as steps: the app reports only changes,
 * so a level holds until the next one. A stretch with no app connected is a
 * gap, and charging is a band behind the line.
 */
function BatteryGraph({ history, range, live }: { history: GlassesBatterySample[]; range: Range; live: boolean }) {
	const { t } = useTranslation();
	const to = Date.now();
	const from = to - RANGE_MS[range];
	const { runs, charging } = batteryTrace(history, { from, to }, live);
	const x = (at: number) => ((at - from) / (to - from)) * W;
	// Two units of headroom so a line at 100% or 0% is not cut by the edge.
	const y = (level: number) => 2 + (1 - level / 100) * (H - 4);

	if (runs.length === 0) {
		return <p className="mt-2.5 text-[11px] text-th-text-faint">{t("dashboard.glassesBatteryHistoryEmpty")}</p>;
	}
	return (
		<div className="mt-2.5">
			<svg
				viewBox={`0 0 ${W} ${H}`}
				preserveAspectRatio="none"
				className="w-full h-12 block"
				role="img"
				aria-label={t("dashboard.glassesBatteryHistory")}
			>
				<title>{t("dashboard.glassesBatteryHistory")}</title>
				<line
					x1={0}
					x2={W}
					y1={y(LOW)}
					y2={y(LOW)}
					className="stroke-red-500/30"
					strokeDasharray="2 3"
					vectorEffect="non-scaling-stroke"
				/>
				{charging.map((c) => (
					<rect
						key={c.from}
						x={x(c.from)}
						width={Math.max(x(c.to) - x(c.from), 1)}
						y={0}
						height={H}
						className="fill-emerald-500/15"
					/>
				))}
				{runs.map((run) =>
					run.length === 1 ? (
						<line
							key={run[0].at}
							x1={x(run[0].at)}
							x2={x(run[0].at) + 1.5}
							y1={y(run[0].level)}
							y2={y(run[0].level)}
							className="stroke-th-text-secondary"
							strokeWidth={2}
							vectorEffect="non-scaling-stroke"
						/>
					) : (
						<polyline
							key={run[0].at}
							points={run.map((p) => `${x(p.at)},${y(p.level)}`).join(" ")}
							fill="none"
							className="stroke-th-text-secondary"
							strokeWidth={1.5}
							strokeLinejoin="round"
							vectorEffect="non-scaling-stroke"
						/>
					),
				)}
			</svg>
			<div className="mt-1 flex items-center justify-between text-[10px] text-th-text-faint tabular-nums">
				<span>-{t(range === "24h" ? "dashboard.glassesBatteryRange24h" : "dashboard.glassesBatteryRange7d")}</span>
				{charging.length > 0 && (
					<span className="flex items-center gap-1">
						<span className="inline-block w-2 h-2 rounded-sm bg-emerald-500/30" aria-hidden />
						{t("dashboard.glassesBatteryCharging")}
					</span>
				)}
				<span>{t("time.now")}</span>
			</div>
		</div>
	);
}
