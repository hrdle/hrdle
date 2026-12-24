import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UsageSnapshot } from "../../../../shared/types";
import { Lamp } from "../Lamp";
import {
	axisTicks,
	type CycleField,
	formatCycleTime,
	formatPace,
	readCycle,
	RECENT_WINDOW_MS,
} from "./usage-pace";

/** A per-model limit drawn as an extra line over the cycle's own usage line. */
export interface UsageChartOverlay {
	key: string;
	name: string;
	utilization: number;
	isActive: boolean;
	/** The line's dash pattern: models are told apart by shape, not by hue. */
	dash: string;
}

interface UsageChartProps {
	field: CycleField;
	/** "5h" / "7d". */
	label: string;
	snapshots: UsageSnapshot[];
	currentUtilization: number;
	/** Null from Anthropic while no cycle is running. */
	resetsAt: string | null;
	overlays?: UsageChartOverlay[];
}

const HEIGHT = 112;
const PLOT = { top: 8, bottom: 94, left: 24, right: 6 };
// The viewBox follows the measured width so the axis text is drawn at the
// size it is written at, whatever column the chart lands in. Stepped so a
// drag-resize does not rebuild the geometry every frame.
const MIN_WIDTH = 200;
const MAX_WIDTH = 640;
const WIDTH_STEP = 10;
// Utilization is cumulative and a cycle starts at 0, so a cycle whose first
// sample came this late provably began at the origin.
const FIRST_GAP = 0.02;

// An axis label at its widest ("16:42" in 9.5px figures) with the space after it.
const LABEL_WIDTH = 34;

const MUTED = "var(--color-text-muted)";
const FAINT = "var(--color-text-faint)";

type Point = { x: number; y: number };

function toPath(points: Point[]): string {
	return points
		.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
		.join(" ");
}

/** The part of a polyline right of `fromX`, cut where it crosses. */
function clipFrom(points: Point[], fromX: number): Point[] {
	const out: Point[] = [];
	for (let i = 0; i < points.length; i++) {
		const p = points[i];
		if (p.x < fromX) continue;
		const prev = points[i - 1];
		if (out.length === 0 && prev && prev.x < fromX && p.x > prev.x) {
			const t = (fromX - prev.x) / (p.x - prev.x);
			out.push({ x: fromX, y: prev.y + t * (p.y - prev.y) });
		}
		out.push(p);
	}
	return out;
}

/**
 * One cycle's usage: the headline says where the average pace lands, the line
 * under it how that pace compares with the recent one, and the chart draws the
 * cycle so far, fading into the past, with the projection carried on from now.
 */
export function UsageChart({
	field,
	label,
	snapshots,
	currentUtilization,
	resetsAt,
	overlays = [],
}: UsageChartProps) {
	const { t, i18n } = useTranslation();
	const locale = i18n.language;
	const uid = useId().replace(/:/g, "");

	const rootRef = useRef<HTMLDivElement>(null);
	const [boxWidth, setBoxWidth] = useState(338);
	useLayoutEffect(() => {
		const el = rootRef.current;
		if (!el) return;
		const observer = new ResizeObserver(([entry]) => {
			const w = entry.contentRect.width;
			if (w > 0) setBoxWidth(w);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	const width = Math.min(
		MAX_WIDTH,
		Math.max(MIN_WIDTH, Math.round(boxWidth / WIDTH_STEP) * WIDTH_STEP),
	);

	const reading = useMemo(
		() => readCycle(field, snapshots, currentUtilization, resetsAt, Date.now()),
		[field, snapshots, currentUtilization, resetsAt],
	);

	if (!reading || reading.expired) {
		return (
			<div ref={rootRef} className="mt-3 flex items-center gap-2 first:mt-0">
				<span className="instrument w-5 text-caption text-cv-text-secondary">{label}</span>
				<span className="instrument text-[22px] font-medium leading-tight text-cv-text-muted">
					{reading ? "—" : `${Math.round(currentUtilization)}%`}
				</span>
				<span className="text-caption text-cv-text-muted">
					{reading
						? t("dashboard.usageResetSince", {
								time: formatCycleTime("sevenDay", reading.resetAt, locale),
							})
						: t("dashboard.usageNoCycle")}
				</span>
			</div>
		);
	}

	const innerW = width - PLOT.left - PLOT.right;
	const innerH = PLOT.bottom - PLOT.top;
	const duration = reading.resetAt - reading.cycleStart;
	const x = (ratio: number) => PLOT.left + Math.min(Math.max(ratio, 0), 1) * innerW;
	const y = (util: number) =>
		PLOT.bottom - (Math.min(Math.max(util, 0), 104) / 100) * innerH;
	const ratioOf = (iso: string) => (new Date(iso).getTime() - reading.cycleStart) / duration;

	const points: Point[] = [];
	const samples = reading.snapshots.map((s) => ({
		ratio: ratioOf(s.timestamp),
		util: s[field].utilization,
	}));
	if (samples.length === 0 || samples[0].ratio > FIRST_GAP) {
		points.push({ x: x(0), y: y(0) });
	}
	for (const s of samples) points.push({ x: x(s.ratio), y: y(s.util) });
	const current = { x: x(reading.nowRatio), y: y(currentUtilization) };
	points.push(current);
	const linePath = toPath(points);
	const areaPath = `${linePath} L${current.x.toFixed(1)},${PLOT.bottom} L${points[0].x.toFixed(1)},${PLOT.bottom} Z`;

	// The recent window's stretch, drawn brightest: where the line is heading.
	const recentX = x(reading.nowRatio - RECENT_WINDOW_MS[field] / duration);
	const tail = clipFrom(points, recentX);

	const overlayLines = overlays.map((overlay) => {
		// A snapshot written before scoped limits were tracked has no sample for
		// one: not measured, which is not 0%.
		const own = reading.snapshots.flatMap((s) => {
			const sample = s.scoped?.[overlay.key];
			return sample ? [{ ratio: ratioOf(s.timestamp), util: sample.utilization }] : [];
		});
		const pts: Point[] = [];
		if (own.length === 0 || own[0].ratio > FIRST_GAP) pts.push({ x: x(0), y: y(0) });
		for (const s of own) pts.push({ x: x(s.ratio), y: y(s.util) });
		pts.push({ x: x(reading.nowRatio), y: y(overlay.utilization) });
		return { key: overlay.key, dash: overlay.dash, path: toPath(pts) };
	});

	const projection = reading.projection;
	const projEnd = projection
		? { x: x(projection.endRatio), y: y(projection.endUtilization) }
		: null;
	const hits = projection?.hits ?? false;
	const atLimit = Math.round(currentUtilization) >= 100;
	const amber = atLimit || hits;

	const headline = atLimit
		? t("dashboard.usageAtLimit")
		: projection?.hits
			? t("dashboard.usageHitAt", { time: formatCycleTime(field, projection.at, locale) })
			: projection
				? // Floored: a projection that falls short must not read as 100.
					t("dashboard.usageAtReset", { percent: Math.floor(projection.endUtilization) })
				: null;

	const ticks = axisTicks(field, reading, locale, LABEL_WIDTH / innerW);
	const fadeId = `fade-${uid}`;
	const lineId = `line-${uid}`;
	const stripeId = `stripe-${uid}`;
	const maskId = `mask-${uid}`;

	return (
		<div ref={rootRef} className="mt-3 first:mt-0">
			<div className="flex items-center gap-2">
				<span className="instrument w-5 text-caption text-cv-text-secondary">{label}</span>
				<span className="instrument text-[22px] font-medium leading-tight tracking-tight text-cv-text">
					{Math.round(currentUtilization)}
					<span className="text-body text-cv-text-secondary">%</span>
				</span>
				<span className="flex-1" />
				{headline && (
					<span
						className={`instrument inline-flex h-7 shrink-0 items-center gap-2 rounded-chip px-2.5 text-body font-medium ${
							amber
								? "bg-lamp-amber/12 text-lamp-amber"
								: "bg-th-tint/[0.06] text-cv-text-secondary"
						}`}
					>
						{amber && <Lamp state="needsYou" variant="single" size="sm" />}
						{headline}
					</span>
				)}
			</div>
			<div className="instrument mb-1 mt-0.5 pl-7 text-caption text-cv-text-secondary">
				{t("dashboard.usagePace", { pace: formatPace(reading.averagePace, 2) })}
				{" · "}
				{t(field === "fiveHour" ? "dashboard.usageRecent5h" : "dashboard.usageRecent7d")}{" "}
				<span className="text-cv-text">{formatPace(reading.recentPace, 1)}</span>
				{" · "}
				{t("dashboard.usageReset", {
					time: formatCycleTime(field, reading.resetAt, locale),
				})}
			</div>
			<svg
				width="100%"
				viewBox={`0 0 ${width} ${HEIGHT}`}
				role="img"
				aria-label={t("dashboard.usageChartLabel", {
					cycle: label,
					percent: Math.round(currentUtilization),
				})}
				className="block overflow-visible"
			>
				<defs>
					<pattern id={stripeId} width="4" height="3" patternUnits="userSpaceOnUse">
						<rect width="4" height="1" fill="var(--key)" />
					</pattern>
					<linearGradient id={fadeId} x1={PLOT.left} x2={current.x} gradientUnits="userSpaceOnUse">
						<stop offset="0" stopColor="#fff" stopOpacity="0.25" />
						<stop offset="1" stopColor="#fff" stopOpacity="1" />
					</linearGradient>
					<mask id={maskId}>
						<rect x="0" y="0" width={width} height={HEIGHT} fill={`url(#${fadeId})`} />
					</mask>
					{/* Older is darker: the line fades in from the cycle's start. */}
					<linearGradient
						id={lineId}
						x1={PLOT.left}
						x2={Math.max(current.x, PLOT.left + 1)}
						gradientUnits="userSpaceOnUse"
					>
						<stop offset="0" stopColor="var(--key)" stopOpacity="0.3" />
						<stop offset="0.7" stopColor="var(--key)" stopOpacity="0.7" />
						<stop offset="1" stopColor="var(--key)" stopOpacity="1" />
					</linearGradient>
				</defs>

				<line
					x1={PLOT.left}
					x2={width - PLOT.right}
					y1={y(50)}
					y2={y(50)}
					stroke={FAINT}
					strokeDasharray="1 6"
					strokeLinecap="round"
				/>
				<line x1={PLOT.left} x2={width - PLOT.right} y1={PLOT.bottom} y2={PLOT.bottom} stroke={FAINT} />
				{[0, 50, 100].map((v) => (
					<text
						key={v}
						x={PLOT.left - 6}
						y={y(v) + 3}
						textAnchor="end"
						fontSize="9"
						fill={MUTED}
						className="instrument"
					>
						{v}
					</text>
				))}
				{ticks.map((tick) => (
					<g key={`${tick.ratio}-${tick.label}`}>
						<line
							x1={x(tick.ratio)}
							x2={x(tick.ratio)}
							y1={PLOT.bottom}
							y2={PLOT.bottom + 3}
							stroke={FAINT}
						/>
						<text
							x={x(tick.ratio)}
							y={HEIGHT - 3}
							textAnchor={tick.anchor}
							fontSize="9.5"
							fill={tick.now ? "var(--color-conv-text)" : MUTED}
							className="instrument"
						>
							{tick.label}
						</text>
					</g>
				))}

				{/* Even pace: 0 at the start to 100 at the reset. */}
				<line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(100)} stroke={FAINT} strokeDasharray="1 3" />

				<g mask={`url(#${maskId})`}>
					<path d={areaPath} fill={`url(#${stripeId})`} opacity="0.22" />
				</g>

				{overlayLines.map((line) => (
					<path
						key={line.key}
						d={line.path}
						fill="none"
						stroke={MUTED}
						strokeWidth="1.1"
						strokeDasharray={line.dash || undefined}
						strokeLinejoin="round"
					/>
				))}

				<path d={linePath} fill="none" stroke={`url(#${lineId})`} strokeWidth="1.8" strokeLinejoin="round" />
				{tail.length > 1 && (
					<path
						d={toPath(tail)}
						fill="none"
						stroke="var(--key)"
						strokeWidth="2.4"
						strokeLinejoin="round"
						className="glow-key"
					/>
				)}

				{projEnd && (
					<path
						d={`M${current.x.toFixed(1)},${current.y.toFixed(1)} L${projEnd.x.toFixed(1)},${projEnd.y.toFixed(1)}`}
						fill="none"
						stroke={hits ? "var(--lamp-amber)" : "var(--key)"}
						strokeWidth="1.4"
						strokeDasharray="4 3"
						opacity="0.85"
					/>
				)}

				<line x1={current.x} x2={current.x} y1={PLOT.top} y2={PLOT.bottom} stroke={FAINT} opacity="0.6" />

				{projEnd && hits && (
					<>
						<line
							x1={projEnd.x}
							x2={projEnd.x}
							y1={PLOT.top}
							y2={PLOT.bottom}
							stroke="var(--lamp-amber)"
							strokeDasharray="2 2"
							opacity="0.8"
						/>
						<circle cx={projEnd.x} cy={projEnd.y} r="3.5" fill="var(--lamp-amber)" className="glow-amber" />
					</>
				)}
				{projEnd && !hits && (
					<circle
						cx={projEnd.x}
						cy={projEnd.y}
						r="3"
						fill="var(--color-conv-bg)"
						stroke="var(--key)"
						strokeWidth="1.2"
					/>
				)}

				<circle
					cx={current.x}
					cy={current.y}
					r="3.5"
					fill={atLimit ? "var(--lamp-amber)" : "var(--key)"}
					className={atLimit ? "glow-amber" : "glow-key"}
				/>
			</svg>
		</div>
	);
}

/**
 * The key to the lines, once under both cycles. A model scoped in both
 * cycles is one entry with both readings.
 */
export function UsageChartLegend({
	overlays,
}: {
	overlays: (UsageChartOverlay & { cycle: string })[];
}) {
	const { t } = useTranslation();
	const swatch = "inline-block w-3.5 align-[3px]";
	const byName = new Map<string, (UsageChartOverlay & { cycle: string })[]>();
	for (const overlay of overlays) {
		byName.set(overlay.name, [...(byName.get(overlay.name) ?? []), overlay]);
	}
	return (
		<div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-caption text-cv-text-muted">
			<span>
				<i className={`${swatch} h-0.5 bg-key`} /> {t("dashboard.usageLegendUsage")}
			</span>
			<span>
				<i className={`${swatch} border-t-[1.5px] border-dashed border-key`} />{" "}
				{t("dashboard.usageLegendProjection")}
			</span>
			<span>
				<i className={`${swatch} border-t-[1.5px] border-dotted border-th-text-faint`} />{" "}
				{t("dashboard.usageLegendEven")}
			</span>
			{[...byName.entries()].map(([name, entries]) => (
				<span key={name} className="inline-flex items-center gap-1">
					<svg width="14" height="4" aria-hidden="true" className="shrink-0">
						<line
							x1="0"
							x2="14"
							y1="2"
							y2="2"
							stroke={MUTED}
							strokeWidth="1.1"
							strokeDasharray={entries[0].dash || undefined}
						/>
					</svg>
					{name}
					{entries.map((entry) => (
						<span key={entry.key} className="instrument text-cv-text-secondary">
							{entries.length > 1 && `${entry.cycle} `}
							{Math.round(entry.utilization)}%
							{entry.isActive && (
								<span className="text-cv-text-muted"> {t("dashboard.scopedLimitActive")}</span>
							)}
						</span>
					))}
				</span>
			))}
		</div>
	);
}
